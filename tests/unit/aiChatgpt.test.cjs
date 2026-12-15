// Sign in with ChatGPT (electron/ai/chatgpt.cjs) end to end against a local stand-in for OpenAI's
// sign-in and API: the authorize step redirects the "browser" (the test's fetch) back to the
// module's loopback server, the token endpoint checks PKCE, ID tokens are signed with a test RSA
// key published as JWKS. Also the usage windows read from ChatGPT's answer headers.

const crypto = require("crypto");
const http = require("http");
const test = require("node:test");
const assert = require("node:assert/strict");
const { createChatGpt, headerWindows, DEFAULT_ENDPOINTS } = require("../../electron/ai/chatgpt.cjs");

const PLAN_SCOPE = "chatgpt.tokens.use.direct";
const FULL_SCOPE = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;

const signingKey = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
const attackerKey = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;

function sign(claims, key = signingKey) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const input = `${encode({ alg: "RS256", kid: "test" })}.${encode(claims)}`;
  return `${input}.${crypto.sign("sha256", Buffer.from(input), key).toString("base64url")}`;
}

// The secrets store's API (createSecretsStore), in memory; reads return copies as a file would.
function memorySecrets() {
  let data = {};
  return {
    read: () => structuredClone(data),
    update(patch) {
      const next = structuredClone(data);
      for (const [key, value] of Object.entries(patch)) {
        if (value === null || value === undefined) {
          delete next[key];
        } else {
          next[key] = structuredClone(value);
        }
      }
      data = next;
      return structuredClone(next);
    },
  };
}

// OpenAI's authorize, token, revoke and JWKS endpoints and the account's model list.
async function startFakeOpenAi() {
  const world = {
    subject: "user-1",
    email: "ann@example.com",
    plan: "plus",
    scope: FULL_SCOPE,
    expiresIn: 3600,
    // Claims laid over the next ID tokens, and the key that signs them.
    claims: {},
    key: signingKey,
    // An `error` the authorize step sends the browser back with (declined).
    deny: null,
    // An error code (and HTTP status) the next refresh is refused with.
    refreshError: null,
    codes: new Map(),
    registrations: 0,
    clients: new Set(),
    refresh: new Set(),
    refreshes: 0,
    revoked: [],
  };
  let base = "";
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
    if (url.pathname === "/authorize") {
      const query = url.searchParams;
      let clientId = query.get("client_id");
      const back = new URL(query.get("redirect_uri"));
      back.searchParams.set("state", query.get("state"));
      if (world.deny) {
        back.searchParams.set("error", world.deny);
      } else {
        if (clientId === "dynamic_agent_client") {
          world.registrations += 1;
          clientId = `oaiapp_${world.registrations}`;
          world.clients.add(clientId);
          back.searchParams.set("client_id", clientId);
        } else if (!world.clients.has(clientId)) {
          send(400, { error: "invalid_client" });
          return;
        }
        const code = `code-${crypto.randomUUID()}`;
        world.codes.set(code, {
          clientId,
          nonce: query.get("nonce"),
          challenge: query.get("code_challenge"),
          redirectUri: query.get("redirect_uri"),
        });
        back.searchParams.set("code", code);
        back.searchParams.set("scope", world.scope);
      }
      response.writeHead(302, { location: back.toString() });
      response.end();
      return;
    }
    if (url.pathname === "/oauth/token") {
      const form = new URLSearchParams(body);
      let nonce;
      if (form.get("grant_type") === "authorization_code") {
        const entry = world.codes.get(form.get("code"));
        world.codes.delete(form.get("code"));
        const verified =
          entry &&
          entry.clientId === form.get("client_id") &&
          entry.redirectUri === form.get("redirect_uri") &&
          entry.challenge === crypto.createHash("sha256").update(form.get("code_verifier") || "").digest("base64url");
        if (!verified) {
          send(400, { error: "invalid_grant", error_description: "PKCE or code mismatch" });
          return;
        }
        nonce = entry.nonce;
      } else {
        if (world.refreshError) {
          send(world.refreshError.status, { error: world.refreshError.code });
          return;
        }
        if (!world.refresh.delete(form.get("refresh_token"))) {
          send(400, { error: "refresh_token_reused" });
          return;
        }
        world.refreshes += 1;
      }
      const refreshToken = `refresh-${crypto.randomUUID()}`;
      world.refresh.add(refreshToken);
      const now = Math.floor(Date.now() / 1000);
      const idToken = sign(
        {
          iss: base,
          aud: form.get("client_id"),
          sub: world.subject,
          email: world.email,
          nonce,
          exp: now + 3600,
          iat: now,
          "https://api.openai.com/auth": { chatgpt_plan_type: world.plan },
          ...world.claims,
        },
        world.key,
      );
      send(200, {
        access_token: `access-${crypto.randomUUID()}`,
        refresh_token: refreshToken,
        id_token: idToken,
        token_type: "Bearer",
        expires_in: world.expiresIn,
        scope: world.scope,
      });
      return;
    }
    if (url.pathname === "/oauth/revoke") {
      const form = new URLSearchParams(body);
      world.refresh.delete(form.get("token"));
      world.revoked.push(form.get("token"));
      send(200, {});
      return;
    }
    if (url.pathname === "/jwks") {
      const jwk = crypto.createPublicKey(signingKey).export({ format: "jwk" });
      send(200, { keys: [{ ...jwk, alg: "RS256", use: "sig", kid: "test" }] });
      return;
    }
    if (url.pathname === "/v1/models") {
      if (!(request.headers.authorization || "").startsWith("Bearer access-")) {
        send(401, { detail: "Unauthorized" });
        return;
      }
      send(200, {
        models: [
          { slug: "gpt-sol", display_name: "GPT Sol", visibility: "list" },
          { slug: "internal", display_name: "Hidden", visibility: "hide" },
        ],
      });
      return;
    }
    send(404, {});
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  return {
    world,
    endpoints: {
      issuer: base,
      authorize: `${base}/authorize`,
      token: `${base}/oauth/token`,
      revoke: `${base}/oauth/revoke`,
      jwks: `${base}/jwks`,
      api: `${base}/v1`,
    },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  };
}

// A ChatGpt on the stand-in, with the URLs it opened and the statuses it reported.
function makeChatGpt(fake, options = {}) {
  const secrets = memorySecrets();
  const opened = [];
  const changes = [];
  const chatgpt = createChatGpt({
    secrets,
    fetch: globalThis.fetch,
    openExternal: (url) => {
      opened.push(url);
    },
    endpoints: fake.endpoints,
    ...options,
  });
  chatgpt.onChange((status) => changes.push(status));
  return { chatgpt, secrets, opened, changes };
}

// Starts a login and follows the authorize URL as the browser would, through the redirect back
// to the loopback server. Returns the authorize query and the page the browser ended on.
async function signIn({ chatgpt, opened }, options) {
  await chatgpt.startLogin(options);
  const authorize = new URL(opened.at(-1));
  const response = await fetch(authorize);
  return {
    query: Object.fromEntries(authorize.searchParams),
    page: { status: response.status, text: await response.text() },
  };
}

async function assertClosed(url) {
  // server.close() releases the port on the next turn of the event loop.
  await new Promise((resolve) => setTimeout(resolve, 20));
  await assert.rejects(fetch(url));
}

function nextChange(chatgpt, predicate) {
  return new Promise((resolve) => {
    const stop = chatgpt.onChange((status) => {
      if (predicate(status)) {
        stop();
        resolve(status);
      }
    });
  });
}

test("default endpoints are OpenAI's", () => {
  assert.equal(DEFAULT_ENDPOINTS.issuer, "https://auth.openai.com");
  assert.equal(DEFAULT_ENDPOINTS.api, "https://api.openai.com/v1");
});

test("login: registers first, stores the session, and reuses the issued client after", async () => {
  const fake = await startFakeOpenAi();
  const app = makeChatGpt(fake);
  try {
    assert.deepEqual(app.chatgpt.status(), { signedIn: false, account: null, loginPending: false, lastError: null });
    await app.chatgpt.startLogin();
    assert.equal(app.chatgpt.status().loginPending, true);
    const first = Object.fromEntries(new URL(app.opened[0]).searchParams);
    assert.equal(first.client_id, "dynamic_agent_client");
    assert.equal(first.agent_name_hint, "NotePane");
    assert.match(first.redirect_uri, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
    assert.equal(first.scope, FULL_SCOPE);
    assert.equal(first.resource, "https://api.openai.com/v1");
    assert.equal(first.response_type, "code");
    assert.equal(first.code_challenge_method, "S256");
    assert.match(first.ext_agent_host_id, /^urn:uuid:[0-9a-f-]{36}$/);
    assert.equal(first.login_hint, undefined);

    const response = await fetch(app.opened[0]);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Signed in to ChatGPT/);
    assert.deepEqual(app.chatgpt.status(), {
      signedIn: true,
      account: { email: "ann@example.com", plan: "plus", workspace: null },
      loginPending: false,
      lastError: null,
    });
    assert.equal(app.changes.at(-1).signedIn, true);
    await assertClosed(first.redirect_uri);

    const stored = app.secrets.read().chatgpt;
    assert.deepEqual(stored.accounts, [{ subject: "user-1", email: "ann@example.com", clientId: "oaiapp_1" }]);
    assert.equal(stored.session.clientId, "oaiapp_1");
    assert.deepEqual(stored.session.scopes, FULL_SCOPE.split(" "));
    assert.equal(await app.chatgpt.accessToken(), stored.session.accessToken);
    assert.equal(app.chatgpt.apiBase(), fake.endpoints.api);
    assert.deepEqual(await app.chatgpt.models(), [{ id: "gpt-sol", name: "GPT Sol" }]);

    // Again: the issued client and the same host, with hints for the account.
    const again = await signIn(app);
    assert.equal(again.query.client_id, "oaiapp_1");
    assert.equal(again.query.ext_agent_host_id, first.ext_agent_host_id);
    assert.equal(again.query.login_hint, "ann@example.com");
    assert.equal(again.query.id_token_hint, stored.session.idToken);
    assert.equal(again.query.agent_name_hint, undefined);
    assert.match(again.page.text, /Signed in to ChatGPT/);
    assert.equal(fake.world.registrations, 1);
    assert.equal(app.secrets.read().chatgpt.accounts.length, 1);
    assert.notEqual(app.secrets.read().chatgpt.session.accessToken, stored.session.accessToken);

    // Another account registers anew.
    await app.chatgpt.startLogin({ anotherAccount: true });
    assert.equal(new URL(app.opened.at(-1)).searchParams.get("client_id"), "dynamic_agent_client");
  } finally {
    app.chatgpt.cancelLogin();
    await fake.close();
  }
});

test("login: a bad nonce, audience, signature, missing plan scope or a decline stores no session", async () => {
  const fake = await startFakeOpenAi();
  const cases = [
    { name: "nonce", set: () => (fake.world.claims = { nonce: "other" }), error: /nonce/ },
    { name: "audience", set: () => (fake.world.claims = { aud: "oaiapp_other" }), error: /not issued to NotePane/ },
    { name: "issuer", set: () => (fake.world.claims = { iss: "https://evil.example" }), error: /wrong issuer/ },
    { name: "expired", set: () => (fake.world.claims = { exp: 1_000_000 }), error: /expired/ },
    { name: "signature", set: () => (fake.world.key = attackerKey), error: /signature/ },
    { name: "plan scope", set: () => (fake.world.scope = "openid profile email offline_access"), error: /ChatGPT plan/ },
    { name: "declined", set: () => (fake.world.deny = "access_denied"), error: /access_denied/ },
  ];
  const apps = [];
  try {
    for (const { name, set, error } of cases) {
      Object.assign(fake.world, { claims: {}, key: signingKey, scope: FULL_SCOPE, deny: null });
      set();
      const app = makeChatGpt(fake);
      apps.push(app);
      const { query, page } = await signIn(app);
      assert.equal(page.status, 200, name);
      assert.match(page.text, /Could not sign in to ChatGPT/, name);
      const status = app.chatgpt.status();
      assert.equal(status.signedIn, false, name);
      assert.equal(status.loginPending, false, name);
      assert.match(status.lastError, error, name);
      assert.equal(app.secrets.read().chatgpt.session, undefined, name);
      await assertClosed(query.redirect_uri);
    }
    // Refused for the plan, the registration stays: the retry asks the issued client.
    const refused = apps[cases.findIndex((entry) => entry.name === "plan scope")];
    Object.assign(fake.world, { claims: {}, key: signingKey, scope: FULL_SCOPE, deny: null });
    const retry = await signIn(refused);
    assert.match(retry.query.client_id, /^oaiapp_\d+$/);
    assert.notEqual(retry.query.client_id, "dynamic_agent_client");
    assert.equal(refused.chatgpt.status().signedIn, true);
  } finally {
    for (const app of apps) {
      app.chatgpt.cancelLogin();
    }
    await fake.close();
  }
});

test("login: a callback with another state is refused and the login keeps waiting", async () => {
  const fake = await startFakeOpenAi();
  const app = makeChatGpt(fake);
  try {
    await app.chatgpt.startLogin();
    const redirectUri = new URL(app.opened[0]).searchParams.get("redirect_uri");
    const forged = await fetch(`${redirectUri}?state=forged&code=x&client_id=oaiapp_9`);
    assert.equal(forged.status, 400);
    assert.match(await forged.text(), /No sign-in is waiting/);
    assert.equal((await fetch(new URL("/other", redirectUri))).status, 404);
    assert.equal(app.chatgpt.status().loginPending, true);
    assert.equal(app.chatgpt.status().signedIn, false);
    assert.equal(app.secrets.read().chatgpt.session, undefined);
    // The real reply still finishes it.
    assert.match(await (await fetch(app.opened[0])).text(), /Signed in to ChatGPT/);
    assert.equal(app.chatgpt.status().signedIn, true);
  } finally {
    app.chatgpt.cancelLogin();
    await fake.close();
  }
});

test("login: cancel and the timeout close the loopback server", async () => {
  const fake = await startFakeOpenAi();
  const app = makeChatGpt(fake, { loginTimeoutMs: 50 });
  try {
    await app.chatgpt.startLogin();
    const cancelled = new URL(app.opened[0]).searchParams.get("redirect_uri");
    app.chatgpt.cancelLogin();
    assert.deepEqual(app.changes.at(-1), { signedIn: false, account: null, loginPending: false, lastError: null });
    await assertClosed(cancelled);

    const ended = nextChange(app.chatgpt, (status) => !status.loginPending);
    await app.chatgpt.startLogin();
    const timedOut = new URL(app.opened[1]).searchParams.get("redirect_uri");
    assert.match((await ended).lastError, /timed out/);
    await assertClosed(timedOut);
    assert.equal(app.chatgpt.status().signedIn, false);
  } finally {
    app.chatgpt.cancelLogin();
    await fake.close();
  }
});

test("tokens: renew once near expiry, rotate the refresh token, and a dead refresh signs out", async () => {
  const fake = await startFakeOpenAi();
  let clock = Date.now();
  const app = makeChatGpt(fake, { now: () => clock });
  try {
    // Tokens already inside the renewal margin.
    fake.world.expiresIn = 10;
    await signIn(app);
    fake.world.expiresIn = 3600;
    const before = app.secrets.read().chatgpt.session;

    const [a, b] = await Promise.all([app.chatgpt.accessToken(), app.chatgpt.accessToken()]);
    assert.equal(a, b);
    assert.notEqual(a, before.accessToken);
    assert.equal(fake.world.refreshes, 1);
    const after = app.secrets.read().chatgpt.session;
    assert.equal(after.accessToken, a);
    assert.notEqual(after.refreshToken, before.refreshToken);
    assert.equal(fake.world.refresh.has(before.refreshToken), false);
    assert.equal(await app.chatgpt.accessToken(), a);
    assert.equal(fake.world.refreshes, 1);

    // A refusal that is not the end keeps the session.
    clock += 2 * 3600 * 1000;
    fake.world.refreshError = { status: 500, code: "server_error" };
    await assert.rejects(app.chatgpt.accessToken(), { code: "ai_provider_error" });
    assert.equal(app.chatgpt.status().signedIn, true);
    fake.world.refreshError = null;

    // Revoked elsewhere (disconnected in ChatGPT): the next renewal ends it.
    fake.world.refresh.clear();
    const ended = nextChange(app.chatgpt, (status) => !status.signedIn);
    await assert.rejects(app.chatgpt.accessToken(), { name: "AiError", code: "ai_signed_out" });
    assert.match((await ended).lastError, /ended/);
    assert.equal(app.secrets.read().chatgpt.session, undefined);
    assert.equal(app.secrets.read().chatgpt.accounts.length, 1);
    await assert.rejects(app.chatgpt.accessToken(), { code: "ai_signed_out" });
    await assert.rejects(app.chatgpt.models(), { code: "ai_signed_out" });
  } finally {
    app.chatgpt.cancelLogin();
    await fake.close();
  }
});

test("logout: revokes the refresh token, clears the session, keeps the registration", async () => {
  const fake = await startFakeOpenAi();
  const app = makeChatGpt(fake);
  try {
    await signIn(app);
    const refreshToken = app.secrets.read().chatgpt.session.refreshToken;
    await app.chatgpt.logout();
    assert.deepEqual(fake.world.revoked, [refreshToken]);
    assert.deepEqual(app.chatgpt.status(), { signedIn: false, account: null, loginPending: false, lastError: null });
    assert.equal(app.changes.at(-1).signedIn, false);
    await assert.rejects(app.chatgpt.accessToken(), { code: "ai_signed_out" });

    const next = await signIn(app);
    assert.equal(next.query.client_id, "oaiapp_1");
    assert.equal(next.query.id_token_hint, undefined);
    assert.equal(app.chatgpt.status().signedIn, true);
  } finally {
    app.chatgpt.cancelLogin();
    await fake.close();
  }
});

test("headerWindows: primary and secondary windows from x-codex-* headers", () => {
  assert.deepEqual(
    headerWindows(
      new Headers({
        "x-codex-primary-used-percent": " 42.5 ",
        "x-codex-primary-window-minutes": "300",
        "x-codex-primary-reset-at": "1765800000",
        "x-codex-secondary-used-percent": "7",
        "x-codex-secondary-window-minutes": "10080",
      }),
    ),
    [
      { kind: "five_hour", minutes: 300, usedPercent: 42.5, resetsAt: 1765800000 },
      { kind: "seven_day", minutes: 10080, usedPercent: 7, resetsAt: null },
    ],
  );
  assert.deepEqual(
    headerWindows(
      new Headers({
        "x-codex-primary-used-percent": "10",
        "x-codex-primary-window-minutes": "45",
        "x-codex-secondary-used-percent": "abc",
        "x-codex-secondary-window-minutes": "1440",
      }),
    ),
    [{ kind: "primary", minutes: 45, usedPercent: 10, resetsAt: null }],
  );
  assert.deepEqual(
    headerWindows(new Headers({ "x-codex-secondary-used-percent": "3", "x-codex-secondary-window-minutes": "x" })),
    [{ kind: "secondary", minutes: null, usedPercent: 3, resetsAt: null }],
  );
  assert.deepEqual(headerWindows(new Headers()), []);
});
