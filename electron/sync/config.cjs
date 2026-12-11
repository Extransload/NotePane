// The one place for the Google sign-in settings of this build (design 3.3).
// The desktop OAuth client (Google Cloud project "NotePane", desktop client "NotePane") comes from
// electron/sync/googleClient.json, which git ignores: a release build writes it from the
// repository secrets GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (scripts/write-google-client.mjs,
// .github/workflows/release.yml), and a developer keeps a copy locally. Google treats a desktop
// app's client secret as visible to anyone who has the app, but it stays out of the public
// repository. Without the file both are empty, and the Sync page says sync is not available in
// this build.
function readGoogleClient() {
  try {
    const client = require("./googleClient.json");
    return {
      id: typeof client.clientId === "string" ? client.clientId : "",
      secret: typeof client.clientSecret === "string" ? client.clientSecret : "",
    };
  } catch {
    return { id: "", secret: "" };
  }
}

const googleClient = readGoogleClient();
const GOOGLE_CLIENT_ID = googleClient.id;
const GOOGLE_CLIENT_SECRET = googleClient.secret;

// Test runs only (BLOCKNOTE_STICKY_QUIET=1, as the Electron end-to-end suite starts the app): a
// local folder standing in for Google Drive (electron/sync/drive.cjs createFakeDrive) and a
// sign-in that needs no browser, so two app instances can sync with each other. Empty otherwise.
const TEST_FAKE_DRIVE_DIRECTORY = process.env.BLOCKNOTE_STICKY_QUIET === "1"
  ? process.env.NOTEPANE_TEST_FAKE_DRIVE ?? ""
  : "";

function isSyncAvailable() {
  return GOOGLE_CLIENT_ID.length > 0 || TEST_FAKE_DRIVE_DIRECTORY.length > 0;
}

module.exports = {
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  TEST_FAKE_DRIVE_DIRECTORY,
  isSyncAvailable,
};
