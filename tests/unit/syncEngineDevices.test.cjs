// Devices, the vault and the files around notes (design 3.1, 3.4, 5.1-4/5, 6.2, 6.4, 7장): removing a
// device, deleting the synced data, a missing vault, changing the key, merges that wait or stop
// half-way, a device copied or rolled back, assets, and files that cannot be read.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vault = require("../../electron/sync/vault.cjs");
const {
  DAY,
  activeNotes,
  addDevice,
  connectAll,
  createNote,
  createWorld,
  driveFiles,
  editNote,
  memorySecrets,
  syncAll,
  texts,
} = require("./syncEngineHarness.cjs");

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

// A copy of a device's data folder and secrets as they are now (a backup, a migrated Mac).
function snapshot(world, device, name) {
  const userDataPath = path.join(world.root, name);
  fs.cpSync(device.userDataPath, userDataPath, { recursive: true });
  const secrets = memorySecrets();
  secrets.write(device.secrets.read());
  return { userDataPath, secrets };
}

function versionNotesOf(device, noteId) {
  return device.store.listAllNotes().filter((note) => note.versionOf?.noteId === noteId);
}

function allTexts(device, noteId) {
  return [noteId, ...versionNotesOf(device, noteId).map((note) => note.id)]
    .flatMap((id) => texts(device.store.getStoredNote(id)));
}

test("a removed device uploads what it has, disconnects itself, and joins again under a new ID", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  const code = await connectAll([mac, pc]);
  const note = createNote(mac, "Shared", ["shared"]);
  await syncAll([mac, pc]);
  const pcId = pc.store.getDeviceId();

  editNote(pc, note.id, ["shared", "last words from PC"]);
  assert.deepEqual(await mac.engine.removeDevice(pcId), { ok: true });
  assert.deepEqual(mac.engine.listDevices().map((device) => device.name), ["Mac"]);
  await pc.engine.syncNow();
  assert.equal(pc.engine.isConnected(), false);
  assert.equal(pc.engine.getStatus().state, "off");
  assert.match(pc.engine.getStatus().message, /removed from sync on another device/);
  assert.ok(pc.store.getStoredNote(note.id), "the notes stay on the removed device");
  await mac.engine.syncNow();
  assert.deepEqual(texts(mac.store.getStoredNote(note.id)), ["shared", "last words from PC"]);

  await pc.engine.connect();
  assert.equal((await pc.engine.enterRecoveryCode(code)).ok, true);
  assert.notEqual(pc.store.getDeviceId(), pcId);
  await syncAll([pc, mac, pc]);
  assert.equal(pc.engine.isConnected(), true);
  assert.equal(pc.engine.getStatus().state, "synced");
}));

test("Delete synced data closes the vault: other devices stop with a message and keep their notes", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const note = createNote(mac, "Kept", ["kept"]);
  await syncAll([mac, pc]);

  assert.deepEqual(await mac.engine.deleteDriveData(), { ok: true });
  assert.deepEqual(driveFiles(world).map((file) => file.name), ["vault-closed.bin"]);
  assert.equal(mac.engine.getStatus().state, "off");
  await pc.engine.syncNow();
  const status = pc.engine.getStatus();
  assert.equal(status.state, "turned-off");
  assert.equal(status.label, "Sync is off");
  assert.equal(status.message, "Sync was turned off from another device. Your notes are still here.");
  assert.ok(pc.store.getStoredNote(note.id));
  assert.ok(mac.store.getStoredNote(note.id));
}));

test("a vault.bin gone without a record stops sync as Sync data is missing until it is restored", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const note = createNote(mac, "Survives", ["survives"]);
  await syncAll([mac, pc]);
  // The app's Drive folder was emptied (the app was removed from Drive's settings).
  for (const file of driveFiles(world)) {
    await mac.drive.remove(file.id);
  }
  await mac.engine.syncNow();
  await pc.engine.syncNow();
  for (const device of [mac, pc]) {
    assert.equal(device.engine.getStatus().state, "data-missing");
    assert.equal(device.engine.getStatus().label, "Sync data is missing");
    assert.ok(device.engine.isConnected(), "the keys stay");
    assert.ok(device.store.getStoredNote(note.id), "no note is taken as deleted");
  }
  assert.deepEqual(await mac.engine.restoreSyncData(), { ok: true });
  await syncAll([mac, pc]);
  assert.equal(mac.engine.getStatus().state, "synced");
  assert.equal(pc.engine.getStatus().state, "synced");
  assert.ok(driveFiles(world).some((file) => file.name.startsWith(`note-${note.id}.`)));
  editNote(pc, note.id, ["survives", "after restore"]);
  await syncAll([pc, mac]);
  assert.deepEqual(texts(mac.store.getStoredNote(note.id)), ["survives", "after restore"]);
}));

test("changing the key re-encrypts Drive, asks the other devices for the new code and drops the old key", withWorld(async (world) => {
  const devices = ["Mac", "PC", "Laptop"].map((name) => addDevice(world, name));
  const [mac, pc, laptop] = devices;
  const oldCode = await connectAll(devices);
  const note = createNote(mac, "Secret", ["secret"]);
  await syncAll(devices);
  const oldKeyId = mac.engine.keyring.currentKeyId;

  const rotated = await mac.engine.rotateKey();
  assert.equal(rotated.ok, true);
  assert.notEqual(rotated.code, oldCode);
  assert.notEqual(mac.engine.keyring.currentKeyId, oldKeyId);
  assert.ok(mac.engine.keyring.keys.some((key) => key.keyId === oldKeyId), "this device keeps the old key");
  const vaultFile = mac.drive.get(driveFiles(world).find((file) => file.name === "vault.bin").id);
  const opened = vault.openVault(await vaultFile, rotated.code);
  assert.deepEqual(vault.keyIds(opened.keyring), [mac.engine.keyring.currentKeyId], "vault.bin holds only the new key");
  assert.throws(() => vault.openVault(fs.readFileSync(path.join(world.driveDirectory, "index.json")), oldCode));
  for (const file of driveFiles(world)) {
    if (file.name !== "vault.bin") {
      const data = fs.readFileSync(path.join(world.driveDirectory, "blobs", encodeURIComponent(file.id)));
      assert.equal(vault.fileKeyId(data), mac.engine.keyring.currentKeyId, `${file.name} is under the new key`);
    }
  }
  assert.equal(driveFiles(world).filter((file) => file.name === "rotate-lock.bin").length, 0);

  editNote(pc, note.id, ["secret", "edited before the new code"]);
  await pc.engine.syncNow();
  assert.equal(pc.engine.getStatus().state, "new-code");
  assert.equal(pc.engine.getStatus().label, "Enter new recovery code");
  assert.deepEqual(await pc.engine.enterRecoveryCode(oldCode), { ok: false, error: "wrong-code" });
  assert.equal((await pc.engine.enterRecoveryCode(rotated.code)).ok, true);
  await syncAll([pc, mac]);
  assert.deepEqual(texts(mac.store.getStoredNote(note.id)), ["secret", "edited before the new code"]);

  // A device that was off during the change asks for the code when it comes back.
  await laptop.engine.syncNow();
  assert.equal(laptop.engine.getStatus().state, "new-code");
  assert.equal((await laptop.engine.enterRecoveryCode(rotated.code)).ok, true);
  await syncAll(devices);
  assert.deepEqual(texts(laptop.store.getStoredNote(note.id)), ["secret", "edited before the new code"]);
  for (const device of devices) {
    assert.equal(device.engine.getStatus().state, "synced", device.name);
  }
}));

test("a key change cut short is finished by another device once its lock is old", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const notes = ["a", "b", "c"].map((text) => createNote(mac, text, [text]));
  await syncAll([mac, pc]);

  // Drive goes away right after vault.bin got the new key: nothing was re-encrypted yet.
  const realContinue = mac.engine.continueRotation.bind(mac.engine);
  mac.engine.continueRotation = async () => {};
  const rotated = await mac.engine.rotateKey();
  mac.engine.continueRotation = realContinue;
  mac.engine.stop();
  assert.equal(driveFiles(world).filter((file) => file.name === "rotate-lock.bin").length, 1);

  assert.equal((await pc.engine.syncNow()).state, "new-code");
  assert.equal((await pc.engine.enterRecoveryCode(rotated.code)).ok, true);
  assert.equal(driveFiles(world).filter((file) => file.name === "rotate-lock.bin").length, 1, "a live lock is left alone");
  world.advance(11 * 60 * 1000);
  await pc.engine.syncNow();
  await pc.engine.syncNow();
  assert.equal(driveFiles(world).filter((file) => file.name === "rotate-lock.bin").length, 0);
  const vaultFile = await pc.drive.get(driveFiles(world).find((file) => file.name === "vault.bin").id);
  assert.equal(vault.openVault(vaultFile, rotated.code).keyring.keys.length, 1);
  for (const note of notes) {
    assert.ok(pc.store.getStoredNote(note.id));
  }
  // A second change while the lock of another device is live is refused.
  const lockHolder = addDevice(world, "Mac", { userDataPath: mac.userDataPath, secrets: mac.secrets });
  await lockHolder.engine.enterRecoveryCode(rotated.code);
  await lockHolder.engine.takeRotateLock();
  const refused = await pc.engine.rotateKey();
  assert.deepEqual(refused.ok, false);
  assert.equal(refused.error.code, "busy");
}));

test("heads made at once wait for the device that merges, or merge on any device after 24 hours", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const note = createNote(mac, "Fork", ["a", "b"]);
  await syncAll([mac, pc]);

  // Both upload before either sees the other's version: two heads.
  mac.drive.setFaults({ listingDelayMs: 60_000 });
  pc.drive.setFaults({ listingDelayMs: 60_000 });
  editNote(mac, note.id, ["a mac", "b"]);
  editNote(pc, note.id, ["a", "b pc"]);
  await mac.engine.syncNow();
  await pc.engine.syncNow();
  mac.drive.setFaults({ listingDelayMs: 0 });
  pc.drive.setFaults({ listingDelayMs: 0 });
  world.advance(61_000);
  assert.equal(driveFiles(world).filter((file) => file.name.startsWith(`note-${note.id}.`)).length, 2);

  const merger = [mac, pc].sort((a, b) => (a.store.getDeviceId() < b.store.getDeviceId() ? -1 : 1))[0];
  const waiter = merger === mac ? pc : mac;
  await waiter.engine.syncNow();
  assert.equal(waiter.engine.getStatus().state, "waiting-to-merge");
  assert.equal(waiter.engine.getStatus().label, "1 note waiting to merge");

  // The merging device stays away for a day: the waiting device, which has the base, merges.
  world.advance(25 * 60 * 60 * 1000);
  await waiter.engine.syncNow();
  assert.deepEqual(texts(waiter.store.getStoredNote(note.id)), ["a mac", "b pc"]);
  await syncAll([merger, waiter]);
  assert.deepEqual(texts(merger.store.getStoredNote(note.id)), ["a mac", "b pc"]);
  assert.equal(driveFiles(world).filter((file) => file.name.startsWith(`note-${note.id}.`)).length, 1);
  assert.equal(merger.engine.getStatus().state, "synced");
}));

test("a merge stopped half-way is finished on the next round without a new device ID", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const note = createNote(mac, "Half", ["one", "two"]);
  await syncAll([mac, pc]);
  editNote(mac, note.id, ["one mac", "two"]);
  await mac.engine.syncNow();
  editNote(pc, note.id, ["one", "two pc"]);
  const pcId = pc.store.getDeviceId();

  // The merged version is uploaded, then Drive fails before the versions it holds are removed.
  pc.drive.setFaults({ failNext: [{ method: "remove", status: 0 }] });
  await pc.engine.syncNow();
  assert.ok(pc.engine.currentIntents().some((intent) => intent.type === "merge"));
  assert.notEqual(pc.engine.getStatus().state, "synced");
  await pc.engine.syncNow();
  assert.equal(pc.engine.currentIntents().length, 0);
  assert.equal(pc.store.getDeviceId(), pcId, "its own version is not taken for a copy's");
  await syncAll([mac, pc]);
  for (const device of [mac, pc]) {
    assert.deepEqual(texts(device.store.getStoredNote(note.id)), ["one mac", "two pc"], device.name);
  }
  assert.equal(driveFiles(world).filter((file) => file.name.startsWith(`note-${note.id}.`)).length, 1);
}));

test("a version of this device it has no record of (its data rolled back) gives it a new ID and loses no edit", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const note = createNote(mac, "Rollback", ["start"]);
  await syncAll([mac, pc]);
  const saved = snapshot(world, pc, "PC-backup");
  const pcId = pc.store.getDeviceId();

  editNote(pc, note.id, ["start", "uploaded before the rollback"]);
  await pc.engine.syncNow();
  pc.engine.stop();

  const restored = addDevice(world, "PC", saved);
  assert.equal(restored.store.getDeviceId(), pcId);
  editNote(restored, note.id, ["start", "written after the rollback"]);
  await restored.engine.syncNow();
  assert.notEqual(restored.store.getDeviceId(), pcId, "the restored copy takes a new device ID");
  await syncAll([restored, mac, restored]);
  for (const device of [mac, restored]) {
    const all = allTexts(device, note.id);
    assert.ok(all.includes("uploaded before the rollback"), device.name);
    assert.ok(all.includes("written after the rollback"), device.name);
  }
}));

test("the same device running twice (a copied data folder) is noticed by its nonce and splits into two devices", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const note = createNote(mac, "Twins", ["start"]);
  await syncAll([mac, pc]);
  const copy = snapshot(world, pc, "PC-copy");
  const twin = addDevice(world, "PC", copy);
  const sharedId = pc.store.getDeviceId();
  assert.equal(twin.store.getDeviceId(), sharedId);

  await pc.engine.syncNow();
  await twin.engine.syncNow();
  await pc.engine.syncNow();
  assert.notEqual(pc.store.getDeviceId(), twin.store.getDeviceId());

  editNote(pc, note.id, ["start", "from the PC"]);
  editNote(twin, note.id, ["start", "from the copy"]);
  await syncAll([pc, twin, mac, pc, twin, mac]);
  const all = allTexts(mac, note.id);
  assert.ok(all.includes("from the PC"));
  assert.ok(all.includes("from the copy"));
}));

test("assets go up before their note, come down on the other device, and are removed 30 days after no device uses them", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const url = mac.store.assets.put(Buffer.from("fake png bytes"), "image/png");
  const note = mac.store.createNote({ width: 400, height: 300 });
  mac.store.updateContent({
    noteId: note.id,
    blocksJSON: JSON.stringify([{ id: `${note.id}-img`, type: "image", props: { url }, content: undefined, children: [] }]),
    markdown: `![](${url})`,
  });
  await mac.engine.syncNow();
  const assetFiles = () => driveFiles(world).filter((file) => file.name.startsWith("asset-"));
  assert.equal(assetFiles().length, 1);
  assert.ok(!assetFiles()[0].name.includes(url.slice(-20)), "the name does not show the content hash");

  await pc.engine.syncNow();
  assert.equal(fs.readFileSync(pc.store.assets.filePathFor(url), "utf8"), "fake png bytes");
  assert.equal(pc.engine.getStatus().missingAssetCount, 0);

  // No note uses it any more, nor any version kept in a device's history: it stays 30 days, then goes.
  mac.store.updateContent({ noteId: note.id, blocksJSON: JSON.stringify([]), markdown: "" });
  await syncAll([mac, pc]);
  for (const device of [mac, pc]) {
    device.store.history = {};
    device.store.saveHistory();
  }
  await syncAll([mac, pc]);
  assert.equal(assetFiles().length, 1);
  world.advance(31 * DAY);
  await syncAll([mac, pc]);
  assert.equal(assetFiles().length, 0);
}));

test("an asset not on Drive yet counts as missing, and one gone from Drive is uploaded again by a device that has it", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const url = mac.store.assets.put(Buffer.from("photo"), "image/jpeg");
  const note = mac.store.createNote({ width: 400, height: 300 });
  mac.store.updateContent({ noteId: note.id, blocksJSON: JSON.stringify([{ id: `${note.id}-img`, type: "image", props: { url }, children: [] }]), markdown: "" });
  await syncAll([mac, pc]);
  const asset = driveFiles(world).find((file) => file.name.startsWith("asset-"));
  await mac.drive.remove(asset.id);
  fs.rmSync(pc.store.assets.filePathFor(url));
  await pc.engine.syncNow();
  assert.equal(pc.engine.getStatus().missingAssetCount, 1);
  await mac.engine.syncNow();
  await pc.engine.syncNow();
  assert.equal(pc.engine.getStatus().missingAssetCount, 0);
  assert.ok(fs.existsSync(pc.store.assets.filePathFor(url)));
}));

test("a damaged version file is left out and removed after 7 days; another vault's file is removed at once", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const note = createNote(mac, "Fine", ["fine"]);
  await syncAll([mac, pc]);
  const [damagedId, otherId] = await mac.drive.generateIds(2);
  await mac.drive.create({ id: damagedId, name: `note-${note.id}.${"a".repeat(64)}.bin`, data: Buffer.from("not a NotePane file") });
  const otherKeyring = vault.createVault().keyring;
  await mac.drive.create({
    id: otherId,
    name: `device-stranger.bin`,
    data: vault.encryptJson(otherKeyring, { kind: "device", id: "stranger" }, { id: "stranger" }),
  });
  await syncAll([pc, mac]);
  assert.deepEqual(texts(pc.store.getStoredNote(note.id)), ["fine"]);
  assert.equal(pc.engine.getStatus().state, "synced");
  assert.ok(!driveFiles(world).some((file) => file.id === otherId));
  assert.ok(driveFiles(world).some((file) => file.id === damagedId));
  world.advance(8 * DAY);
  await pc.engine.syncNow();
  assert.ok(!driveFiles(world).some((file) => file.id === damagedId));
  assert.ok(activeNotes(pc).some((item) => item.id === note.id));
}));

test("a round asked for while the key is being changed waits for it instead of asking this device for the new code", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  createNote(mac, "During", ["during"]);
  await syncAll([mac, pc]);
  // A round starts right after vault.bin got the new key, before this device holds it.
  const update = mac.drive.update;
  let round = null;
  mac.drive.update = async (id, data) => {
    const file = await update(id, data);
    if (!round && driveFiles(world).find((item) => item.id === id)?.name === "vault.bin") {
      round = mac.engine.syncNow();
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return file;
  };
  const rotated = await mac.engine.rotateKey();
  await round;
  mac.drive.update = update;
  assert.equal(rotated.ok, true);
  assert.equal(mac.engine.getStatus().state, "synced");
  const notes = driveFiles(world).filter((file) => file.name.startsWith("note-"));
  assert.equal(notes.length, 1, "each note once on Drive");
}));

test("an asset Drive holds damaged is not downloaded every round, and comes back once a device uploads it again", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const url = mac.store.assets.put(Buffer.from("real picture"), "image/png");
  const sha256 = url.match(/[0-9a-f]{64}/)[0];
  const note = mac.store.createNote({ width: 400, height: 300 });
  mac.store.updateContent({ noteId: note.id, blocksJSON: JSON.stringify([{ id: `${note.id}-img`, type: "image", props: { url }, children: [] }]), markdown: "" });
  await mac.engine.syncNow();
  const name = mac.engine.assetName(sha256);
  const good = driveFiles(world).find((file) => file.name === name);
  await mac.drive.remove(good.id);
  const [damagedId] = await mac.drive.generateIds(1);
  await mac.drive.create({ id: damagedId, name, data: Buffer.from("damaged") });
  await mac.engine.syncNow();

  const get = pc.drive.get;
  const fetched = [];
  pc.drive.get = async (id) => {
    fetched.push(id);
    return get(id);
  };
  await pc.engine.syncNow();
  await pc.engine.syncNow();
  assert.equal(fetched.filter((id) => id === damagedId).length, 1, "read once, then left out");
  assert.equal(pc.engine.getStatus().missingAssetCount, 1);

  world.advance(8 * DAY);
  await pc.engine.syncNow();
  assert.ok(!driveFiles(world).some((file) => file.id === damagedId), "removed after 7 days");
  await mac.engine.syncNow();
  await pc.engine.syncNow();
  assert.equal(fs.readFileSync(pc.store.assets.filePathFor(url), "utf8"), "real picture");
  assert.equal(pc.engine.getStatus().missingAssetCount, 0);
}));

test("an asset removed between the listing and its download counts as missing and the round goes on", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const url = mac.store.assets.put(Buffer.from("gone"), "image/png");
  const note = mac.store.createNote({ width: 400, height: 300 });
  mac.store.updateContent({ noteId: note.id, blocksJSON: JSON.stringify([{ id: `${note.id}-img`, type: "image", props: { url }, children: [] }]), markdown: "" });
  await mac.engine.syncNow();
  const asset = driveFiles(world).find((file) => file.name.startsWith("asset-"));
  const get = pc.drive.get;
  pc.drive.get = async (id) => {
    if (id === asset.id) {
      await mac.drive.remove(id);
    }
    return get(id);
  };
  await pc.engine.syncNow();
  const status = pc.engine.getStatus();
  assert.equal(status.error, null);
  assert.equal(status.missingAssetCount, 1);
  assert.ok(driveFiles(world).some((file) => file.name === `device-${pc.store.getDeviceId()}.bin`), "the device file was still written");
}));
