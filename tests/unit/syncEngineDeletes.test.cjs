// Deleting with sync on (design 6.1-6.3, 6.5): deletion for good and its 30-day keep, deletion
// against an edit, the mass deletion pause, files that vanish without a record, notes coming back
// under a deleted ID, folders, and a backup taken in while sync is on.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const {
  DAY,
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

// The user moves a note to the trash and deletes it for good, as main does it.
function purge(device, noteId) {
  device.store.deleteNote(noteId);
  device.engine.recordPurge(device.store.getStoredNote(noteId));
  device.store.purgeNote(noteId);
}

test("a note moved to the trash on one device is in the trash on the other", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const keep = createNote(mac, "Keep", ["keep"]);
  const note = createNote(mac, "Trash me", ["bye"]);
  await syncAll([mac, pc]);
  mac.store.deleteNote(note.id);
  await syncAll([mac, pc]);
  assert.ok(pc.store.getStoredNote(note.id).trashedAt);
  assert.ok(pc.store.getStoredNote(keep.id));
  mac.store.restoreNote(note.id);
  await syncAll([mac, pc]);
  assert.equal(pc.store.getStoredNote(note.id).trashedAt, null);
}));

test("a note deleted for good goes to Deleted on other devices for 30 days, and Restore brings it back everywhere", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const notes = ["one", "two", "three", "four", "five", "six"].map((text) => createNote(mac, text, [text]));
  await syncAll([mac, pc]);

  purge(mac, notes[0].id);
  await syncAll([mac, pc]);
  assert.equal(pc.store.getStoredNote(notes[0].id), null);
  assert.ok(driveFiles(world).some((file) => file.name === `deleted-${notes[0].id}.bin`));
  assert.ok(!driveFiles(world).some((file) => file.name.startsWith(`note-${notes[0].id}.`)));
  const recent = pc.engine.listRecentlyDeleted();
  assert.equal(recent.length, 1);
  assert.equal(recent[0].noteId, notes[0].id);
  assert.equal(recent[0].device, "Mac");
  assert.equal(recent[0].expiresAt - recent[0].deletedAt, 30 * DAY);
  assert.ok(pc.notifications.some((payload) => payload.removedNoteIds.includes(notes[0].id)));
  assert.equal(pc.engine.getStatus().state, "synced");

  // Restore: the same ID again on every device.
  assert.equal((await pc.engine.restoreDeleted(notes[0].id)).ok, true);
  await syncAll([pc, mac]);
  assert.deepEqual(texts(mac.store.getStoredNote(notes[0].id)), ["one"]);
  assert.ok(!driveFiles(world).some((file) => file.name === `deleted-${notes[0].id}.bin`));
  assert.equal(pc.engine.listRecentlyDeleted().length, 0);

  // A note kept 30 days in Deleted on other devices goes after that.
  purge(mac, notes[1].id);
  await syncAll([mac, pc]);
  assert.equal(pc.engine.listRecentlyDeleted().length, 1);
  world.advance(31 * DAY);
  await pc.engine.syncNow();
  assert.equal(pc.engine.listRecentlyDeleted().length, 0);
}));

test("a deletion for good is called off for a note edited on another device meanwhile", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const note = createNote(mac, "Edited", ["start"]);
  await syncAll([mac, pc]);

  editNote(pc, note.id, ["start", "edited on PC"]);
  purge(mac, note.id);
  await mac.engine.syncNow();
  await syncAll([pc, mac]);
  for (const device of [mac, pc]) {
    assert.deepEqual(texts(device.store.getStoredNote(note.id)), ["start", "edited on PC"], device.name);
  }
  assert.ok(!driveFiles(world).some((file) => file.name === `deleted-${note.id}.bin`));
  const status = pc.engine.getStatus();
  assert.equal(status.state, "to-check");
  assert.deepEqual(status.keptNotes.map((entry) => [entry.noteId, entry.device]), [[note.id, "PC"]]);
  pc.engine.dismissKept(note.id);
  assert.equal(pc.engine.getStatus().state, "synced");
}));

test("a deletion that stopped half-way is finished from its intent", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const notes = ["a", "b", "c", "d", "e", "f"].map((text) => createNote(mac, text, [text]));
  await syncAll([mac, pc]);

  // The record is written, then Drive fails before the version files go.
  mac.drive.setFaults({ failNext: [{ method: "remove", status: 0 }] });
  purge(mac, notes[0].id);
  await mac.engine.syncNow();
  assert.ok(mac.engine.currentIntents().some((intent) => intent.type === "purge"));
  assert.notEqual(mac.engine.getStatus().state, "synced");
  await syncAll([mac, pc]);
  assert.equal(mac.engine.currentIntents().length, 0);
  assert.equal(pc.store.getStoredNote(notes[0].id), null);
  assert.ok(!driveFiles(world).some((file) => file.name.startsWith(`note-${notes[0].id}.`)));
}));

test("many deletions at once wait for the user: Keep them here calls them off, Delete here too applies them", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const notes = Array.from({ length: 10 }, (_, index) => createNote(mac, `n${index}`, [`n${index}`]));
  await syncAll([mac, pc]);

  for (const note of notes.slice(0, 6)) {
    purge(mac, note.id);
  }
  await syncAll([mac, pc]);
  let status = pc.engine.getStatus();
  assert.equal(status.state, "deletions-to-confirm");
  assert.equal(status.label, "6 deletions to confirm");
  assert.equal(status.pendingDeletions.device, "Mac");
  assert.equal(status.pendingDeletions.notes.length, 6);
  assert.equal(activeNotes(pc).length, 10, "nothing is deleted before the answer");

  await pc.engine.confirmDeletions({ deleteHere: false });
  await syncAll([pc, mac]);
  assert.equal(activeNotes(pc).length, 10);
  assert.equal(activeNotes(mac).length, 10, "kept here means kept everywhere");
  assert.equal(pc.engine.getStatus().state, "synced");

  for (const note of notes.slice(0, 6)) {
    purge(mac, note.id);
  }
  await syncAll([mac, pc]);
  assert.equal(pc.engine.getStatus().state, "deletions-to-confirm");
  await pc.engine.confirmDeletions({ deleteHere: true });
  assert.equal(activeNotes(pc).length, 4);
  assert.equal(pc.engine.listRecentlyDeleted().length, 6);
  assert.equal(pc.engine.getStatus().state, "synced");
}));

test("version files that vanish from Drive without a record are uploaded again, not taken as deleted", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const note = createNote(mac, "Vanish", ["here"]);
  await syncAll([mac, pc]);
  for (const file of driveFiles(world).filter((item) => item.name.startsWith(`note-${note.id}.`))) {
    await mac.drive.remove(file.id);
  }
  await syncAll([pc, mac]);
  assert.ok(pc.store.getStoredNote(note.id));
  assert.ok(mac.store.getStoredNote(note.id));
  assert.equal(driveFiles(world).filter((item) => item.name.startsWith(`note-${note.id}.`)).length, 1);
}));

test("a note without a base under an ID deleted for good comes back under a new ID", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const note = createNote(mac, "Again", ["again"]);
  await syncAll([mac, pc]);
  const backup = pc.store.createBackup();
  purge(mac, note.id);
  await syncAll([mac, pc]);
  assert.equal(pc.store.getStoredNote(note.id), null);

  // While sync is on, a backup only adds, and a deleted ID comes in under a new one (6.5).
  const summary = pc.store.importBackupAdditively(backup, { isDeletedNoteId: (id) => pc.engine.isDeletedNoteId(id) });
  assert.equal(summary.added, 1);
  assert.equal(pc.store.getStoredNote(note.id), null);
  await syncAll([pc, mac]);
  const back = activeNotes(mac).find((item) => texts(item)[0] === "again");
  assert.ok(back, "the imported note reaches the other device");
  assert.notEqual(back.id, note.id);

  // A note without a base that still carries the deleted ID (an older app's edit) is renamed.
  const record = pc.engine.local.listRecentlyDeleted()[0];
  const { base, ...withoutBase } = record.note;
  pc.store.addSyncedNote(withoutBase);
  await syncAll([pc, mac]);
  assert.equal(pc.store.getStoredNote(note.id), null);
  assert.equal(activeNotes(mac).filter((item) => texts(item)[0] === "again").length, 2);
}));

test("a backup taken in with sync on adds a changed note as an imported copy and skips the same one", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  await connectAll([mac]);
  const same = createNote(mac, "Same", ["same"]);
  const changed = createNote(mac, "Changed", ["before"]);
  const backup = mac.store.createBackup();
  editNote(mac, changed.id, ["after"]);
  const summary = mac.store.importBackupAdditively(backup);
  assert.equal(summary.skipped, 1);
  assert.equal(summary.added, 1);
  const copy = activeNotes(mac).find((item) => item.title === "before (imported)");
  assert.ok(copy);
  assert.deepEqual(texts(mac.store.getStoredNote(changed.id)), ["after"]);
  assert.ok(mac.store.getStoredNote(same.id));
}));

test("folders sync, a folder moved inside another arrives, and a deleted folder's notes move up", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const outer = mac.store.createFolder({ name: "Outer" });
  const inner = mac.store.createFolder({ name: "Inner" });
  const note = createNote(mac, "In folder", ["x"]);
  mac.store.setNoteFolder({ noteId: note.id, folderId: inner.id });
  await syncAll([mac, pc]);
  assert.deepEqual(pc.store.listFolders().map((folder) => folder.name), ["Outer", "Inner"]);
  assert.equal(pc.store.getStoredNote(note.id).folderId, inner.id);

  // Inner into Outer on the Mac; renamed on the PC: both changes stay.
  const macInner = mac.store.getFolder(inner.id);
  macInner.parentId = outer.id;
  mac.store.writeFolder(macInner);
  pc.store.updateFolder({ id: inner.id, name: "Inner renamed" });
  await syncAll([mac, pc, mac, pc]);
  for (const device of [mac, pc]) {
    const folder = device.store.getFolder(inner.id);
    assert.equal(folder.parentId, outer.id, device.name);
    assert.equal(folder.name, "Inner renamed", device.name);
  }

  // Inner deleted on the PC: on the Mac its note moves up to Outer.
  pc.engine.recordFolderDelete(pc.store.getFolder(inner.id));
  pc.store.deleteFolder(inner.id);
  await syncAll([pc, mac, pc]);
  for (const device of [mac, pc]) {
    assert.equal(device.store.getFolder(inner.id), null, device.name);
    assert.equal(device.store.getStoredNote(note.id).folderId, outer.id, device.name);
    assert.equal(device.engine.getStatus().state, "synced", device.name);
  }
}));

test("folders moved into each other on two devices end without a loop, the same on both", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const x = mac.store.createFolder({ name: "X" });
  const y = mac.store.createFolder({ name: "Y" });
  await syncAll([mac, pc]);
  const macX = mac.store.getFolder(x.id);
  macX.parentId = y.id;
  mac.store.writeFolder(macX);
  const pcY = pc.store.getFolder(y.id);
  pcY.parentId = x.id;
  pc.store.writeFolder(pcY);
  await syncAll([mac, pc, mac, pc]);
  const shape = (device) => device.store.listAllFolders().map((folder) => [folder.id, folder.parentId]).sort();
  assert.deepEqual(shape(mac), shape(pc));
  assert.ok(shape(mac).some(([, parentId]) => parentId === null), "one of them is at the top");
}));

test("when another device's trash leaves no note, a fresh example note takes its place and is not uploaded", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const note = createNote(mac, "Only", ["only"]);
  await syncAll([mac, pc]);
  purge(mac, note.id);
  await syncAll([mac, pc]);
  const notes = activeNotes(pc);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].seedDemoContent, true);
  await syncAll([pc, mac]);
  assert.equal(mac.store.getStoredNote(notes[0].id), null);
}));

test("an edit saved after a deletion for good was decided in a round calls the deletion off", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const note = createNote(mac, "Late edit", ["start"]);
  await syncAll([mac, pc]);
  purge(mac, note.id);
  await mac.engine.syncNow();

  // The PC's editor saves while its round has decided the deletion but not carried it out.
  const applyDeletions = pc.engine.applyDeletions.bind(pc.engine);
  pc.engine.applyDeletions = async (context) => {
    editNote(pc, note.id, ["start", "typed just now"]);
    return applyDeletions(context);
  };
  await pc.engine.syncNow();
  pc.engine.applyDeletions = applyDeletions;
  assert.deepEqual(texts(pc.store.getStoredNote(note.id)), ["start", "typed just now"]);
  assert.equal(pc.engine.listRecentlyDeleted().length, 0);
  await syncAll([pc, mac]);
  assert.deepEqual(texts(mac.store.getStoredNote(note.id)), ["start", "typed just now"]);
}));

test("a note deleted for good here while a round runs is not taken in again from Drive", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const notes = ["a", "b", "c", "d", "e", "f"].map((text) => createNote(mac, text, [text]));
  await syncAll([mac, pc]);
  pc.store.deleteNote(notes[0].id);
  await syncAll([pc, mac]);

  // The user deletes it for good after the round has carried out the intents it found.
  const syncKind = pc.engine.syncKind.bind(pc.engine);
  pc.engine.syncKind = async (kind, context) => {
    if (kind === "note") {
      pc.engine.syncKind = syncKind;
      purge(pc, notes[0].id);
    }
    return syncKind(kind, context);
  };
  await pc.engine.syncNow();
  assert.equal(pc.store.getStoredNote(notes[0].id), null);
  await syncAll([pc, mac]);
  assert.equal(pc.store.getStoredNote(notes[0].id), null);
  assert.equal(mac.store.getStoredNote(notes[0].id), null);
  assert.equal(pc.engine.listRecentlyDeleted().length, 0, "its own deletion is not shown as another device's");
  assert.equal(pc.engine.getStatus().state, "synced");
}));

test("an open editor's save into a note deleted for good elsewhere brings it back with the edit", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const note = createNote(mac, "Open here", ["start"]);
  await syncAll([mac, pc]);
  const editorBase = pc.store.getStoredNote(note.id);
  purge(mac, note.id);
  await syncAll([mac, pc]);
  assert.equal(pc.store.getStoredNote(note.id), null);

  // What main does with a save for a note that is not in the workspace (notes:save-content).
  assert.ok(pc.engine.reviveDeleted(note.id));
  const blocksList = JSON.parse(editorBase.blocksJSON);
  blocksList[0].content = [{ type: "text", text: "start, edited", styles: {} }];
  const saved = pc.store.saveEditorContent({
    noteId: note.id,
    blocksJSON: JSON.stringify(blocksList),
    markdown: "",
    baseBodyHash: editorBase.bodyHash,
  });
  assert.deepEqual(texts(saved.note), ["start, edited"]);
  await syncAll([pc, mac]);
  assert.deepEqual(texts(mac.store.getStoredNote(note.id)), ["start, edited"]);
  assert.equal(pc.engine.listRecentlyDeleted().length, 0);
}));

test("the images of notes in Deleted on other devices survive the clean-up at startup", withWorld(async (world) => {
  const mac = addDevice(world, "Mac");
  const pc = addDevice(world, "PC");
  await connectAll([mac, pc]);
  const url = mac.store.assets.put(Buffer.from("kept picture"), "image/png");
  const note = mac.store.createNote({ width: 400, height: 300 });
  mac.store.updateContent({ noteId: note.id, blocksJSON: JSON.stringify([{ id: `${note.id}-img`, type: "image", props: { url }, children: [] }]), markdown: "" });
  await syncAll([mac, pc]);
  purge(mac, note.id);
  await syncAll([mac, pc]);
  assert.equal(pc.engine.listRecentlyDeleted().length, 1);
  pc.store.history = {};
  pc.store.saveHistory();
  pc.engine.stop();

  const restarted = addDevice(world, "PC", { userDataPath: pc.userDataPath, secrets: pc.secrets });
  assert.ok(fs.existsSync(restarted.store.assets.filePathFor(url)), "startup clean-up kept the image");
  assert.ok(restarted.store.listReferencedAssetUrls().has(url));
}));
