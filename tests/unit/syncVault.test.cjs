const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const vault = require("../../electron/sync/vault.cjs");

const { VaultAuthError, VaultCodeError, VaultFormatError } = vault;
const sha = (data) => crypto.createHash("sha256").update(data).digest("hex");

test("recovery codes are 24 Crockford characters in 6 groups without I, L, O, U", () => {
  for (let index = 0; index < 50; index += 1) {
    const code = vault.createRecoveryCode();
    assert.match(code, /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){5}$/);
    assert.equal(vault.normalizeRecoveryCode(code), code);
  }
});

test("code input ignores case, spaces and hyphens and reads I/L/O as digits", () => {
  const code = "ABCD-EFGH-JKMN-PQRS-TVWX-YZ01";
  assert.equal(vault.normalizeRecoveryCode(" abcd efgh-jkmn pqrs--tvwx yz01 "), code);
  assert.equal(vault.normalizeRecoveryCode("abcdefghjkmnpqrstvwxyzOI"), "ABCD-EFGH-JKMN-PQRS-TVWX-YZ01");
  assert.equal(vault.normalizeRecoveryCode("abcdefghjkmnpqrstvwxyzol"), code);
  assert.throws(() => vault.normalizeRecoveryCode("ABCD-EFGH"), VaultCodeError);
  assert.throws(() => vault.normalizeRecoveryCode("ABCD-EFGH-JKMN-PQRS-TVWX-YZ0U"), VaultCodeError);
});

test("a vault opens with its code in any spelling and not with another code", () => {
  const created = vault.createVault({ protect: true });
  assert.equal(vault.readVaultHeader(created.vaultFile).vaultId, created.vaultId);
  assert.equal(vault.readVaultHeader(created.vaultFile).protected, true);
  assert.throws(() => vault.openVault(created.vaultFile, null), VaultCodeError);
  const opened = vault.openVault(created.vaultFile, created.recoveryCode.toLowerCase().replace(/-/g, " "));
  assert.equal(opened.vaultId, created.vaultId);
  assert.deepEqual(vault.serializeKeyring(opened.keyring), vault.serializeKeyring(created.keyring));
  assert.throws(() => vault.openVault(created.vaultFile, vault.createRecoveryCode()), VaultCodeError);
  assert.throws(() => vault.openVault(created.vaultFile, "short"), VaultCodeError);
  const tampered = Buffer.from(created.vaultFile);
  tampered[tampered.length - 1] ^= 1;
  assert.throws(() => vault.openVault(tampered, created.recoveryCode), VaultCodeError);
  assert.throws(() => vault.openVault(Buffer.from("not a vault"), created.recoveryCode), VaultFormatError);
});

test("the code is bound to the vault ID", () => {
  const first = vault.createVault({ protect: true });
  const other = vault.rewrapVault({ keyring: { ...first.keyring, vaultId: "other-vault" }, recoveryCode: first.recoveryCode, protect: true });
  // Same code, different vault ID -> a different wrapping key; swapping the header ID fails.
  const swapped = Buffer.concat([other.vaultFile.subarray(0, vault.readVaultHeader(other.vaultFile).headerLength), first.vaultFile.subarray(vault.readVaultHeader(first.vaultFile).headerLength)]);
  assert.throws(() => vault.openVault(swapped, first.recoveryCode), VaultCodeError);
  assert.equal(vault.openVault(other.vaultFile, first.recoveryCode).vaultId, "other-vault");
});

test("an account vault opens with no code, cannot be turned into a protected one, and code and account seal apart", () => {
  const created = vault.createVault();
  assert.equal(created.recoveryCode, null);
  const header = vault.readVaultHeader(created.vaultFile);
  assert.deepEqual([header.format, header.protected], [2, false]);
  // Whatever code is passed, the account's own key opens it.
  assert.equal(vault.openVault(created.vaultFile, null).protected, false);
  assert.equal(vault.openVault(created.vaultFile, vault.createRecoveryCode()).vaultId, created.vaultId);
  // Its format byte is authenticated: flipping it to "protected" does not open with any code.
  const flipped = Buffer.from(created.vaultFile);
  flipped[7] = 1;
  assert.throws(() => vault.openVault(flipped, vault.createRecoveryCode()), VaultCodeError);
  // Turning protection on and off re-seals the same keyring.
  const protectedVault = vault.rewrapVault({ keyring: created.keyring, protect: true });
  assert.match(protectedVault.recoveryCode, /^[0-9A-Z]{4}(-[0-9A-Z]{4}){5}$/);
  assert.throws(() => vault.openVault(protectedVault.vaultFile, null), VaultCodeError);
  const open = vault.rewrapVault({ keyring: vault.openVault(protectedVault.vaultFile, protectedVault.recoveryCode).keyring, protect: false });
  assert.equal(open.recoveryCode, null);
  assert.deepEqual(vault.serializeKeyring(vault.openVault(open.vaultFile, null).keyring), vault.serializeKeyring(created.keyring));
  assert.throws(() => vault.rewrapVault({ keyring: created.keyring }), TypeError);
});

test("a newer vault.bin or file format is reported as newerFormat", () => {
  const created = vault.createVault({ protect: true });
  const newer = Buffer.from(created.vaultFile);
  newer[7] = 3;
  assert.throws(() => vault.openVault(newer, created.recoveryCode), (error) => error instanceof VaultFormatError && error.newerFormat && error.format === 3);
  const file = vault.encryptFile(created.keyring, { kind: "note", id: "n1" }, Buffer.from("x"));
  file[3] = 2;
  assert.equal(vault.readFileHeader(file).newerFormat, true);
  assert.throws(() => vault.decryptFile(created.keyring, { kind: "note", id: "n1" }, file), (error) => error instanceof VaultFormatError && error.newerFormat);
});

test("file headers tell another vault and an unknown key apart from damage", () => {
  const { keyring, vaultId } = vault.createVault();
  const data = vault.encryptFile(keyring, { kind: "note", id: "n1" }, Buffer.from("x"));
  const header = vault.readFileHeader(data);
  assert.deepEqual([header.format, header.newerFormat, header.vaultId, header.keyId], [1, false, vaultId, keyring.currentKeyId]);
  assert.equal(vault.readFileHeader(Buffer.from("junk")), null);
  assert.throws(() => vault.decryptFile(vault.createVault().keyring, { kind: "note", id: "n1" }, data), vault.VaultOtherVaultError);
  const rotatedElsewhere = vault.encryptFile(vault.rotateKeyring(keyring), { kind: "note", id: "n1" }, Buffer.from("x"));
  assert.throws(() => vault.decryptFile(keyring, { kind: "note", id: "n1" }, rotatedElsewhere), vault.VaultUnknownKeyError);
  const tampered = Buffer.from(data);
  tampered[tampered.length - 1] ^= 1;
  assert.throws(() => vault.decryptFile(keyring, { kind: "note", id: "n1" }, tampered), (error) => error.name === "VaultAuthError");
});

test("mergeKeyrings takes the newer current key and keeps every old key", () => {
  const { keyring } = vault.createVault();
  const mine = vault.rotateKeyring(keyring); // holds a key nobody else has
  const newer = vault.dropOldKeys(vault.rotateKeyring(keyring));
  const merged = vault.mergeKeyrings(mine, newer);
  assert.equal(merged.currentKeyId, newer.currentKeyId);
  assert.deepEqual(new Set(vault.keyIds(merged)), new Set([...vault.keyIds(mine), newer.currentKeyId]));
  const foreign = vault.createVault().keyring;
  assert.equal(vault.mergeKeyrings(mine, foreign), foreign);
  assert.equal(vault.mergeKeyrings(null, foreign), foreign);
});

test("files round trip and reject another name, kind, key or tampering", () => {
  const { keyring } = vault.createVault();
  const plain = Buffer.from("hello note");
  const data = vault.encryptFile(keyring, { kind: "note", id: "n1" }, plain);
  assert.equal(vault.fileKeyId(data), keyring.currentKeyId);
  assert.deepEqual(vault.decryptFile(keyring, { kind: "note", id: "n1" }, data), plain);
  assert.notDeepEqual(vault.encryptFile(keyring, { kind: "note", id: "n1" }, plain), data, "fresh IV each time");
  assert.throws(() => vault.decryptFile(keyring, { kind: "note", id: "n2" }, data), VaultAuthError);
  assert.throws(() => vault.decryptFile(keyring, { kind: "folder", id: "n1" }, data), VaultAuthError);
  assert.throws(() => vault.decryptFile(vault.createKeyring(keyring.vaultId), { kind: "note", id: "n1" }, data), VaultAuthError);
  for (const at of [5, 20, data.length - 1]) {
    const tampered = Buffer.from(data);
    tampered[at] ^= 1;
    assert.throws(() => vault.decryptFile(keyring, { kind: "note", id: "n1" }, tampered), VaultAuthError);
  }
  assert.throws(() => vault.decryptFile(keyring, { kind: "note", id: "n1" }, Buffer.from("junk")), VaultAuthError);
});

test("JSON files check the inner ID", () => {
  const { keyring } = vault.createVault();
  const data = vault.encryptJson(keyring, { kind: "note", id: "n1" }, { id: "n1", title: "A" });
  assert.deepEqual(vault.decryptJson(keyring, { kind: "note", id: "n1" }, data), { id: "n1", title: "A" });
  const wrongInner = vault.encryptJson(keyring, { kind: "note", id: "n1" }, { id: "n9" });
  assert.throws(() => vault.decryptJson(keyring, { kind: "note", id: "n1" }, wrongInner), VaultAuthError);
  const device = vault.encryptJson(keyring, { kind: "device", id: "d1" }, { deviceId: "d1" });
  assert.equal(vault.decryptJson(keyring, { kind: "device", id: "d1" }, device, { idField: "deviceId" }).deviceId, "d1");
});

test("assets check their sha256 and get deterministic names per keyring", () => {
  const { keyring } = vault.createVault();
  const content = Buffer.from("png bytes");
  const hash = sha(content);
  assert.equal(vault.assetFileName(keyring, hash), vault.assetFileName(vault.parseKeyring(vault.serializeKeyring(keyring)), hash));
  assert.match(vault.assetFileName(keyring, hash), /^[0-9a-f]{64}$/);
  assert.notEqual(vault.assetFileName(keyring, hash), vault.assetFileName(vault.createKeyring("v"), hash));
  assert.notEqual(vault.assetFileName(keyring, hash), vault.assetFileName(keyring, sha("other")));
  const data = vault.encryptAsset(keyring, hash, content);
  assert.deepEqual(vault.decryptAsset(keyring, hash, data), content);
  const wrong = vault.encryptAsset(keyring, hash, Buffer.from("different"));
  assert.throws(() => vault.decryptAsset(keyring, hash, wrong), VaultAuthError);
});

test("after rotation old files stay readable, new files use the new key and the old code stops working", () => {
  const created = vault.createVault({ protect: true });
  const oldFile = vault.encryptFile(created.keyring, { kind: "note", id: "n1" }, Buffer.from("old"));
  const oldName = vault.assetFileName(created.keyring, sha("x"));
  const rotated = vault.rewrapVault({ keyring: created.keyring, rotate: true, protect: true });
  assert.notEqual(rotated.recoveryCode, created.recoveryCode);
  assert.notEqual(rotated.keyring.currentKeyId, created.keyring.currentKeyId);
  assert.equal(rotated.keyring.keys.length, 2);
  assert.throws(() => vault.openVault(rotated.vaultFile, created.recoveryCode), VaultCodeError);
  const opened = vault.openVault(rotated.vaultFile, rotated.recoveryCode);
  assert.equal(opened.vaultId, created.vaultId);
  assert.deepEqual(vault.decryptFile(opened.keyring, { kind: "note", id: "n1" }, oldFile), Buffer.from("old"));
  const newFile = vault.encryptFile(opened.keyring, { kind: "note", id: "n1" }, Buffer.from("new"));
  assert.equal(vault.fileKeyId(newFile), rotated.keyring.currentKeyId);
  assert.notEqual(vault.assetFileName(opened.keyring, sha("x")), oldName);
  assert.equal(vault.assetFileName(opened.keyring, sha("x"), created.keyring.currentKeyId), oldName);

  const final = vault.rewrapVault({ keyring: vault.dropOldKeys(opened.keyring), recoveryCode: rotated.recoveryCode, protect: true });
  const finalKeyring = vault.openVault(final.vaultFile, rotated.recoveryCode).keyring;
  assert.equal(finalKeyring.keys.length, 1);
  assert.throws(() => vault.decryptFile(finalKeyring, { kind: "note", id: "n1" }, oldFile), VaultAuthError);
  assert.deepEqual(vault.decryptFile(finalKeyring, { kind: "note", id: "n1" }, newFile), Buffer.from("new"));
});

test("parseKeyring rejects damaged keyrings", () => {
  assert.throws(() => vault.parseKeyring({}), VaultFormatError);
  const good = vault.serializeKeyring(vault.createKeyring("v"));
  assert.equal(vault.parseKeyring(good).vaultId, "v");
  assert.throws(() => vault.parseKeyring({ ...good, vaultId: "" }), VaultFormatError);
  assert.throws(() => vault.parseKeyring({ ...good, currentKeyId: "0000000000000000" }), VaultFormatError);
});
