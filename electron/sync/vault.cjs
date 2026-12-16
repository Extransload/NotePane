// Drive encryption for device sync (design 3.4): the keyring, the recovery code, vault.bin and the
// encrypted file format. Node `crypto` only; no I/O.
//
// Keyring: { vaultId, currentKeyId, keys: [{ keyId, key: Buffer(32) }] }. Old keys stay after a rotation so
// files written with them stay readable; `dropOldKeys` removes them once Drive holds none; `mergeKeyrings`
// takes in a newer keyring without losing old keys.
//
// vault.bin:  "NPVAULT" | format u8 | vaultId length u8 | vaultId utf8 | IV(12) | tag(16) | ciphertext
//             ciphertext = AES-256-GCM(JSON keyring), everything before the IV authenticated as additional data,
//             under a key the format names:
//             1, extra protection: HKDF-SHA256(recovery code, salt=vaultId, "notepane-vault-kek"); only the code
//                opens it, so neither Google nor anyone in the Google account can read the notes.
//             2, the account (the default): HKDF-SHA256(vaultId, salt=vaultId, "notepane-vault-account"); whoever can
//                read the Drive app folder can open it, so the Google sign-in is all a new device needs.
// file:       "NPE" | format u8 | vaultId length u8 | vaultId utf8 | keyId(8) | IV(12) | tag(16) | ciphertext
//             additional data = the header before the IV, then kind, NUL, id.
const crypto = require("node:crypto");

const VAULT_MAGIC = Buffer.from("NPVAULT", "ascii");
// Sealed with a recovery code (extra protection), or only with the vault's own ID (the account).
const VAULT_FORMAT_CODE = 1;
const VAULT_FORMAT_ACCOUNT = 2;
const VAULT_FORMAT_NEWEST = VAULT_FORMAT_ACCOUNT;
const FILE_MAGIC = Buffer.from("NPE", "ascii");
const FILE_FORMAT = 1;
const KEY_ID_BYTES = 8;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_CHARS = 24; // 120 bits, 5 bits a character
const CODE_GROUP = 4;

class VaultCodeError extends Error {
  constructor(message = "The recovery code does not open this vault.") {
    super(message);
    this.name = "VaultCodeError";
  }
}

class VaultAuthError extends Error {
  constructor(message = "The file could not be decrypted.") {
    super(message);
    this.name = "VaultAuthError";
  }
}

class VaultFormatError extends Error {
  constructor(message = "The vault file is not in a known format.", { newerFormat = false, format = null } = {}) {
    super(message);
    this.name = "VaultFormatError";
    // true when vault.bin or a file was written by a newer app ("Update to sync", design 8.1)
    this.newerFormat = newerFormat;
    this.format = format;
  }
}

// A file under a keyId this keyring does not hold (another device rotated the key: ask for the new code).
class VaultUnknownKeyError extends VaultAuthError {
  constructor(keyId) {
    super("The file uses a key this device does not have.");
    this.name = "VaultUnknownKeyError";
    this.keyId = keyId;
  }
}

// A file of another vault (left over from before "Delete synced data").
class VaultOtherVaultError extends VaultAuthError {
  constructor(vaultId) {
    super("The file belongs to another vault.");
    this.name = "VaultOtherVaultError";
    this.vaultId = vaultId;
  }
}

const hkdf = (secret, salt, info) => Buffer.from(crypto.hkdfSync("sha256", secret, salt, Buffer.from(info, "utf8"), 32));

function newKey() {
  return { keyId: crypto.randomBytes(KEY_ID_BYTES).toString("hex"), key: crypto.randomBytes(32) };
}

function createKeyring(vaultId) {
  if (!vaultId) throw new TypeError("a keyring needs a vaultId");
  const key = newKey();
  return { vaultId, currentKeyId: key.keyId, keys: [key] };
}

// A new current key, every old key kept (rotation step 2).
function rotateKeyring(keyring) {
  const key = newKey();
  return { vaultId: keyring.vaultId, currentKeyId: key.keyId, keys: [key, ...keyring.keys] };
}

// `newer` (e.g. just opened from a rotated vault.bin) becomes current; every key of `mine` stays
// unless `mine` belongs to another vault.
function mergeKeyrings(mine, newer) {
  if (!mine || mine.vaultId !== newer.vaultId) return newer;
  const known = new Set(newer.keys.map((entry) => entry.keyId));
  return { vaultId: newer.vaultId, currentKeyId: newer.currentKeyId, keys: [...newer.keys, ...mine.keys.filter((entry) => !known.has(entry.keyId))] };
}

function keyIds(keyring) {
  return keyring.keys.map((entry) => entry.keyId);
}

// Only the current key (rotation step 4, after Drive holds no file under an old keyId).
function dropOldKeys(keyring) {
  return { vaultId: keyring.vaultId, currentKeyId: keyring.currentKeyId, keys: keyring.keys.filter((entry) => entry.keyId === keyring.currentKeyId) };
}

function findKey(keyring, keyId) {
  return keyring.keys.find((entry) => entry.keyId === keyId) || null;
}

function currentKey(keyring) {
  const key = findKey(keyring, keyring.currentKeyId);
  if (!key) throw new VaultFormatError("The keyring has no current key.");
  return key;
}

function serializeKeyring(keyring) {
  return {
    vaultId: keyring.vaultId,
    currentKeyId: keyring.currentKeyId,
    keys: keyring.keys.map(({ keyId, key }) => ({ keyId, key: key.toString("base64") })),
  };
}

function parseKeyring(value) {
  const keys = Array.isArray(value?.keys) ? value.keys : [];
  const keyring = {
    vaultId: String(value?.vaultId || ""),
    currentKeyId: String(value?.currentKeyId || ""),
    keys: keys.map(({ keyId, key }) => ({ keyId: String(keyId), key: Buffer.from(String(key), "base64") })),
  };
  if (!keyring.vaultId || !keyring.keys.length || keyring.keys.some(({ keyId, key }) => !/^[0-9a-f]{16}$/.test(keyId) || key.length !== 32)) {
    throw new VaultFormatError("The keyring is not valid.");
  }
  currentKey(keyring);
  return keyring;
}

// Recovery code ---------------------------------------------------------------------------------

function formatRecoveryCode(compact) {
  return compact.match(new RegExp(`.{1,${CODE_GROUP}}`, "g")).join("-");
}

function createRecoveryCode() {
  const bytes = crypto.randomBytes(15); // 120 bits
  let bits = 0n;
  for (const byte of bytes) bits = (bits << 8n) | BigInt(byte);
  let compact = "";
  for (let index = CODE_CHARS - 1; index >= 0; index -= 1) compact += CROCKFORD[Number((bits >> BigInt(index * 5)) & 31n)];
  return formatRecoveryCode(compact);
}

// "abcd efgh-…" -> "ABCD-EFGH-…". Case, spaces and hyphens are ignored; I/L read as 1 and O as 0
// (Crockford), since the code never contains them. Throws VaultCodeError when it cannot be a code.
function normalizeRecoveryCode(text) {
  const compact = String(text ?? "")
    .toUpperCase()
    .replace(/[\s-]+/g, "")
    .replace(/[IL]/g, "1")
    .replace(/O/g, "0");
  if (compact.length !== CODE_CHARS || [...compact].some((char) => !CROCKFORD.includes(char))) {
    throw new VaultCodeError("A recovery code is 24 letters and digits.");
  }
  return formatRecoveryCode(compact);
}

// The key that seals the keyring: the recovery code's, or, with no code, the vault ID's own.
function wrappingKey(recoveryCode, vaultId) {
  const salt = Buffer.from(vaultId, "utf8");
  if (recoveryCode === null) {
    return hkdf(salt, salt, "notepane-vault-account");
  }
  const code = normalizeRecoveryCode(recoveryCode).replace(/-/g, "");
  return hkdf(Buffer.from(code, "ascii"), salt, "notepane-vault-kek");
}

// vault.bin -------------------------------------------------------------------------------------

function vaultHeader(vaultId, format) {
  const id = Buffer.from(vaultId, "utf8");
  if (!id.length || id.length > 255) throw new VaultFormatError("The vault ID is not valid.");
  return Buffer.concat([VAULT_MAGIC, Buffer.from([format, id.length]), id]);
}

// `recoveryCode` null seals it for the account (format 2), a code for extra protection (format 1).
function sealVault(keyring, recoveryCode) {
  const { vaultId } = keyring;
  const header = vaultHeader(vaultId, recoveryCode === null ? VAULT_FORMAT_ACCOUNT : VAULT_FORMAT_CODE);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv("aes-256-gcm", wrappingKey(recoveryCode, vaultId), iv);
  cipher.setAAD(header);
  const body = Buffer.concat([cipher.update(JSON.stringify(serializeKeyring(keyring)), "utf8"), cipher.final()]);
  return Buffer.concat([header, iv, cipher.getAuthTag(), body]);
}

// { vaultId, format, headerLength, protected } without the code; `protected` is true when only a recovery
// code opens it. Throws VaultFormatError; `newerFormat` is true when a newer app wrote it ("Update to sync").
function readVaultHeader(vaultFile) {
  const data = Buffer.from(vaultFile);
  const at = VAULT_MAGIC.length;
  if (data.length < at + 2 || !data.subarray(0, at).equals(VAULT_MAGIC)) throw new VaultFormatError();
  const format = data[at];
  if (format > VAULT_FORMAT_NEWEST) throw new VaultFormatError(`Vault format ${format} is newer than this app.`, { newerFormat: true, format });
  if (format !== VAULT_FORMAT_CODE && format !== VAULT_FORMAT_ACCOUNT) throw new VaultFormatError(undefined, { format });
  const idLength = data[at + 1];
  const headerLength = at + 2 + idLength;
  if (!idLength || data.length < headerLength + IV_BYTES + TAG_BYTES) throw new VaultFormatError();
  return { vaultId: data.subarray(at + 2, headerLength).toString("utf8"), format, headerLength, protected: format === VAULT_FORMAT_CODE };
}

// A new vault, for the account (no code) unless `protect` asks for a recovery code.
function createVault({ protect = false } = {}) {
  const vaultId = crypto.randomUUID();
  const keyring = createKeyring(vaultId);
  const recoveryCode = protect ? createRecoveryCode() : null;
  return { vaultId, keyring, recoveryCode, vaultFile: sealVault(keyring, recoveryCode) };
}

// { vaultId, keyring, protected }. An account vault opens without a code, whatever is passed; a protected one
// needs its code: a wrong or missing code throws VaultCodeError, a damaged file VaultFormatError.
function openVault(vaultFile, recoveryCode) {
  const data = Buffer.from(vaultFile);
  const { vaultId, headerLength, protected: isProtected } = readVaultHeader(data);
  if (isProtected && !recoveryCode) throw new VaultCodeError("This vault needs its recovery code.");
  const key = wrappingKey(isProtected ? recoveryCode : null, vaultId);
  const iv = data.subarray(headerLength, headerLength + IV_BYTES);
  const tag = data.subarray(headerLength + IV_BYTES, headerLength + IV_BYTES + TAG_BYTES);
  let plain;
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(data.subarray(0, headerLength));
    decipher.setAuthTag(tag);
    plain = Buffer.concat([decipher.update(data.subarray(headerLength + IV_BYTES + TAG_BYTES)), decipher.final()]);
  } catch {
    throw new VaultCodeError();
  }
  const keyring = parseKeyring(JSON.parse(plain.toString("utf8")));
  if (keyring.vaultId !== vaultId) throw new VaultFormatError("The vault file's keyring belongs to another vault.");
  return { vaultId, keyring, protected: isProtected };
}

// Re-seal a keyring (its own vaultId). With `rotate: true` a new current key is added (old keys kept).
// `protect: false` seals it for the account, with no code; `protect: true` with a recovery code, the one given
// (e.g. after `dropOldKeys`) or a new one. Returns { vaultId, keyring, recoveryCode (null for the account),
// vaultFile }.
function rewrapVault({ keyring, recoveryCode = null, rotate = false, protect }) {
  if (typeof protect !== "boolean") throw new TypeError("rewrapVault needs `protect`");
  const nextKeyring = rotate ? rotateKeyring(keyring) : keyring;
  const code = !protect ? null : recoveryCode ? normalizeRecoveryCode(recoveryCode) : createRecoveryCode();
  return { vaultId: nextKeyring.vaultId, keyring: nextKeyring, recoveryCode: code, vaultFile: sealVault(nextKeyring, code) };
}

// Files -----------------------------------------------------------------------------------------

function fileAad(header, kind, id) {
  if (!kind || id === undefined || id === null || id === "") throw new TypeError("encrypted files need a kind and an id");
  return Buffer.concat([header, Buffer.from(`${kind}\0${id}`, "utf8")]);
}

function encryptFile(keyring, { kind, id }, plaintext) {
  const { keyId, key } = currentKey(keyring);
  const vaultId = Buffer.from(keyring.vaultId, "utf8");
  const header = Buffer.concat([FILE_MAGIC, Buffer.from([FILE_FORMAT, vaultId.length]), vaultId, Buffer.from(keyId, "hex")]);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(fileAad(header, kind, id));
  const body = Buffer.concat([cipher.update(Buffer.from(plaintext)), cipher.final()]);
  return Buffer.concat([header, iv, cipher.getAuthTag(), body]);
}

// { format, vaultId, keyId, headerLength } read without a key, or null when it is not an encrypted
// NotePane file. A newer file format gives { format, newerFormat: true } (vaultId/keyId unknown).
function readFileHeader(data) {
  const buffer = Buffer.from(data);
  const at = FILE_MAGIC.length;
  if (buffer.length < at + 2 || !buffer.subarray(0, at).equals(FILE_MAGIC)) return null;
  const format = buffer[at];
  if (format > FILE_FORMAT) return { format, newerFormat: true, vaultId: null, keyId: null, headerLength: null };
  if (format !== FILE_FORMAT) return null;
  const idLength = buffer[at + 1];
  const headerLength = at + 2 + idLength + KEY_ID_BYTES;
  if (!idLength || buffer.length < headerLength + IV_BYTES + TAG_BYTES) return null;
  return {
    format,
    newerFormat: false,
    vaultId: buffer.subarray(at + 2, at + 2 + idLength).toString("utf8"),
    keyId: buffer.subarray(at + 2 + idLength, headerLength).toString("hex"),
    headerLength,
  };
}

// The keyId a file was written with, or null (rotation scans).
function fileKeyId(data) {
  return readFileHeader(data)?.keyId || null;
}

// Errors, most specific first: VaultFormatError{newerFormat} (newer app), VaultOtherVaultError,
// VaultUnknownKeyError, then VaultAuthError (not ours / wrong kind or id / tampered).
function decryptFile(keyring, { kind, id }, data) {
  const buffer = Buffer.from(data);
  const header = readFileHeader(buffer);
  if (!header) throw new VaultAuthError("The file is not an encrypted NotePane file.");
  if (header.newerFormat) throw new VaultFormatError(`File format ${header.format} is newer than this app.`, { newerFormat: true, format: header.format });
  if (header.vaultId !== keyring.vaultId) throw new VaultOtherVaultError(header.vaultId);
  const entry = findKey(keyring, header.keyId);
  if (!entry) throw new VaultUnknownKeyError(header.keyId);
  const at = header.headerLength;
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", entry.key, buffer.subarray(at, at + IV_BYTES));
    decipher.setAAD(fileAad(buffer.subarray(0, at), kind, id));
    decipher.setAuthTag(buffer.subarray(at + IV_BYTES, at + IV_BYTES + TAG_BYTES));
    return Buffer.concat([decipher.update(buffer.subarray(at + IV_BYTES + TAG_BYTES)), decipher.final()]);
  } catch {
    throw new VaultAuthError();
  }
}

// JSON helpers with the inner-ID check: the object's `idField` must equal the ID in the file name.
function encryptJson(keyring, { kind, id }, value) {
  return encryptFile(keyring, { kind, id }, Buffer.from(JSON.stringify(value), "utf8"));
}

function checkInnerId(value, id, idField = "id") {
  if (!value || typeof value !== "object" || String(value[idField]) !== String(id)) {
    throw new VaultAuthError("The file's contents belong to a different ID.");
  }
  return value;
}

function decryptJson(keyring, { kind, id }, data, { idField = "id" } = {}) {
  let value;
  try {
    value = JSON.parse(decryptFile(keyring, { kind, id }, data).toString("utf8"));
  } catch (error) {
    if (error instanceof VaultAuthError) throw error;
    throw new VaultAuthError("The file's contents are not valid.");
  }
  return idField ? checkInnerId(value, id, idField) : value;
}

// Assets ----------------------------------------------------------------------------------------

function assetNameKey(key) {
  return hkdf(key, Buffer.alloc(0), "notepane-asset-name");
}

// `asset-<HMAC>.bin` middle part for a sha256 (hex), under the current key or a given keyId.
function assetFileName(keyring, sha256, keyId = keyring.currentKeyId) {
  const entry = findKey(keyring, keyId);
  if (!entry) throw new VaultAuthError("The keyring has no such key.");
  return crypto.createHmac("sha256", assetNameKey(entry.key)).update(String(sha256).toLowerCase(), "utf8").digest("hex");
}

function encryptAsset(keyring, sha256, data) {
  return encryptFile(keyring, { kind: "asset", id: String(sha256).toLowerCase() }, data);
}

// Decrypts and checks the content's sha256.
function decryptAsset(keyring, sha256, data) {
  const id = String(sha256).toLowerCase();
  const plain = decryptFile(keyring, { kind: "asset", id }, data);
  if (crypto.createHash("sha256").update(plain).digest("hex") !== id) throw new VaultAuthError("The file's contents do not match its hash.");
  return plain;
}

module.exports = {
  VaultAuthError,
  VaultCodeError,
  VaultFormatError,
  VaultOtherVaultError,
  VaultUnknownKeyError,
  assetFileName,
  checkInnerId,
  createKeyring,
  createRecoveryCode,
  createVault,
  decryptAsset,
  decryptFile,
  decryptJson,
  dropOldKeys,
  encryptAsset,
  encryptFile,
  encryptJson,
  fileKeyId,
  keyIds,
  mergeKeyrings,
  readFileHeader,
  normalizeRecoveryCode,
  openVault,
  parseKeyring,
  readVaultHeader,
  rewrapVault,
  rotateKeyring,
  serializeKeyring,
};
