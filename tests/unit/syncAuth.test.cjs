// Google sign-in for device sync (docs/superpowers/specs/2026-12-02-remote-sync-design.md, 3.3, 7):
// the loopback PKCE flow end to end against a local stand-in for Google's sign-in and token
// endpoints, token refresh, account pinning, and the secrets file.

const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const net = require("net");
const os = require("os");
const path = require("path");
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  AccountMismatchError,
  createGoogleAuth,
  createSecretsStore,
  SCOPE,
  SignInCancelledError,
  SignInRequiredError,
  SignInTimeoutError,
} = require("../../electron/sync/googleAuth.cjs");
const { isSyncAvailable, GOOGLE_CLIENT_ID, TEST_FAKE_DRIVE_DIRECTORY } = require("../../electron/sync/config.cjs");

// The plain secrets file. Windows' encrypted form has tests of its own below; the rest name the
// format, so they run the same on every system (the default follows process.platform, and
// Windows needs Electron's safeStorage).
const PLAIN_SECRETS = { platform: "darwin" };

const temporaryDirectories = [];

function createTemporaryDirectory() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "notepane-auth-"));
  temporaryDirectories.push(directory);
  return directory;
}

test.after(() => {
  while (temporaryDirectories.length > 0) {
    fs.rmSync(temporaryDirectories.pop(), { recursive: true, force: true });
  }
});

// Google's token endpoint and about.get, with one signed-in account at a time.
async function startFakeGoogle() {
  const state = {
    account: { permissionId: "perm-1", emailAddress: "you@gmail.com" },
    challenges: new Map(), // code -> code_challenge
    refreshTokens: new Set(),
    accessTokens: new Set(),
    tokenRequests: [],
    issued: 0,
  };
  const server = http.createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) {
      body += chunk;
    }
    const url = new URL(request.url, "http://127.0.0.1");
    const send = (status, json) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(json));
    };
    if (url.pathname === "/token") {
      const form = new URLSearchParams(body);
      state.tokenRequests.push(Object.fromEntries(form));
      const issue = (withRefresh) => {
        state.issued += 1;
        const accessToken = `access-${state.issued}`;
        state.accessTokens.add(accessToken);
        const result = { access_token: accessToken, expires_in: 3600, token_type: "Bearer" };
        if (withRefresh) {
          result.refresh_token = `refresh-${state.issued}`;
          state.refreshTokens.add(result.refresh_token);
        }
        return result;
      };
      if (form.get("grant_type") === "authorization_code") {
        const challenge = state.challenges.get(form.get("code"));
        const expected = crypto.createHash("sha256").update(form.get("code_verifier") || "").digest("base64url");
        if (!challenge || challenge !== expected) {
          send(400, { error: "invalid_grant" });
          return;
        }
        state.challenges.delete(form.get("code"));
        send(200, issue(true));
      } else if (state.refreshTokens.has(form.get("refresh_token"))) {
        send(200, issue(false));
      } else {
        send(400, { error: "invalid_grant", error_description: "Token has been expired or revoked." });
      }
    } else if (url.pathname === "/drive/v3/about") {
      const token = (request.headers.authorization || "").replace("Bearer ", "");
      if (!state.accessTokens.has(token)) {
        send(401, { error: { code: 401 } });
        return;
      }
      send(200, { user: state.account });
    } else {
      send(404, {});
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { state, base, close: () => new Promise((resolve) => server.close(resolve)) };
}

// Sends a raw request whose target `new URL` cannot parse; resolves with the status line.
function sendMalformedRequest(address) {
  return new Promise((resolve) => {
    const socket = net.connect(Number(address.port), address.hostname, () => {
      socket.write("GET //[ HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n");
    });
    let answer = "";
    socket.on("data", (chunk) => {
      answer += chunk;
    });
    socket.on("close", () => resolve(answer.split("\r\n")[0]));
    socket.on("error", () => resolve(""));
  });
}

// The browser: Google's consent page sends it back to the loopback address.
function browser(google, { forgedFirst = false, deny = false } = {}) {
  const opened = [];
  const strayAnswers = [];
  const openExternal = async (address) => {
    const url = new URL(address);
    opened.push(url);
    const code = `code-${opened.length}`;
    google.state.challenges.set(code, url.searchParams.get("code_challenge"));
    const back = new URL(url.searchParams.get("redirect_uri"));
    back.searchParams.set("state", url.searchParams.get("state"));
    if (deny) {
      back.searchParams.set("error", "access_denied");
    } else {
      back.searchParams.set("code", code);
    }
    // Arrive a moment later, as a real browser would; an unrelated request first.
    setTimeout(async () => {
      await fetch(new URL("/favicon.ico", back)).catch(() => {});
      if (forgedFirst) {
        const forged = new URL(back);
        forged.searchParams.set("state", "forged");
        forged.searchParams.set("code", "attacker-code");
        strayAnswers.push((await fetch(forged)).status);
        strayAnswers.push(await sendMalformedRequest(back));
      }
      await fetch(back).catch(() => {});
    }, 5);
  };
  return { opened, openExternal, strayAnswers };
}

async function withAuth(run, options = {}) {
  const directory = createTemporaryDirectory();
  const secretsPath = path.join(directory, "local", "secrets.json");
  const secrets = createSecretsStore({ filePath: secretsPath, ...PLAIN_SECRETS });
  // Started last, so nothing between here and the try can leave its server open.
  const google = await startFakeGoogle();
  const tab = browser(google, options.browser);
  let now = 1_000_000;
  const auth = createGoogleAuth({
    clientId: "client-123.apps.googleusercontent.com",
    clientSecret: "not-a-secret",
    secrets,
    openExternal: options.openExternal || tab.openExternal,
    authEndpoint: `${google.base}/auth`,
    tokenEndpoint: `${google.base}/token`,
    apiBase: google.base,
    timeoutMs: options.timeoutMs,
    clock: () => now,
  });
  try {
    await run({
      auth,
      google,
      secrets,
      secretsPath,
      tab,
      advance: (milliseconds) => {
        now += milliseconds;
      },
    });
  } finally {
    await google.close();
  }
}

test("sync is unavailable until the build has a Google client ID (or a test run gives a fake Drive)", () => {
  assert.equal(isSyncAvailable(), GOOGLE_CLIENT_ID.length > 0 || TEST_FAKE_DRIVE_DIRECTORY.length > 0);
});

test("sign-in: loopback PKCE flow stores the refresh token and pins the account", async () => {
  await withAuth(async ({ auth, google, secrets, tab }) => {
    assert.equal(auth.isSignedIn(), false);
    assert.deepEqual(await auth.signIn(), { accountId: "perm-1", email: "you@gmail.com" });
    const url = tab.opened[0];
    assert.equal(url.searchParams.get("scope"), SCOPE);
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    assert.equal(url.searchParams.get("access_type"), "offline");
    assert.match(url.searchParams.get("redirect_uri"), /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.ok(url.searchParams.get("state").length >= 32);
    const exchange = google.state.tokenRequests[0];
    assert.equal(exchange.client_secret, "not-a-secret");
    assert.equal(exchange.redirect_uri, url.searchParams.get("redirect_uri"));

    assert.deepEqual(secrets.read(), {
      googleRefreshToken: "refresh-1",
      googleAccountId: "perm-1",
      googleEmail: "you@gmail.com",
    });
    assert.equal(auth.isSignedIn(), true);
    assert.deepEqual(auth.getAccount(), { accountId: "perm-1", email: "you@gmail.com" });
    assert.equal(await auth.getAccessToken(), "access-1");

    // The loopback server is gone after sign-in.
    await assert.rejects(fetch(url.searchParams.get("redirect_uri")));
  });
});

test("sign-in: a reply with another state or a malformed request is refused, and the sign-in keeps waiting", async () => {
  await withAuth(
    async ({ auth, google, tab }) => {
      assert.deepEqual(await auth.signIn(), { accountId: "perm-1", email: "you@gmail.com" });
      assert.equal(tab.strayAnswers[0], 400, "the forged reply gets an error page");
      assert.match(tab.strayAnswers[1], /^HTTP\/1\.1 400/, "the malformed request is answered, not thrown");
      assert.equal(google.state.tokenRequests.length, 1, "only the genuine code is exchanged");
      assert.equal(google.state.tokenRequests[0].code, "code-1");
    },
    { browser: { forgedFirst: true } },
  );
});

test("sign-in: a denied consent and Cancel both stop the flow", async () => {
  await withAuth(
    async ({ auth }) => {
      await assert.rejects(auth.signIn(), SignInCancelledError);
    },
    { browser: { deny: true } },
  );
  await withAuth(
    async ({ auth }) => {
      const pending = auth.signIn();
      setTimeout(() => auth.cancelSignIn(), 20);
      await assert.rejects(pending, SignInCancelledError);
    },
    { openExternal: async () => {} },
  );
});

test("sign-in: closes after the timeout", async () => {
  await withAuth(
    async ({ auth }) => {
      await assert.rejects(auth.signIn(), SignInTimeoutError);
    },
    { openExternal: async () => {}, timeoutMs: 50 },
  );
});

test("sign-in again as another Google account is refused once a connection pinned the account", async () => {
  await withAuth(async ({ auth, google, secrets }) => {
    await auth.signIn();
    google.state.account = { permissionId: "perm-2", emailAddress: "someone@gmail.com" };
    const error = await auth
      .signIn({ expectedAccountId: "perm-1", loginHint: "you@gmail.com" })
      .catch((caught) => caught);
    assert.ok(error instanceof AccountMismatchError);
    assert.equal(error.expectedEmail, "you@gmail.com");
    assert.equal(error.message, "Sign in as you@gmail.com");
    assert.equal(secrets.read().googleRefreshToken, "refresh-1", "the pinned account's token stays");

    // The pin comes from the connection (sync-state.json), even with empty secrets.
    secrets.clear();
    await assert.rejects(auth.signIn({ expectedAccountId: "perm-1" }), AccountMismatchError);
    assert.deepEqual(secrets.read(), {});
  });
});

test("a sign-in that never finished connecting pins nothing", async () => {
  await withAuth(async ({ auth, google }) => {
    // Signed in, then Cancel on the question before connecting: no pin from sync-state.json.
    await auth.signIn();
    google.state.account = { permissionId: "perm-2", emailAddress: "someone@gmail.com" };
    assert.deepEqual(await auth.signIn(), { accountId: "perm-2", email: "someone@gmail.com" });
    assert.deepEqual(auth.getAccount(), { accountId: "perm-2", email: "someone@gmail.com" });
  });
});

test("access tokens are refreshed when they run out; a revoked refresh token needs sign-in again", async () => {
  await withAuth(async ({ auth, google, secrets, advance }) => {
    await auth.signIn();
    assert.equal(await auth.getAccessToken(), "access-1");
    advance(3600 * 1000);
    const [first, second] = await Promise.all([auth.getAccessToken(), auth.getAccessToken()]);
    assert.equal(first, "access-2");
    assert.equal(second, "access-2", "one refresh serves both callers");
    assert.equal(google.state.tokenRequests.at(-1).grant_type, "refresh_token");
    assert.equal(await auth.getAccessToken({ forceRefresh: true }), "access-3");

    google.state.refreshTokens.clear();
    await assert.rejects(auth.getAccessToken({ forceRefresh: true }), SignInRequiredError);
    assert.equal(auth.isSignedIn(), false);
    assert.equal(secrets.read().googleAccountId, "perm-1", "the account stays pinned");

    auth.forgetTokens();
    assert.deepEqual(secrets.read(), {});
    await assert.rejects(auth.getAccessToken(), SignInRequiredError);
  });
});

test("secrets file is written with mode 0600 and merges updates", { skip: process.platform === "win32" }, () => {
  const directory = createTemporaryDirectory();
  const filePath = path.join(directory, "local", "secrets.json");
  const secrets = createSecretsStore({ filePath });
  const previousMask = process.umask(0o022);
  try {
    secrets.write({ keyring: { a: 1 } });
    assert.equal(fs.statSync(filePath).mode & 0o777, 0o600);
    assert.deepEqual(secrets.update({ recoveryCode: "ABCD", keyring: null }), { recoveryCode: "ABCD" });
    assert.equal(fs.statSync(filePath).mode & 0o777, 0o600);
    assert.deepEqual(fs.readdirSync(path.dirname(filePath)), ["secrets.json"], "no temporary file left");
  } finally {
    process.umask(previousMask);
  }
  secrets.clear();
  assert.deepEqual(secrets.read(), {});
});

test("secrets on Windows are encrypted with safeStorage", () => {
  const directory = createTemporaryDirectory();
  const filePath = path.join(directory, "secrets.json");
  const safeStorage = {
    encryptString: (text) => Buffer.from(text).reverse(),
    decryptString: (buffer) => Buffer.from(buffer).reverse().toString(),
  };
  const secrets = createSecretsStore({ filePath, platform: "win32", safeStorage });
  secrets.write({ googleRefreshToken: "refresh-secret" });
  const raw = fs.readFileSync(filePath, "utf8");
  assert.doesNotMatch(raw, /refresh-secret/);
  assert.ok(JSON.parse(raw).safeStorage);
  assert.deepEqual(secrets.read(), { googleRefreshToken: "refresh-secret" });
  assert.throws(() => createSecretsStore({ filePath, platform: "win32" }), TypeError);
});

function quietly(action) {
  const originalConsoleError = console.error;
  const logged = [];
  console.error = (...parts) => logged.push(parts.join(" "));
  try {
    return { result: action(), logged };
  } finally {
    console.error = originalConsoleError;
  }
}

test("an unreadable secrets file is moved aside and the secrets start empty", () => {
  const directory = createTemporaryDirectory();
  const filePath = path.join(directory, "secrets.json");
  fs.writeFileSync(filePath, "{ not json");
  const { result, logged } = quietly(() => createSecretsStore({ filePath, ...PLAIN_SECRETS }).read());
  assert.deepEqual(result, {});
  assert.equal(logged.length, 1);
  const files = fs.readdirSync(directory);
  assert.equal(files.length, 1);
  assert.match(files[0], /^secrets\.unreadable-.+\.json$/);
  assert.equal(fs.readFileSync(path.join(directory, files[0]), "utf8"), "{ not json");
  assert.deepEqual(createSecretsStore({ filePath, ...PLAIN_SECRETS }).read(), {}, "the next start finds no file");
});

test("secrets safeStorage cannot decrypt (userData moved to another PC) are moved aside", () => {
  const directory = createTemporaryDirectory();
  const filePath = path.join(directory, "secrets.json");
  const safeStorage = {
    encryptString: (text) => Buffer.from(text),
    decryptString: () => {
      throw new Error("Error while decrypting the ciphertext provided to safeStorage.decryptString.");
    },
  };
  const secrets = createSecretsStore({ filePath, platform: "win32", safeStorage });
  secrets.write({ googleRefreshToken: "refresh-secret" });
  const { result } = quietly(() => secrets.read());
  assert.deepEqual(result, {});
  assert.equal(fs.existsSync(filePath), false);
  assert.equal(fs.readdirSync(directory).filter((name) => name.startsWith("secrets.unreadable-")).length, 1);
  secrets.update({ syncVaultId: "v" });
  assert.equal(fs.existsSync(filePath), true, "new secrets can be written after");
});
