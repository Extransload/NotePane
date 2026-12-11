// Google sign-in for sync (design 3.3) and the secrets file that keeps its
// refresh token next to the vault keyring and recovery code.
//
// Sign-in is the desktop loopback flow: open the default browser, Google sends
// the browser back to a temporary http://127.0.0.1:<port> server here. PKCE
// (S256) and a random `state` protect the code; the flow closes after 5
// minutes or on cancel. The only scope is drive.appdata. After sign-in the
// Google account ID from about.get pins the account: signing in again as
// someone else is refused.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const http = require("http");
const { writeFileAtomic } = require("../atomicWrite.cjs");
const { DriveNetworkError } = require("./drive.cjs");

const SCOPE = "https://www.googleapis.com/auth/drive.appdata";
const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const API_BASE = "https://www.googleapis.com";
const SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000;
// Refresh a little before Google's expiry so a request never carries a token
// that runs out on the way.
const EXPIRY_MARGIN_MS = 60 * 1000;

class SignInCancelledError extends Error {
  constructor(message = "Sign-in was cancelled") {
    super(message);
    this.name = "SignInCancelledError";
  }
}

class SignInTimeoutError extends Error {
  constructor() {
    super("Sign-in took longer than 5 minutes");
    this.name = "SignInTimeoutError";
  }
}

class AccountMismatchError extends Error {
  constructor({ expectedAccountId, expectedEmail, actualEmail }) {
    super(`Sign in as ${expectedEmail || "the account this device syncs with"}`);
    this.name = "AccountMismatchError";
    this.expectedAccountId = expectedAccountId;
    this.expectedEmail = expectedEmail;
    this.actualEmail = actualEmail;
  }
}

class SignInRequiredError extends Error {
  constructor(message = "Google sign-in is needed again") {
    super(message);
    this.name = "SignInRequiredError";
  }
}

// ---------------------------------------------------------------------------
// Secrets file: local/secrets.json.
// macOS/Linux: plain JSON written with mode 0600 from the first byte.
// Windows: the JSON encrypted with Electron safeStorage (DPAPI), stored as
// { "safeStorage": "<base64>" } in the same file.

function createSecretsStore({ filePath, platform = process.platform, safeStorage = null }) {
  const encrypt = platform === "win32";
  if (encrypt && !safeStorage) {
    throw new TypeError("Windows secrets need Electron safeStorage");
  }

  // An unreadable file (damaged JSON, or safeStorage that cannot decrypt it
  // after userData moved to another PC or Windows user) must not stop the app:
  // it is moved aside as secrets.unreadable-<time>.json, reported, and the
  // secrets start empty, so sync asks to sign in again.
  function read() {
    let text;
    try {
      text = fs.readFileSync(filePath, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") {
        return {};
      }
      throw error;
    }
    try {
      const stored = JSON.parse(text);
      if (!stored || typeof stored !== "object" || Array.isArray(stored)) {
        throw new Error("secrets.json does not hold an object");
      }
      if (typeof stored.safeStorage !== "string") {
        return stored;
      }
      if (!safeStorage) {
        throw new Error("These secrets were encrypted with safeStorage, which is not available");
      }
      const secrets = JSON.parse(safeStorage.decryptString(Buffer.from(stored.safeStorage, "base64")));
      if (!secrets || typeof secrets !== "object" || Array.isArray(secrets)) {
        throw new Error("secrets.json does not hold an object");
      }
      return secrets;
    } catch (error) {
      const timestamp = new Date().toISOString().replaceAll(":", "-");
      const movedTo = path.join(path.dirname(filePath), `secrets.unreadable-${timestamp}.json`);
      fs.renameSync(filePath, movedTo);
      console.error(`[NotePane] Could not read secrets.json; moved it to ${path.basename(movedTo)}:`, error);
      return {};
    }
  }

  function write(secrets) {
    const json = JSON.stringify(secrets, null, 2);
    const contents = encrypt
      ? JSON.stringify({ safeStorage: safeStorage.encryptString(json).toString("base64") })
      : json;
    writeFileAtomic(filePath, contents, { mode: 0o600 });
  }

  // Merges `patch` into the secrets; a null or undefined value deletes the key.
  function update(patch) {
    const next = { ...read() };
    for (const [key, value] of Object.entries(patch)) {
      if (value === null || value === undefined) {
        delete next[key];
      } else {
        next[key] = value;
      }
    }
    write(next);
    return next;
  }

  function clear() {
    fs.rmSync(filePath, { force: true });
  }

  return { read, write, update, clear };
}

// ---------------------------------------------------------------------------

function base64Url(buffer) {
  return buffer.toString("base64url");
}

const RESULT_PAGE = (title) =>
  `<!doctype html><meta charset="utf-8"><title>NotePane</title>` +
  `<body style="font-family:system-ui,sans-serif;padding:48px;text-align:center">` +
  `<h1 style="font-weight:600">${title}</h1><p>You can close this window and return to NotePane.</p></body>`;

function createGoogleAuth({
  clientId,
  clientSecret = "",
  secrets,
  openExternal,
  fetch: fetchImpl = globalThis.fetch,
  authEndpoint = AUTH_ENDPOINT,
  tokenEndpoint = TOKEN_ENDPOINT,
  apiBase = API_BASE,
  timeoutMs = SIGN_IN_TIMEOUT_MS,
  clock = () => Date.now(),
}) {
  if (!clientId) {
    throw new TypeError("Google sign-in needs a client ID");
  }
  let accessToken = null;
  let accessTokenExpiresAt = 0;
  let pendingCancel = null;
  let refreshing = null;

  async function postToken(form) {
    let response;
    try {
      response = await fetchImpl(tokenEndpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(form).toString(),
      });
    } catch (cause) {
      throw new DriveNetworkError(`Could not reach Google sign-in: ${cause?.message || cause}`, { cause });
    }
    const body = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, body };
  }

  async function fetchAccount(token) {
    let response;
    try {
      response = await fetchImpl(`${apiBase}/drive/v3/about?fields=user(permissionId,emailAddress)`, {
        headers: { authorization: `Bearer ${token}` },
      });
    } catch (cause) {
      throw new DriveNetworkError(`Could not reach Google Drive: ${cause?.message || cause}`, { cause });
    }
    if (!response.ok) {
      throw new Error(`Google did not return the account (${response.status})`);
    }
    const body = await response.json();
    return { accountId: body.user.permissionId, email: body.user.emailAddress };
  }

  function remember(tokenBody) {
    accessToken = tokenBody.access_token;
    accessTokenExpiresAt = clock() + Number(tokenBody.expires_in || 3600) * 1000 - EXPIRY_MARGIN_MS;
  }

  // Waits for Google to send the browser back; resolves with the code.
  function receiveCode({ loginHint }) {
    const verifier = base64Url(crypto.randomBytes(32));
    const challenge = base64Url(crypto.createHash("sha256").update(verifier).digest());
    const state = base64Url(crypto.randomBytes(24));

    return new Promise((resolve, reject) => {
      const server = http.createServer();
      let settled = false;
      let timer = null;
      const finish = (error, value) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        pendingCancel = null;
        server.close();
        server.closeAllConnections?.();
        if (error) {
          reject(error);
        } else {
          resolve(value);
        }
      };

      // Answers one request to the loopback address. Anything that is not
      // Google's reply to this sign-in (a stray or forged request) gets an
      // error page and the sign-in keeps waiting until its timeout.
      const handle = (request, response) => {
        const url = new URL(request.url, "http://127.0.0.1");
        const params = url.searchParams;
        if (url.pathname !== "/" || !(params.has("code") || params.has("error") || params.has("state"))) {
          response.writeHead(404).end();
          return;
        }
        const reply = (status, title) => {
          response.writeHead(status, { "content-type": "text/html; charset=utf-8", connection: "close" });
          response.end(RESULT_PAGE(title));
        };
        if (params.get("state") !== state) {
          reply(400, "This sign-in link is not valid");
          return;
        }
        if (params.has("error")) {
          reply(200, "Sign-in was cancelled");
          finish(new SignInCancelledError(`Google sign-in stopped: ${params.get("error")}`));
          return;
        }
        if (!params.get("code")) {
          reply(400, "This sign-in link is not valid");
          return;
        }
        reply(200, "Signed in");
        finish(null, { code: params.get("code"), verifier, redirectUri });
      };

      server.on("request", (request, response) => {
        try {
          handle(request, response);
        } catch {
          // A malformed request target: refuse it without touching the sign-in.
          if (!response.headersSent) {
            response.writeHead(400);
          }
          response.end();
        }
      });

      let redirectUri = "";
      server.on("error", (error) => finish(error));
      server.listen(0, "127.0.0.1", () => {
        redirectUri = `http://127.0.0.1:${server.address().port}`;
        const url = new URL(authEndpoint);
        url.search = new URLSearchParams({
          client_id: clientId,
          redirect_uri: redirectUri,
          response_type: "code",
          scope: SCOPE,
          code_challenge: challenge,
          code_challenge_method: "S256",
          state,
          access_type: "offline",
          prompt: "consent",
          ...(loginHint ? { login_hint: loginHint } : {}),
        }).toString();
        timer = setTimeout(() => finish(new SignInTimeoutError()), timeoutMs);
        pendingCancel = () => finish(new SignInCancelledError());
        Promise.resolve()
          .then(() => openExternal(url.toString()))
          .catch((error) => finish(error));
      });
    });
  }

  // Signs in through the browser. `expectedAccountId` is the account a
  // finished connection pinned (sync-state.json); with it, a different Google
  // account is refused and nothing is stored. A sign-in that never finished
  // connecting pins nothing.
  async function signIn({ expectedAccountId, expectedEmail, loginHint } = {}) {
    if (pendingCancel) {
      pendingCancel();
    }
    const pinnedId = expectedAccountId || null;
    const { code, verifier, redirectUri } = await receiveCode({ loginHint });
    const exchange = await postToken({
      client_id: clientId,
      ...(clientSecret ? { client_secret: clientSecret } : {}),
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    });
    if (!exchange.ok || !exchange.body.access_token) {
      throw new Error(`Google sign-in failed: ${exchange.body.error_description || exchange.body.error || exchange.status}`);
    }
    if (!exchange.body.refresh_token) {
      throw new Error("Google sign-in did not grant offline access");
    }
    const account = await fetchAccount(exchange.body.access_token);
    if (pinnedId && account.accountId !== pinnedId) {
      throw new AccountMismatchError({
        expectedAccountId: pinnedId,
        expectedEmail: expectedEmail || loginHint,
        actualEmail: account.email,
      });
    }
    secrets.update({
      googleRefreshToken: exchange.body.refresh_token,
      googleAccountId: account.accountId,
      googleEmail: account.email,
    });
    remember(exchange.body);
    return account;
  }

  function cancelSignIn() {
    pendingCancel?.();
  }

  async function refresh() {
    const refreshToken = secrets.read().googleRefreshToken;
    if (!refreshToken) {
      throw new SignInRequiredError();
    }
    const result = await postToken({
      client_id: clientId,
      ...(clientSecret ? { client_secret: clientSecret } : {}),
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    });
    if (!result.ok) {
      if (result.body.error === "invalid_grant") {
        // Revoked, or unused for six months: the account stays pinned.
        secrets.update({ googleRefreshToken: null });
        throw new SignInRequiredError();
      }
      throw new Error(`Google token refresh failed: ${result.body.error || result.status}`);
    }
    remember(result.body);
    if (result.body.refresh_token) {
      secrets.update({ googleRefreshToken: result.body.refresh_token });
    }
    return accessToken;
  }

  async function getAccessToken({ forceRefresh = false } = {}) {
    if (!forceRefresh && accessToken && clock() < accessTokenExpiresAt) {
      return accessToken;
    }
    // Concurrent callers share one refresh.
    if (!refreshing) {
      refreshing = refresh().finally(() => {
        refreshing = null;
      });
    }
    return refreshing;
  }

  function isSignedIn() {
    return Boolean(secrets.read().googleRefreshToken);
  }

  function getAccount() {
    const saved = secrets.read();
    return saved.googleAccountId ? { accountId: saved.googleAccountId, email: saved.googleEmail } : null;
  }

  // Disconnect: forget this device's tokens. Google's revoke endpoint is not
  // called, because it is unconfirmed whether that also signs out the user's
  // other devices (design 3.3).
  function forgetTokens() {
    accessToken = null;
    accessTokenExpiresAt = 0;
    secrets.update({ googleRefreshToken: null, googleAccountId: null, googleEmail: null });
  }

  return { signIn, cancelSignIn, getAccessToken, isSignedIn, getAccount, forgetTokens };
}

module.exports = {
  AccountMismatchError,
  createGoogleAuth,
  createSecretsStore,
  SCOPE,
  SignInCancelledError,
  SignInRequiredError,
  SignInTimeoutError,
};
