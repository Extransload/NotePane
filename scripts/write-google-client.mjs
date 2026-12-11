#!/usr/bin/env node
// Writes electron/sync/googleClient.json, the Google sign-in client a build ships with
// (electron/sync/config.cjs), from GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET. The release
// workflow runs it with the repository secrets of the same names. Without both values it writes
// nothing, and that build has sync turned off.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const target = path.join(ROOT, "electron/sync/googleClient.json");
const clientId = process.env.GOOGLE_CLIENT_ID?.trim() ?? "";
const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim() ?? "";

if (!clientId || !clientSecret) {
  console.log("write-google-client: GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET is unset; this build has no sync.");
} else {
  fs.writeFileSync(target, `${JSON.stringify({ clientId, clientSecret }, null, 2)}\n`, { mode: 0o600 });
  console.log("write-google-client: wrote electron/sync/googleClient.json.");
}
