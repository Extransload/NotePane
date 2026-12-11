// How versions come together (design 5.1, 8.1, 10장): the same edit made on two devices at once,
// a device far behind, notes from a newer app, intents of another vault, and a random run of edits
// on three devices that must end the same everywhere with no edit lost.

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  addDevice,
  connectAll,
  createNote,
  createWorld,
  driveFiles,
  editNote,
  syncAll,
  texts,
} = require("./syncEngineHarness.cjs");
const { noteHash } = require("../../electron/sync/noteFile.cjs");

function withWorld(run) {
  return async () => {
    const world = createWorld();
    try {
      await run(world);
    } finally {
      world.cleanup();
    }
  };
}

function noteFilesOf(world, noteId) {
  return driveFiles(world).filter((file) => file.name.startsWith(`note-${noteId}.`));
}

test("the same edit made on two devices at once becomes one version, not two notes", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const note = createNote(mac, "Same", ["x"]);
  await syncAll([mac, pc]);
  mac.drive.setFaults({ listingDelayMs: 60_000 });
  pc.drive.setFaults({ listingDelayMs: 60_000 });
  editNote(mac, note.id, ["x", "y"]);
  editNote(pc, note.id, ["x", "y"]);
  // Both write the same content: one hash under two vectors.
  pc.store.updateSyncedNote(note.id, { updatedAt: mac.store.getStoredNote(note.id).updatedAt });
  await mac.engine.syncNow();
  await pc.engine.syncNow();
  mac.drive.setFaults({ listingDelayMs: 0 });
  pc.drive.setFaults({ listingDelayMs: 0 });
  world.advance(61_000);
  assert.equal(noteFilesOf(world, note.id).length, 2);
  await syncAll([mac, pc]);
  assert.equal(noteFilesOf(world, note.id).length, 1);
  for (const device of [mac, pc]) {
    assert.deepEqual(texts(device.store.getStoredNote(note.id)), ["x", "y"]);
    assert.equal(device.store.listAllNotes().filter((item) => item.versionOf).length, 0);
    assert.equal(device.engine.getStatus().state, "synced");
  }
}));

test("a device many versions behind takes in the latest one", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const note = createNote(mac, "Long", ["0"]);
  await syncAll([mac, pc]);
  for (let index = 1; index <= 55; index += 1) {
    editNote(mac, note.id, [String(index)]);
    await mac.engine.syncNow();
  }
  await pc.engine.syncNow();
  assert.deepEqual(texts(pc.store.getStoredNote(note.id)), ["55"]);
  assert.equal(noteFilesOf(world, note.id).length, 1);
  assert.equal(pc.engine.getStatus().state, "synced");
}));

test("a note from a newer app version is taken in as it is and never merged or written over", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const note = createNote(mac, "Future", ["future"]);
  await syncAll([mac, pc]);
  // A newer NotePane on the Mac writes a version with a newer editor generation (8.1).
  const base = mac.store.getStoredNote(note.id).base;
  const content = { ...mac.store.syncedNoteContent(mac.store.getStoredNote(note.id)).content, schema: 99, futureField: { kept: true } };
  await mac.engine.uploadVersion({
    kind: "note",
    itemId: note.id,
    hash: noteHash(content),
    vv: { ...base.vv, [mac.store.getDeviceId()]: (base.vv[mac.store.getDeviceId()] ?? 0) + 1 },
    parents: [{ hash: base.hash, vv: base.vv }],
    content,
  });
  mac.engine.saveState();
  await pc.engine.syncNow();
  const arrived = pc.store.getStoredNote(note.id);
  assert.equal(arrived.schema, 99);
  assert.deepEqual(arrived.futureField, { kept: true });
  // An edit here to a note this app cannot fully read is neither uploaded nor merged.
  pc.store.updateSyncedNote(note.id, { tags: ["here"] });
  await syncAll([pc, mac]);
  assert.equal(noteFilesOf(world, note.id).length, 1);
  assert.equal(noteFilesOf(world, note.id)[0].name, `note-${note.id}.${noteHash(content)}.bin`);
}));

test("intents written for another vault are dropped, not run", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  await connectAll([mac]);
  const note = createNote(mac, "Stay", ["stay"]);
  await mac.engine.syncNow();
  mac.engine.local.addIntent({ type: "purge", vaultId: "another-vault", itemId: note.id, vv: { x: 99 }, hash: note.hash });
  await mac.engine.syncNow();
  assert.equal(mac.engine.local.readIntents().length, 0);
  assert.ok(noteFilesOf(world, note.id).length === 1);
  assert.ok(!driveFiles(world).some((file) => file.name.startsWith("deleted-")));
}));

// A small deterministic random source, so a failure can be run again.
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

test("random edits, additions, trash and offline spells on three devices end the same everywhere with no edit lost", withWorld(async (world) => {
  const devices = ["Mac", "PC", "Laptop"].map((name) => addDevice(world, name));
  await connectAll(devices);
  const notes = ["alpha", "beta", "gamma"].map((title) => createNote(devices[0], title, [`${title}-0`, `${title}-1`, `${title}-2`]));
  await syncAll(devices);
  const next = random(20261211);
  const written = new Set();
  for (let step = 0; step < 60; step += 1) {
    const device = devices[Math.floor(next() * devices.length)];
    const note = device.store.getStoredNote(notes[Math.floor(next() * notes.length)].id);
    const action = next();
    if (action < 0.45) {
      const blocksList = JSON.parse(note.blocksJSON);
      const block = blocksList[Math.floor(next() * blocksList.length)];
      const token = `${device.name}:${step}`;
      block.content = [{ type: "text", text: `${block.content?.[0]?.text ?? ""} ${token}`, styles: {} }];
      if (device.store.updateContent({ noteId: note.id, blocksJSON: JSON.stringify(blocksList), markdown: "" })) {
        written.add(token);
      }
    } else if (action < 0.65) {
      const blocksList = JSON.parse(note.blocksJSON);
      const token = `${device.name}:${step}`;
      blocksList.splice(Math.floor(next() * (blocksList.length + 1)), 0, {
        id: `block-${step}`,
        type: "paragraph",
        props: {},
        content: [{ type: "text", text: token, styles: {} }],
        children: [],
      });
      if (device.store.updateContent({ noteId: note.id, blocksJSON: JSON.stringify(blocksList), markdown: "" })) {
        written.add(token);
      }
    } else if (action < 0.72) {
      device.drive.setFaults({ failNext: [{ method: "changes", status: 0 }] });
    } else if (action < 0.76) {
      if (note.trashedAt) {
        device.store.restoreNote(note.id);
      } else if (device.store.listNotes().length > 1) {
        device.store.deleteNote(note.id);
      }
    }
    if (next() < 0.5) {
      world.advance(Math.floor(next() * 120_000));
      await device.engine.syncNow();
    }
  }
  await syncAll(devices, 5);

  const snapshot = (device) => device.store.listAllNotes()
    .filter((note) => !note.seedDemoContent)
    .map((note) => [note.id, note.blocksJSON, note.trashedAt ? "trash" : "live", note.versionOf?.noteId ?? null])
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
  for (const device of devices.slice(1)) {
    assert.deepEqual(snapshot(device), snapshot(devices[0]), `${device.name} matches ${devices[0].name}`);
  }
  const everything = devices[0].store.listAllNotes().flatMap((note) => texts(note)).join(" ");
  for (const token of written) {
    assert.ok(everything.includes(token), `${token} is kept`);
  }
  const ids = new Set(devices[0].store.listAllNotes().filter((note) => !note.seedDemoContent).map((note) => note.id));
  for (const id of ids) {
    assert.equal(noteFilesOf(world, id).length, 1, `one head left for ${id}`);
  }
  for (const device of devices) {
    assert.ok(["synced", "to-check"].includes(device.engine.getStatus().state), `${device.name}: ${device.engine.getStatus().state}`);
  }
}));
