// The sync engine with two or three devices on one fake Drive (design
// docs/superpowers/specs/2026-12-02-remote-sync-design.md 10장): connecting, edits on both sides,
// version notes and choosing, first connect with notes on both, the status, offline and back.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const {
  activeNotes,
  addDevice,
  connectAll,
  createNote,
  createWorld,
  driveFiles,
  editNote,
  syncAll,
  texts,
} = require("./syncEngineHarness.cjs");
const { createSyncEngine } = require("../../electron/sync/syncEngine.cjs");
const vault = require("../../electron/sync/vault.cjs");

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

function noteFiles(world) {
  return driveFiles(world).filter((file) => file.name.startsWith("note-"));
}

test("the first device makes the account's vault, and a second device joins with the Google sign-in alone", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  assert.equal(mac.engine.getStatus().state, "off");
  assert.equal(mac.engine.getStatus().prompt, "welcome");

  const connected = await mac.engine.connect();
  assert.deepEqual(connected, { ok: true });
  const status = mac.engine.getStatus();
  assert.equal(status.state, "synced");
  assert.equal(status.protection, "account");
  assert.equal(status.recoveryCode, null);
  assert.equal(status.account.email, "you@example.com");
  assert.equal(mac.secrets.read().syncRecoveryCode, undefined);

  const joined = await pc.engine.connect();
  assert.equal(joined.ok, true);
  assert.equal(joined.needsCode, undefined);
  assert.ok(fs.existsSync(joined.joinResult.safetyCopyPath));
  assert.equal(pc.engine.getStatus().state, "synced");
  assert.equal(pc.engine.getStatus().protection, "account");
  await syncAll([mac, pc]);
  assert.deepEqual(mac.engine.listDevices().map((device) => device.name).sort(), ["Mac", "PC"]);
  assert.equal(mac.engine.listDevices().find((device) => device.isThisDevice).name, "Mac");
}));

test("extra protection changes the key and asks the other devices for its code; turning it off needs no code", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const note = createNote(mac, "Plan", ["before"]);
  await syncAll([mac, pc]);
  const oldKeyId = mac.engine.keyring.currentKeyId;

  const turnedOn = await mac.engine.setProtection(true);
  assert.equal(turnedOn.ok, true);
  assert.match(turnedOn.code, /^[0-9A-Z]{4}(-[0-9A-Z]{4}){5}$/);
  assert.equal(mac.engine.getStatus().protection, "code");
  // The key the account could read is gone from Drive once the files are written again under the new one.
  assert.notEqual(mac.engine.keyring.currentKeyId, oldKeyId);
  assert.equal(mac.engine.vaultKeyring.keys.length, 1);
  const vaultFile = await mac.drive.get(driveFiles(world).find((file) => file.name === "vault.bin").id);
  assert.equal(vault.readVaultHeader(vaultFile).protected, true);

  await pc.engine.syncNow();
  assert.equal(pc.engine.getStatus().state, "new-code");
  assert.match(pc.engine.getStatus().message, /Extra protection was turned on/);
  assert.deepEqual(await pc.engine.enterRecoveryCode("AAAA-BBBB-CCCC-DDDD-EEEE-FFFF"), { ok: false, error: "wrong-code" });
  assert.equal((await pc.engine.enterRecoveryCode(turnedOn.code.toLowerCase())).ok, true);
  assert.equal(pc.engine.getStatus().protection, "code");
  editNote(pc, note.id, ["after"]);
  await syncAll([pc, mac]);
  assert.deepEqual(texts(mac.store.getStoredNote(note.id)), ["after"]);

  // A third device now needs the code to join.
  const laptop = addDevice(world, "Laptop");
  assert.deepEqual(await laptop.engine.connect(), { ok: true, needsCode: true });

  const turnedOff = await pc.engine.setProtection(false);
  assert.deepEqual(turnedOff, { ok: true, code: null });
  await mac.engine.syncNow();
  assert.equal(mac.engine.getStatus().state, "synced");
  assert.equal(mac.engine.getStatus().protection, "account");
  assert.equal(mac.secrets.read().syncRecoveryCode, undefined);
}));

test("edits on one device arrive on the other, and their own window stays closed", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const note = createNote(mac, "Plan", ["one", "two"]);
  await syncAll([mac, pc]);
  const arrived = pc.store.getStoredNote(note.id);
  assert.deepEqual(texts(arrived), ["one", "two"]);
  assert.equal(pc.store.isStickyWindowClosed(note.id), true, "a note from another device opens no sticky window");
  assert.ok(pc.notifications.some((payload) => payload.createdNoteIds.includes(note.id)));

  editNote(pc, note.id, ["one", "two", "three"]);
  assert.equal(pc.engine.getStatus().pendingCount, 1);
  await syncAll([pc, mac]);
  assert.deepEqual(texts(mac.store.getStoredNote(note.id)), ["one", "two", "three"]);
  assert.equal(noteFiles(world).filter((file) => file.name.includes(note.id)).length, 1, "the older version's file went");
  assert.equal(mac.engine.getStatus().state, "synced");
  assert.equal(pc.engine.getStatus().state, "synced");
}));

test("edits of different blocks on both devices merge into one note on both", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const note = createNote(mac, "List", ["a", "b", "c"]);
  await syncAll([mac, pc]);

  editNote(mac, note.id, ["a (mac)", "b", "c"]);
  editNote(pc, note.id, ["a", "b", "c (pc)"]);
  await syncAll([mac, pc, mac, pc]);
  for (const device of [mac, pc]) {
    assert.deepEqual(texts(device.store.getStoredNote(note.id)), ["a (mac)", "b", "c (pc)"]);
    assert.equal(device.engine.getStatus().state, "synced");
  }
  assert.equal(noteFiles(world).filter((file) => file.name.includes(note.id)).length, 1);
}));

test("the same block changed differently on both devices keeps both as a version note to choose from", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const note = createNote(mac, "Shared", ["first", "second"]);
  await syncAll([mac, pc]);

  editNote(mac, note.id, ["first from Mac", "second"]);
  editNote(pc, note.id, ["first from PC", "second"]);
  await syncAll([mac, pc, mac, pc]);

  for (const device of [mac, pc]) {
    const versions = device.store.listAllNotes().filter((item) => item.versionOf?.noteId === note.id);
    assert.equal(versions.length, 1, `${device.name} has one version note`);
    const contents = [texts(device.store.getStoredNote(note.id))[0], texts(versions[0])[0]].sort();
    assert.deepEqual(contents, ["first from Mac", "first from PC"]);
    const status = device.engine.getStatus();
    assert.equal(status.state, "to-check");
    assert.equal(status.label, "1 note to check");
    assert.equal(status.notesToCheck[0].noteId, note.id);
    assert.deepEqual(status.notesToCheck[0].versions.map((version) => version.device).sort(), ["Mac", "PC"]);
  }
  const macVersion = mac.store.listAllNotes().find((item) => item.versionOf?.noteId === note.id);
  // The device whose note content was replaced by the other version kept it as "Before sync".
  assert.ok([mac, pc].some((device) =>
    device.store.listNoteVersions(note.id).some((version) => version.source === "before-sync")));
  assert.equal(pc.store.listAllNotes().find((item) => item.versionOf?.noteId === note.id).id, macVersion.id);

  // Keep only this version: its content goes into the original note, the version note to the trash.
  const chosenText = texts(macVersion)[0];
  assert.deepEqual(await mac.engine.chooseVersion({ noteId: note.id, keep: macVersion.id }), { ok: true });
  assert.equal(texts(mac.store.getStoredNote(note.id))[0], chosenText);
  assert.ok(mac.store.getStoredNote(macVersion.id).trashedAt);
  assert.ok(mac.store.listNoteVersions(note.id).some((version) => version.source === "before-sync"));
  await syncAll([mac, pc]);
  assert.equal(texts(pc.store.getStoredNote(note.id))[0], chosenText);
  assert.equal(pc.engine.getStatus().state, "synced");
}));

test("Keep all turns the version note into a note of its own named after its device", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const note = createNote(mac, "Shared", ["first"]);
  mac.store.updateAppearance(note.id, { title: "TODO List", titleManuallyEdited: true });
  await syncAll([mac, pc]);
  editNote(mac, note.id, ["mac"]);
  editNote(pc, note.id, ["pc"]);
  await syncAll([mac, pc, mac, pc]);

  await pc.engine.chooseVersion({ noteId: note.id, keep: "all" });
  await syncAll([pc, mac]);
  for (const device of [mac, pc]) {
    const notes = activeNotes(device);
    const kept = notes.find((item) => item.id !== note.id && item.title.startsWith("TODO List ("));
    assert.ok(kept, `${device.name} keeps the other version as its own note`);
    assert.equal(kept.versionOf, undefined);
    assert.match(kept.title, /^TODO List \((Mac|PC)\)$/);
    assert.equal(device.engine.getStatus().state, "synced");
  }
}));

test("three devices editing one note end with the same note everywhere and nothing lost", withWorld(async (world) => {
  const devices = ["Mac", "PC", "Laptop"].map((name) => addDevice(world, name));
  await connectAll(devices);
  const note = createNote(devices[0], "Three", ["a", "b", "c", "d"]);
  await syncAll(devices);
  editNote(devices[0], note.id, ["a0", "b", "c", "d"]);
  editNote(devices[1], note.id, ["a", "b1", "c", "d"]);
  editNote(devices[2], note.id, ["a", "b", "c", "d2"]);
  await syncAll(devices, 4);
  for (const device of devices) {
    assert.deepEqual(texts(device.store.getStoredNote(note.id)), ["a0", "b1", "c", "d2"], device.name);
    assert.equal(device.engine.getStatus().state, "synced", device.name);
  }
  assert.equal(noteFiles(world).filter((file) => file.name.includes(note.id)).length, 1);
}));

test("first connect with notes on both devices keeps every note, merges same-name folders and leaves example notes", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  const macOnly = createNote(mac, "TODO List", ["mac todo"]);
  mac.store.updateAppearance(macOnly.id, { title: "TODO List", titleManuallyEdited: true });
  const macFolder = mac.store.createFolder({ name: "Work" });
  mac.store.setNoteFolder({ noteId: macOnly.id, folderId: macFolder.id });

  const pcOnly = createNote(pc, "TODO List", ["pc todo"]);
  pc.store.updateAppearance(pcOnly.id, { title: "TODO List", titleManuallyEdited: true });
  const pcFolder = pc.store.createFolder({ name: "Work" });
  pc.store.setNoteFolder({ noteId: pcOnly.id, folderId: pcFolder.id });
  const example = pc.store.createNote({ width: 400, height: 300 }, { template: "default", seedDemoContent: true });

  // A note moved by backup: same ID on both, the same content, and one with other content.
  const shared = createNote(mac, "Shared", ["same"]);
  const sharedBackup = mac.store.createBackup();
  const differs = createNote(mac, "Differs", ["mac side"]);
  pc.store.importBackupAdditively({ ...sharedBackup, data: { ...sharedBackup.data, notes: sharedBackup.data.notes.filter((item) => item.id === shared.id) } });
  const differsBackup = mac.store.createBackup();
  pc.store.importBackupAdditively({ ...differsBackup, data: { ...differsBackup.data, notes: differsBackup.data.notes.filter((item) => item.id === differs.id) } });
  editNote(pc, differs.id, ["pc side"]);

  await connectAll([mac, pc]);
  const report = pc.engine.getStatus().joinResult;
  assert.deepEqual(report.combinedFolders, [{ name: "Work", noteCount: 1 }]);
  assert.ok(report.alreadySame.includes("same"));
  assert.ok(report.sameTitles.some((entry) => entry.noteIds.includes(pcOnly.id) && entry.noteIds.includes(macOnly.id)));
  await syncAll([mac, pc, mac, pc]);

  for (const device of [mac, pc]) {
    const notes = device.store.listAllNotes();
    assert.ok(notes.some((item) => item.id === macOnly.id), `${device.name} has the Mac note`);
    assert.ok(notes.some((item) => item.id === pcOnly.id), `${device.name} has the PC note`);
    assert.equal(notes.filter((item) => item.id === shared.id).length, 1);
    const folders = device.store.listAllFolders();
    assert.equal(folders.length, 1, `${device.name} has one Work folder`);
    assert.equal(folders[0].id, macFolder.id, "the folder already on Drive keeps its ID");
    assert.equal(device.store.getStoredNote(pcOnly.id).folderId, macFolder.id);
    // "mac side" and "pc side" changed one block both ways: one stays, the other is a version note.
    const differsTexts = [differs.id, ...notes.filter((item) => item.versionOf?.noteId === differs.id).map((item) => item.id)]
      .map((id) => texts(device.store.getStoredNote(id))[0]).sort();
    assert.deepEqual(differsTexts, ["mac side", "pc side"]);
  }
  assert.ok(pc.store.getStoredNote(example.id), "the example note stays on its device");
  assert.equal(mac.store.getStoredNote(example.id), null, "the example note is not uploaded");
  // Notes already on Drive come first, the joining device's after them.
  const order = activeNotes(mac).map((item) => item.id);
  assert.ok(order.indexOf(macOnly.id) < order.indexOf(pcOnly.id));
}));

test("two devices that both start as the first device end on one vault", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  // The PC starts while the Mac's vault.bin is not listed yet, and makes its own.
  mac.drive.setFaults({ listingDelayMs: 1000 });
  const macSleep = mac.engine.sleep;
  mac.engine.sleep = async (milliseconds) => {
    mac.drive.setFaults({ listingDelayMs: 0 });
    world.advance(1);
    assert.equal((await pc.engine.connect()).ok, true);
    await macSleep(milliseconds);
  };
  const macResult = await mac.engine.connect();
  assert.equal(macResult.ok, true);
  const vaults = driveFiles(world).filter((file) => file.name === "vault.bin");
  assert.equal(vaults.length, 1);
  // The vault Drive made first stays; the other device gives its own up and joins that one.
  assert.equal(mac.engine.getStatus().state, "synced");
  assert.equal(pc.engine.getStatus().state, "synced");
  assert.equal(pc.engine.state.vaultId, mac.engine.state.vaultId);
}));

test("an editor save on top of a body that changed since is merged, or keeps both versions", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const note = createNote(mac, "Open", ["one", "two"]);
  await syncAll([mac, pc]);

  // The PC's editor took in this body, then a version from the Mac arrived.
  const editorBase = pc.store.getStoredNote(note.id);
  const editorBaseHash = editorBase.bodyHash;
  const editorBlocks = JSON.parse(editorBase.blocksJSON);
  editNote(mac, note.id, ["one", "two from Mac"]);
  await syncAll([mac, pc]);
  assert.notEqual(pc.store.getStoredNote(note.id).bodyHash, editorBaseHash);

  editorBlocks[0].content[0].text = "one from PC";
  const merged = pc.store.saveEditorContent({
    noteId: note.id,
    blocksJSON: JSON.stringify(editorBlocks),
    markdown: "",
    baseBodyHash: editorBaseHash,
  });
  assert.equal(merged.merged, true);
  assert.deepEqual(texts(merged.note), ["one from PC", "two from Mac"]);
  assert.equal(merged.note.markdownStale, true);

  // The same block again, from an editor still on the old body: both versions are kept.
  editorBlocks[1].content[0].text = "two from the old editor";
  const kept = pc.store.saveEditorContent({
    noteId: note.id,
    blocksJSON: JSON.stringify(editorBlocks),
    markdown: "",
    baseBodyHash: editorBaseHash,
  });
  assert.equal(kept.merged, true);
  assert.deepEqual(texts(kept.note), ["one from PC", "two from the old editor"]);
  const versionNote = pc.store.listAllNotes().find((item) => item.versionOf?.noteId === note.id);
  assert.deepEqual(texts(versionNote), ["one from PC", "two from Mac"]);

  // A save that changes nothing writes nothing.
  const before = pc.store.getStoredNote(note.id).updatedAt;
  const same = pc.store.saveEditorContent({
    noteId: note.id,
    blocksJSON: pc.store.getStoredNote(note.id).blocksJSON,
    markdown: pc.store.getStoredNote(note.id).markdown,
    baseBodyHash: pc.store.getStoredNote(note.id).bodyHash,
  });
  assert.equal(same.merged, false);
  assert.equal(pc.store.getStoredNote(note.id).updatedAt, before);

  await syncAll([pc, mac, pc]);
  assert.ok(mac.store.getStoredNote(versionNote.id), "the version note reaches the other device");
}));

test("an edit made offline goes up once Drive is back, and the status says Offline meanwhile", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const note = createNote(mac, "Trip", ["pack"]);
  await syncAll([mac, pc]);

  mac.drive.setFaults({ failNext: [{ method: "changes", status: 0 }] });
  editNote(mac, note.id, ["pack", "book hotel"]);
  await mac.engine.syncNow();
  assert.equal(mac.engine.getStatus().state, "offline");
  assert.equal(mac.engine.getStatus().label, "Offline");
  assert.equal(mac.engine.getStatus().pendingCount, 1);

  await syncAll([mac, pc]);
  assert.equal(mac.engine.getStatus().state, "synced");
  assert.deepEqual(texts(pc.store.getStoredNote(note.id)), ["pack", "book hotel"]);
}));

test("transient Drive errors, a lost change position and a corrupted upload do not lose an edit", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const note = createNote(mac, "Robust", ["v1"]);
  await syncAll([mac, pc]);

  mac.drive.setFaults({ corruptNextUploads: 1 });
  editNote(mac, note.id, ["v2"]);
  await mac.engine.syncNow();
  assert.notEqual(mac.engine.getStatus().state, "synced", "a corrupted upload is not counted as uploaded");
  await mac.engine.syncNow();
  pc.drive.setFaults({ invalidPageToken: true });
  await pc.engine.syncNow();
  assert.deepEqual(texts(pc.store.getStoredNote(note.id)), ["v2"]);

  pc.drive.setFaults({ failNext: [{ method: "get", status: 503 }] });
  editNote(mac, note.id, ["v3"]);
  await mac.engine.syncNow();
  await pc.engine.syncNow();
  await pc.engine.syncNow();
  assert.deepEqual(texts(pc.store.getStoredNote(note.id)), ["v3"]);
  assert.equal(pc.engine.getStatus().state, "synced");
  // Every file on Drive is one the devices can read.
  assert.ok(noteFiles(world).filter((file) => file.name.includes(note.id)).length === 1);
}));

test("a note that only shows up late in Drive's listing still arrives", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  mac.drive.setFaults({ listingDelayMs: 60_000 });
  const note = createNote(mac, "Late", ["late"]);
  await mac.engine.syncNow();
  await pc.engine.syncNow();
  assert.equal(pc.store.getStoredNote(note.id), null);
  world.advance(61_000);
  await pc.engine.syncNow();
  assert.deepEqual(texts(pc.store.getStoredNote(note.id)), ["late"]);
}));

test("Google Drive full and a sign-in that ran out show their states and keep the edit", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  await connectAll([mac]);
  const note = createNote(mac, "Full", ["x"]);
  mac.drive.setFaults({ quotaExceeded: true });
  await mac.engine.syncNow();
  assert.equal(mac.engine.getStatus().state, "drive-full");
  assert.equal(mac.engine.getStatus().label, "Google Drive is full");
  mac.drive.setFaults({ quotaExceeded: false, authExpired: true });
  await mac.engine.syncNow();
  assert.equal(mac.engine.getStatus().state, "sign-in-again");
  mac.drive.setFaults({ authExpired: false });
  assert.deepEqual(await mac.engine.connect(), { ok: true });
  await mac.engine.syncNow();
  assert.equal(mac.engine.getStatus().state, "synced");
  assert.ok(noteFiles(world).some((file) => file.name.includes(note.id)));
}));

test("a restart picks the connection up again and a disconnect forgets it but keeps the notes", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  await connectAll([mac]);
  const note = createNote(mac, "Stay", ["stay"]);
  await mac.engine.syncNow();
  mac.engine.stop();

  const again = addDevice(world, "Mac", { userDataPath: mac.userDataPath, secrets: mac.secrets });
  assert.equal(again.engine.isConnected(), true);
  await again.engine.syncNow();
  assert.equal(again.engine.getStatus().state, "synced");
  assert.equal(again.engine.getStatus().pendingCount, 0);

  await again.engine.disconnect();
  assert.equal(again.engine.getStatus().state, "off");
  assert.equal(again.secrets.read().syncKeyring, undefined);
  assert.ok(again.store.getStoredNote(note.id));
  assert.equal(fs.existsSync(`${again.userDataPath}/local/sync-state.json`), false);
  assert.equal(fs.existsSync(`${again.userDataPath}/local/sync-base`), false);
}));

test("an empty Google account other than the last one is asked about before it becomes the first device", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  await connectAll([mac]);
  assert.equal(mac.engine.getStatus().prompt, null);
  await mac.engine.deleteDriveData();
  assert.equal(mac.engine.getStatus().prompt, null, "the prompt was answered by connecting");

  mac.auth.account = { id: "account-2", email: "other@example.com" };
  const asked = await mac.engine.connect();
  assert.equal(asked.ok, false);
  assert.equal(asked.error.code, "empty-account");
  assert.equal(asked.error.email, "other@example.com");
  assert.equal(mac.engine.getStatus().state, "off");
  const started = await mac.engine.connect({ startEmpty: true });
  assert.deepEqual(started, { ok: true });
  assert.equal(mac.engine.getStatus().state, "synced");
  assert.equal(mac.engine.getStatus().account.email, "other@example.com");
}));

test("Disconnect while the first device waits to check its new vault takes the vault back, so the next device starts fresh", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  const macSleep = mac.engine.sleep;
  let disconnecting = null;
  mac.engine.sleep = async (milliseconds) => {
    disconnecting = mac.engine.disconnect();
    await macSleep(milliseconds);
  };
  const result = await mac.engine.connect();
  await disconnecting;
  assert.equal(result.ok, false);
  assert.equal(mac.engine.getStatus().state, "off");
  assert.equal(driveFiles(world).filter((file) => file.name === "vault.bin").length, 0);
  assert.equal(mac.secrets.read().syncCreatingVault, undefined);
  assert.deepEqual(await pc.engine.connect(), { ok: true });
  assert.equal(pc.engine.getStatus().state, "synced");
}));

test("a failure after the first vault.bin is made removes it again", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  const macSleep = mac.engine.sleep;
  mac.engine.sleep = async (milliseconds) => {
    mac.drive.setFaults({ failNext: [{ method: "list", status: 0 }] });
    await macSleep(milliseconds);
  };
  const result = await mac.engine.connect();
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "network");
  assert.equal(driveFiles(world).filter((file) => file.name === "vault.bin").length, 0);
  assert.deepEqual(await pc.engine.connect(), { ok: true });
}));

test("a first vault.bin that could not be taken back is finished with the keyring kept for it on the next connect", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  const macSleep = mac.engine.sleep;
  mac.engine.sleep = async (milliseconds) => {
    mac.drive.setFaults({ failNext: [{ method: "list", status: 0 }, { method: "remove", status: 0 }] });
    await macSleep(milliseconds);
  };
  assert.equal((await mac.engine.connect()).ok, false);
  mac.engine.sleep = macSleep;
  assert.equal(driveFiles(world).filter((file) => file.name === "vault.bin").length, 1);
  assert.ok(mac.secrets.read().syncCreatingVault, "the keyring of that vault is kept");

  assert.deepEqual(await mac.engine.connect(), { ok: true });
  assert.equal(mac.engine.getStatus().state, "synced");
  assert.equal(driveFiles(world).filter((file) => file.name === "vault.bin").length, 1);
  assert.equal(mac.secrets.read().syncCreatingVault, undefined);
  assert.equal((await pc.engine.connect()).ok, true);
  assert.equal(pc.engine.state.vaultId, mac.engine.state.vaultId);
}));

test("a secrets file that cannot be read leaves sync off with the error, and the app goes on", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const broken = createSyncEngine({
    store: mac.store,
    secrets: { read() { throw new Error("The secrets file could not be decrypted"); }, update() {}, write() {}, clear() {} },
    clock: world.clock,
    log: { error() {} },
  });
  assert.doesNotThrow(() => broken.start());
  const status = broken.getStatus();
  assert.equal(status.state, "off");
  assert.equal(status.error.code, "start-failed");
  assert.match(status.error.message, /could not be decrypted/);
}));

test("another vault in place of this one is joined with the Google sign-in kept, asking for its code only with extra protection", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const clearDrive = async () => {
    for (const file of driveFiles(world)) {
      await mac.drive.remove(file.id);
    }
  };
  await clearDrive();
  const laptop = addDevice(world, "Laptop");
  await connectAll([laptop]);
  await pc.engine.syncNow();
  // The round finds the new vault; the join follows once it ends.
  await new Promise((resolve) => setImmediate(resolve));
  await pc.engine.syncNow();
  assert.equal(pc.engine.getStatus().state, "synced");
  assert.equal(pc.engine.state.vaultId, laptop.engine.state.vaultId);

  await clearDrive();
  const tablet = addDevice(world, "Tablet");
  const code = await connectAll([tablet], { protect: true });
  await pc.engine.syncNow();
  assert.equal(pc.engine.getStatus().state, "needs-code");
  assert.equal((await pc.engine.enterRecoveryCode(code)).ok, true);
  assert.equal(pc.engine.getStatus().state, "synced");
}));

test("an editor save without the body it started from keeps both versions; a note in the trash still takes a save", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const note = createNote(mac, "Body", ["keep", "drop"]);
  const editorBlocks = JSON.parse(mac.store.getStoredNote(note.id).blocksJSON).slice(0, 1);
  const saved = mac.store.saveEditorContent({
    noteId: note.id,
    blocksJSON: JSON.stringify(editorBlocks),
    markdown: "keep",
    baseBodyHash: "a body no longer known here",
  });
  assert.equal(saved.merged, true);
  assert.deepEqual(texts(saved.note), ["keep"], "the block the editor removed does not come back");
  const versionNote = mac.store.listAllNotes().find((item) => item.versionOf?.noteId === note.id);
  assert.deepEqual(texts(versionNote), ["keep", "drop"]);

  mac.store.deleteNote(note.id);
  const trashed = mac.store.saveEditorContent({
    noteId: note.id,
    blocksJSON: JSON.stringify([{ ...editorBlocks[0], content: [{ type: "text", text: "typed in the trash", styles: {} }] }]),
    markdown: "",
    baseBodyHash: mac.store.getStoredNote(note.id).bodyHash,
  });
  assert.ok(trashed.note);
  assert.deepEqual(texts(mac.store.getStoredNote(note.id)), ["typed in the trash"]);
  assert.ok(mac.store.getStoredNote(note.id).trashedAt);
}));

test("Syncing shows while a round brings something in, not for a look at Drive that finds nothing", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  await syncAll([mac, pc]);
  const states = [];
  pc.engine.onStatus((status) => states.push(status.state));

  await pc.engine.syncNow();
  assert.ok(!states.includes("syncing"), `an idle round showed ${states.join(", ")}`);

  createNote(mac, "Plan", ["one"]);
  await mac.engine.syncNow();
  states.length = 0;
  await pc.engine.syncNow();
  assert.ok(states.includes("syncing"), `a round that received a note showed ${states.join(", ")}`);
  assert.equal(states.at(-1), "synced");
}));

test("this device's own uploads coming back from Drive do not count as something moving", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  await syncAll([mac, pc]);
  const note = createNote(mac, "Plan", ["one"]);
  await mac.engine.syncNow();
  const states = [];
  mac.engine.onStatus((status) => states.push(status.state));
  // The next look at Drive sees the mac's own upload in the change list.
  await mac.engine.syncNow();
  assert.ok(!states.includes("syncing"), `the own upload's echo showed ${states.join(", ")}`);
  assert.ok(note.id);
}));

test("a burst of small edits goes up once the typing pauses, and at most 30 s after it began", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const note = createNote(mac, "Plan", ["one"]);
  await syncAll([mac, pc]);
  // Long after its last upload, so only the pause rule can hold the edits back.
  world.advance(60_000);
  const uploads = () => driveFiles(world).filter((file) => file.name.startsWith(`note-${note.id}.`)).map((file) => file.name).sort().join();
  const before = uploads();

  // Typing: a save every second; rounds in between upload nothing.
  for (let second = 0; second < 3; second += 1) {
    editNote(mac, note.id, ["one", `typing ${second}`]);
    mac.engine.noteChanged(note.id);
    await mac.engine.runRound();
    world.advance(1000);
  }
  assert.equal(mac.engine.getStatus().pendingCount, 1);
  assert.equal(uploads(), before, "nothing went up while typing");

  // The typing pauses: the next round uploads it once.
  world.advance(4000);
  await mac.engine.runRound();
  assert.equal(mac.engine.getStatus().pendingCount, 0);

  // Typing that never pauses still goes up 30 s after its first unsent edit.
  for (let second = 0; second <= 30; second += 1) {
    editNote(mac, note.id, ["one", `long ${second}`]);
    mac.engine.noteChanged(note.id);
    await mac.engine.runRound();
    world.advance(1000);
  }
  assert.equal(mac.engine.getStatus().pendingCount <= 1, true);
  await pc.engine.syncNow();
  assert.match(texts(pc.store.getStoredNote(note.id)).join(" "), /long (2[89]|30)/);
}));
