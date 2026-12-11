// The one place for the Google sign-in settings of this build (design 3.3).
// A desktop-app OAuth client ID is not a secret; Google gives desktop apps a
// client secret too, and that one ships inside the app, so it is not secret
// either. Until the Google Cloud project exists both stay empty, and the Sync
// page tells the user that sync is not available in this build.
const GOOGLE_CLIENT_ID = "";
const GOOGLE_CLIENT_SECRET = "";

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
