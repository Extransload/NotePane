// Devices on one fake Google Drive for the sync engine tests (tests/unit/syncEngine*.test.cjs):
// each device has its own data folder, StickyStore, secrets and engine; they share the fake
// Drive folder and a clock that only moves when a test moves it.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { StickyStore } = require("../../electron/store.cjs");
const { createFakeDrive } = require("../../electron/sync/drive.cjs");
const { SignInRequiredError } = require("../../electron/sync/googleAuth.cjs");
const { createSyncEngine } = require("../../electron/sync/syncEngine.cjs");

const DAY = 24 * 60 * 60 * 1000;

function createWorld({ account = { id: "account-1", email: "you@example.com" } } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "notepane-sync-"));
  let time = Date.parse("2026-12-11T09:00:00Z");
  const clock = {
    now: () => time,
    // Rounds run when a test asks; polling timers never fire on their own.
    setTimeout: () => ({ unref() {} }),
    clearTimeout() {},
  };
  const world = {
    root,
    account,
    clock,
    driveDirectory: path.join(root, "drive"),
    devices: [],
    advance(milliseconds) {
      time += milliseconds;
    },
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
  fs.mkdirSync(world.driveDirectory, { recursive: true });
  return world;
}

function memorySecrets() {
  let data = {};
  return {
    read: () => JSON.parse(JSON.stringify(data)),
    write(value) {
      data = JSON.parse(JSON.stringify(value));
    },
    update(patch) {
      const next = { ...data };
      for (const [key, value] of Object.entries(patch)) {
        if (value === null) {
          delete next[key];
        } else {
          next[key] = JSON.parse(JSON.stringify(value));
        }
      }
      data = next;
      return JSON.parse(JSON.stringify(data));
    },
    clear() {
      data = {};
    },
  };
}

const DRIVE_METHODS = ["about", "generateIds", "list", "listAll", "get", "create", "update", "remove", "startPageToken", "changes"];

// The fake Drive as one signed-in device sees it: every call needs the Google tokens this
// device keeps in its secrets, as the real Drive client does (SignInRequiredError without them).
function signedInDrive(drive, signedIn) {
  const guarded = { faults: drive.faults, setFaults: (patch) => drive.setFaults(patch) };
  for (const method of DRIVE_METHODS) {
    guarded[method] = async (...args) => {
      if (!signedIn()) {
        throw new SignInRequiredError();
      }
      return drive[method](...args);
    };
  }
  return guarded;
}

// A device: `userDataPath` may be given to start again on the same data (a restart).
function addDevice(world, name, { userDataPath = path.join(world.root, name), secrets = memorySecrets(), account = world.account } = {}) {
  const store = new StickyStore(userDataPath);
  store.device.deviceName = name;
  store.writeDevice();
  const notifications = [];
  // Signing in keeps a token in the device's secrets; forgetTokens drops it, as googleAuth does.
  const auth = {
    account,
    async signIn() {
      secrets.update({ fakeGoogleToken: this.account.id });
      return { accountId: this.account.id, email: this.account.email };
    },
    cancelSignIn() {},
    forgetTokens() {
      secrets.update({ fakeGoogleToken: null });
    },
  };
  const drive = signedInDrive(
    createFakeDrive(world.driveDirectory, { clock: world.clock.now, account }),
    () => Boolean(secrets.read().fakeGoogleToken),
  );
  const engine = createSyncEngine({
    store,
    drive,
    auth,
    secrets,
    clock: world.clock,
    sleep: async (milliseconds) => world.advance(milliseconds),
    events: { notesChanged: (payload) => notifications.push(payload) },
    log: { error() {} },
  });
  engine.start();
  const device = { name, userDataPath, store, drive, engine, secrets, notifications, auth };
  world.devices.push(device);
  return device;
}

// The first device connects; the others join with the Google sign-in alone. With `protect`, the
// first device turns on extra protection and the others join with its recovery code, which is
// returned (null without it).
async function connectAll(devices, { protect = false } = {}) {
  const [first, ...rest] = devices;
  const result = await first.engine.connect();
  if (!result.ok) {
    throw new Error(`connect failed: ${JSON.stringify(result)}`);
  }
  let code = null;
  if (protect) {
    const protectedResult = await first.engine.setProtection(true);
    if (!protectedResult.ok || !protectedResult.code) {
      throw new Error(`protection failed: ${JSON.stringify(protectedResult)}`);
    }
    code = protectedResult.code;
  }
  for (const device of rest) {
    const connected = await device.engine.connect();
    if (Boolean(connected.needsCode) !== protect || (!protect && !connected.ok)) {
      throw new Error(`join went another way than expected: ${JSON.stringify(connected)}`);
    }
    if (protect) {
      const joined = await device.engine.enterRecoveryCode(code);
      if (!joined.ok) {
        throw new Error(`join failed: ${JSON.stringify(joined)}`);
      }
    }
  }
  return code;
}

// Rounds on every device until nothing moves: each device syncs, in order, `times` times.
async function syncAll(devices, times = 2) {
  for (let pass = 0; pass < times; pass += 1) {
    for (const device of devices) {
      await device.engine.syncNow();
    }
  }
}

function blocks(noteId, texts) {
  return JSON.stringify(texts.map((text, index) => ({
    id: `${noteId}-b${index}`,
    type: "paragraph",
    props: {},
    content: [{ type: "text", text, styles: {} }],
    children: [],
  })));
}

function texts(note) {
  return JSON.parse(note.blocksJSON ?? "[]").map((block) =>
    (Array.isArray(block.content) ? block.content.map((item) => item.text ?? "").join("") : ""));
}

function createNote(device, title, lines, options = {}) {
  const note = device.store.createNote({ width: 400, height: 300 }, options);
  device.store.updateContent({ noteId: note.id, blocksJSON: blocks(note.id, lines ?? [title]), markdown: (lines ?? [title]).join("\n") });
  return device.store.getStoredNote(note.id);
}

function editNote(device, noteId, lines) {
  return device.store.updateContent({ noteId, blocksJSON: blocksWithIds(device.store.getStoredNote(noteId), lines), markdown: lines.join("\n") });
}

// `lines` as the note's paragraphs, keeping each existing block's ID by position.
function blocksWithIds(note, lines) {
  const existing = JSON.parse(note.blocksJSON ?? "[]");
  return JSON.stringify(lines.map((text, index) => ({
    id: existing[index]?.id ?? `${note.id}-n${index}-${text.length}`,
    type: "paragraph",
    props: {},
    content: [{ type: "text", text, styles: {} }],
    children: [],
  })));
}

function driveFiles(world) {
  const index = JSON.parse(fs.readFileSync(path.join(world.driveDirectory, "index.json"), "utf8"));
  return Object.entries(index.files).map(([id, entry]) => ({ id, ...entry }));
}

function activeNotes(device) {
  return device.store.listNotes();
}

module.exports = {
  DAY,
  activeNotes,
  addDevice,
  blocks,
  blocksWithIds,
  connectAll,
  createNote,
  createWorld,
  driveFiles,
  editNote,
  memorySecrets,
  syncAll,
  texts,
};
