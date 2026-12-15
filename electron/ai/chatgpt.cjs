// Sign in with ChatGPT, the flow OpenAI offers open-source and local apps
// (https://developers.openai.com/siwc/token-sharing-open-source): NotePane's AI
// then runs on the user's ChatGPT plan instead of an API key. Ported from
// TablePeek's chatgpt.rs.
//
// A login opens the browser at OpenAI, which sends it back to a temporary
// http://127.0.0.1:<port>/auth/callback server here (only the port changes
// between logins). The server lives for one login: it closes on success,
// failure, cancel, or after LOGIN_TTL. The code is exchanged with PKCE (no
// client secret); the ID token's RS256 signature (against OpenAI's JWKS),
// issuer, audience, expiry and nonce are checked, and the plan scope is
// required. The first login registers NotePane for that account
// (`dynamic_agent_client`); the client ID it is issued is kept and reused for
// later logins to the same account, also after signing out.
//
// Everything is kept in the secrets store under one key, `chatgpt`:
//   { hostId, accounts: [{ subject, email, clientId }],
//     session: { subject, email, plan, clientId, idToken, accessToken,
//                refreshToken, expiresAt (Unix seconds), scopes } }
// The refresh token rotates on every renewal (about hourly while in use), so
// renewals in this process run one at a time.

const crypto = require("crypto");
const http = require("http");
const { AiError } = require("./errors.cjs");

const SECRETS_KEY = "chatgpt";
const CALLBACK_PATH = "/auth/callback";
const DYNAMIC_CLIENT = "dynamic_agent_client";
const AGENT_NAME = "NotePane";
const SCOPE = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
// The scope that lets requests use the plan; a sign-in without it cannot.
const PLAN_SCOPE = "chatgpt.tokens.use.direct";
// What the tokens are for, whatever `endpoints.api` a test points at.
const RESOURCE = "https://api.openai.com/v1";
// The claim OpenAI puts the ChatGPT account's details in.
const AUTH_CLAIM = "https://api.openai.com/auth";
// How long a login waits for the browser to come back.
const LOGIN_TTL_MS = 10 * 60 * 1000;
// Renew this long before the access token (an hour) runs out, so a request
// never carries one that expires on the way.
const REFRESH_MARGIN_S = 120;
// The ID token's clock allowance.
const LEEWAY_S = 60;
const TIMEOUT_MS = 30 * 1000;
// Refresh errors after which the refresh token is no use (OpenAI's list).
const DEAD_REFRESH = new Set([
  "invalid_grant",
  "invalid_refresh_token",
  "token_expired",
  "refresh_token_expired",
  "refresh_token_invalidated",
  "refresh_token_reused",
]);
// A ChatGPT plan (or NotePane's share of it) used up, as the API's error code says.
const USAGE_LIMIT_CODE = "subscription_sharing_usage_limit_exceeded";

const DEFAULT_ENDPOINTS = Object.freeze({
  issuer: "https://auth.openai.com",
  authorize: "https://auth.openai.com/api/accounts/authorize",
  token: "https://auth.openai.com/api/accounts/oauth/token",
  revoke: "https://auth.openai.com/api/accounts/oauth/revoke",
  jwks: "https://auth.openai.com/.well-known/jwks.json",
  // The API the access token is for (`/responses`, `/models`).
  api: RESOURCE,
});

const SIGNED_OUT_MESSAGE = "Sign in to ChatGPT in Settings › AI.";
const SESSION_ENDED_MESSAGE = "Your ChatGPT sign-in ended. Sign in again in Settings › AI.";

// ---------------------------------------------------------------------------
// Usage windows from ChatGPT's answer headers.

// A window's kind from its length (Codex and ChatGPT give minutes).
function kindOf(minutes, fallback) {
  switch (minutes) {
    case 300:
      return "five_hour";
    case 10080:
      return "seven_day";
    case 1440:
      return "daily";
    default:
      return fallback;
  }
}

// `x-codex-primary-used-percent`, `-window-minutes`, `-reset-at` (and
// secondary), when ChatGPT sends them. A window without a readable percent is
// left out; an unreadable length or reset time is null.
function headerWindows(headers) {
  const read = (name) => {
    const text = headers.get(name)?.trim();
    return text ? text : null;
  };
  const integer = (text, min) => {
    if (text === null || !/^[+-]?\d+$/.test(text)) {
      return null;
    }
    const value = Number(text);
    return Number.isSafeInteger(value) && value >= min ? value : null;
  };
  const windows = [];
  for (const which of ["primary", "secondary"]) {
    const used = read(`x-codex-${which}-used-percent`);
    const usedPercent = used === null ? NaN : Number(used);
    if (!Number.isFinite(usedPercent)) {
      continue;
    }
    const minutes = integer(read(`x-codex-${which}-window-minutes`), 0);
    windows.push({
      kind: kindOf(minutes, which),
      minutes,
      usedPercent,
      resetsAt: integer(read(`x-codex-${which}-reset-at`), Number.MIN_SAFE_INTEGER),
    });
  }
  return windows;
}

// ---------------------------------------------------------------------------

function random() {
  return crypto.randomBytes(32).toString("base64url");
}

function challengeOf(verifier) {
  return crypto.createHash("sha256").update(verifier).digest("base64url");
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// An OAuth error body's code and message: `{"error": "x", "error_description"}`,
// `{"error": {"code", "message"}}` or `{"detail"}`.
function oauthError(body) {
  const value = parseJson(body);
  const error = value?.error;
  const code = typeof error === "string" ? error : typeof error?.code === "string" ? error.code : null;
  const message = [value?.error_description, error?.message, value?.detail].find(
    (candidate) => typeof candidate === "string",
  );
  return { code, message: message ?? code ?? body.slice(0, 300) };
}

function scopesOf(text) {
  return (text || "").split(/\s+/).filter(Boolean);
}

// The ID token's claims once its RS256 signature (by a key in `jwks`), issuer,
// audience, expiry and nonce check out. Throws AiError otherwise.
function verifyIdToken(token, jwks, { issuer, clientId, nonce, nowSeconds }) {
  const refuse = (message) => new AiError("ai_provider_error", message);
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw refuse("OpenAI's ID token is malformed.");
  }
  const [headerPart, payloadPart, signaturePart] = parts;
  const header = parseJson(Buffer.from(headerPart, "base64url").toString("utf8"));
  if (header?.alg !== "RS256") {
    throw refuse(`OpenAI's ID token is not signed with RS256: ${header?.alg}`);
  }
  const jwk = (Array.isArray(jwks?.keys) ? jwks.keys : []).find(
    (key) => key?.kid === header.kid && key?.kty === "RSA",
  );
  if (!jwk) {
    throw refuse("The key that signed OpenAI's ID token is not in OpenAI's key list.");
  }
  let publicKey;
  try {
    publicKey = crypto.createPublicKey({ key: { kty: "RSA", n: jwk.n, e: jwk.e }, format: "jwk" });
  } catch {
    throw refuse("OpenAI's signing key cannot be read.");
  }
  // The key sizes RS256 allows (what TablePeek's ring check accepts).
  const bits = publicKey.asymmetricKeyDetails?.modulusLength ?? 0;
  const signed = Buffer.from(`${headerPart}.${payloadPart}`);
  if (
    bits < 2048 ||
    bits > 8192 ||
    !crypto.verify("sha256", signed, publicKey, Buffer.from(signaturePart, "base64url"))
  ) {
    throw refuse("The signature of OpenAI's ID token does not match.");
  }

  const claims = parseJson(Buffer.from(payloadPart, "base64url").toString("utf8"));
  if (!claims || typeof claims !== "object") {
    throw refuse("OpenAI's ID token cannot be read.");
  }
  if (claims.iss !== issuer) {
    throw refuse(`OpenAI's ID token has the wrong issuer: ${claims.iss}`);
  }
  const audience = Array.isArray(claims.aud) ? claims.aud.includes(clientId) : claims.aud === clientId;
  if (!audience) {
    throw refuse("OpenAI's ID token was not issued to NotePane.");
  }
  if (typeof claims.exp !== "number" || claims.exp + LEEWAY_S < nowSeconds) {
    throw refuse("OpenAI's ID token has expired.");
  }
  if (claims.nonce !== nonce) {
    throw refuse("OpenAI's ID token does not match this sign-in (nonce).");
  }
  if (typeof claims.sub !== "string" || !claims.sub) {
    throw refuse("OpenAI's ID token names no account.");
  }
  return claims;
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

const CALLBACK_PAGE = (title, text) =>
  `<!doctype html><meta charset="utf-8"><title>NotePane</title>` +
  `<body style="font-family:system-ui,sans-serif;padding:48px;text-align:center">` +
  `<h1 style="font-weight:600">${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p></body>`;

function createChatGpt({
  secrets,
  fetch: fetchImpl,
  openExternal,
  endpoints = DEFAULT_ENDPOINTS,
  now = () => Date.now(),
  loginTimeoutMs = LOGIN_TTL_MS,
}) {
  // The login waiting for the browser (or finishing), or null.
  let current = null;
  let lastError = null;
  // One renewal at a time: the refresh token rotates.
  let refreshing = null;
  const listeners = new Set();

  const nowSeconds = () => Math.floor(now() / 1000);

  function load() {
    const stored = secrets.read()[SECRETS_KEY];
    return {
      hostId: stored?.hostId ?? null,
      accounts: Array.isArray(stored?.accounts) ? stored.accounts : [],
      session: stored?.session ?? null,
    };
  }

  function save({ hostId, accounts, session }) {
    secrets.update({ [SECRETS_KEY]: { hostId, accounts, ...(session ? { session } : {}) } });
  }

  function status() {
    const { session } = load();
    return {
      signedIn: Boolean(session),
      account: session ? { email: session.email ?? null, plan: session.plan ?? null, workspace: null } : null,
      loginPending: current !== null,
      lastError,
    };
  }

  function emit() {
    const snapshot = status();
    for (const listener of listeners) {
      listener(snapshot);
    }
  }

  function onChange(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  // One request to OpenAI; its body read as text. A failure to reach OpenAI
  // (or a timeout) is ai_network with `what` saying what was being done.
  async function request(url, init, what) {
    try {
      const response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
      return { status: response.status, ok: response.ok, text: await response.text() };
    } catch (cause) {
      throw new AiError("ai_network", `${what}: ${cause?.message || cause}`);
    }
  }

  function postForm(url, form, what) {
    return request(
      url,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(form).toString(),
      },
      what,
    );
  }

  // ---- Login ---------------------------------------------------------------

  function stopServer(login) {
    clearTimeout(login.timer);
    login.server.close();
    login.server.closeAllConnections?.();
  }

  // Ends `login` as the current one; false when it already was not (cancelled
  // or replaced by a newer login).
  function settle(login, error) {
    if (current !== login) {
      return false;
    }
    current = null;
    lastError = error ? error.message : null;
    emit();
    return true;
  }

  function cancelLogin() {
    const login = current;
    if (!login) {
      return;
    }
    current = null;
    lastError = null;
    stopServer(login);
    emit();
  }

  // The account a login asks for: none to register for another account;
  // otherwise the one signed in to, or the one registered last.
  function chooseAccount(creds, anotherAccount) {
    if (anotherAccount) {
      return null;
    }
    const { accounts, session } = creds;
    const account = session
      ? accounts.find((candidate) => candidate.subject === session.subject)
      : accounts[accounts.length - 1];
    return account ?? null;
  }

  async function startLogin({ anotherAccount = false } = {}) {
    if (current) {
      // A newer login replaces one left open in the browser; its late callback finds no login.
      const previous = current;
      current = null;
      stopServer(previous);
    }
    const creds = load();
    if (!creds.hostId) {
      // This installation, as OpenAI counts hosts: chosen before the first login and kept.
      creds.hostId = `urn:uuid:${crypto.randomUUID()}`;
      save(creds);
    }
    const account = chooseAccount(creds, anotherAccount);
    const idTokenHint = account && creds.session?.subject === account.subject ? creds.session.idToken : null;

    const server = http.createServer();
    const login = {
      state: random(),
      nonce: random(),
      verifier: random(),
      redirectUri: "",
      clientId: account?.clientId ?? null,
      subject: account?.subject ?? null,
      server,
      timer: null,
      // Set once OpenAI's reply for this login arrived: later requests are strays.
      answered: false,
    };
    server.on("request", (req, res) => {
      try {
        handleCallback(login, req, res);
      } catch {
        // A malformed request target: refuse it without touching the login.
        if (!res.headersSent) {
          res.writeHead(400);
        }
        res.end();
      }
    });
    try {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
    } catch (cause) {
      server.close();
      throw new AiError("ai_network", `Could not open a local port for ChatGPT sign-in: ${cause?.message || cause}`);
    }
    login.redirectUri = `http://127.0.0.1:${server.address().port}${CALLBACK_PATH}`;

    const params = new URLSearchParams({
      client_id: login.clientId ?? DYNAMIC_CLIENT,
      ext_agent_host_id: creds.hostId,
      response_type: "code",
      redirect_uri: login.redirectUri,
      scope: SCOPE,
      resource: RESOURCE,
      state: login.state,
      nonce: login.nonce,
      code_challenge_method: "S256",
      code_challenge: challengeOf(login.verifier),
    });
    if (!account) {
      params.set("agent_name_hint", AGENT_NAME);
    } else {
      if (account.email) {
        params.set("login_hint", account.email);
      }
      if (idTokenHint) {
        params.set("id_token_hint", idTokenHint);
      }
    }
    const url = new URL(endpoints.authorize);
    url.search = params.toString();

    current = login;
    lastError = null;
    login.timer = setTimeout(() => {
      stopServer(login);
      settle(login, new AiError("ai_cancelled", "ChatGPT sign-in timed out. Start it again."));
    }, loginTimeoutMs);
    emit();
    try {
      await openExternal(url.toString());
    } catch (error) {
      stopServer(login);
      settle(login, error);
      throw error;
    }
  }

  function handleCallback(login, req, res) {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname !== CALLBACK_PATH) {
      res.writeHead(404).end();
      return;
    }
    const reply = (statusCode, title, text) => {
      res.writeHead(statusCode, { "content-type": "text/html; charset=utf-8", connection: "close" });
      res.end(CALLBACK_PAGE(title, text));
    };
    const params = url.searchParams;
    // A stray or forged request: the login keeps waiting until its timeout.
    if (login.answered || current !== login || params.get("state") !== login.state) {
      reply(400, "No sign-in is waiting", "Start it again in NotePane › Settings › AI.");
      return;
    }
    login.answered = true;
    // The page has to reach the browser before the server goes.
    res.on("close", () => stopServer(login));
    complete(login, params).then(
      () => {
        settle(login, null);
        reply(200, "Signed in to ChatGPT", "You can close this tab and return to NotePane.");
      },
      (error) => {
        settle(login, error);
        reply(200, "Could not sign in to ChatGPT", error.message);
      },
    );
  }

  async function complete(login, params) {
    const refuse = (message) => new AiError("ai_provider_error", message);
    const error = params.get("error");
    if (error) {
      const description = params.get("error_description");
      throw refuse(`ChatGPT sign-in stopped: ${description ? `${error} (${description})` : error}`);
    }
    const code = params.get("code");
    if (!code) {
      throw refuse("OpenAI sent no sign-in code.");
    }
    const sent = params.get("client_id");
    let clientId;
    if (login.clientId) {
      if (sent && sent !== login.clientId) {
        throw refuse("OpenAI sent a different client ID.");
      }
      clientId = login.clientId;
    } else if (sent && sent !== DYNAMIC_CLIENT) {
      clientId = sent;
    } else {
      throw refuse("NotePane's registration with ChatGPT did not finish (no client ID).");
    }

    const exchange = await postForm(
      endpoints.token,
      {
        grant_type: "authorization_code",
        code,
        redirect_uri: login.redirectUri,
        client_id: clientId,
        code_verifier: login.verifier,
        resource: RESOURCE,
      },
      "Could not reach ChatGPT sign-in",
    );
    if (!exchange.ok) {
      throw refuse(`ChatGPT sign-in failed (${exchange.status}): ${oauthError(exchange.text).message}`);
    }
    const tokens = parseJson(exchange.text);
    if (!tokens?.access_token) {
      throw refuse("OpenAI's token answer cannot be read.");
    }
    if (!tokens.id_token) {
      throw refuse("OpenAI sent no ID token.");
    }
    const keys = await request(endpoints.jwks, {}, "Could not read OpenAI's signing keys");
    const jwks = keys.ok ? parseJson(keys.text) : null;
    if (!jwks) {
      throw refuse(`Could not read OpenAI's signing keys (${keys.status}).`);
    }
    const claims = verifyIdToken(tokens.id_token, jwks, {
      issuer: endpoints.issuer,
      clientId,
      nonce: login.nonce,
      nowSeconds: nowSeconds(),
    });
    if (login.subject && login.subject !== claims.sub) {
      throw refuse("You signed in to a different ChatGPT account than the one chosen.");
    }
    const email = typeof claims.email === "string" ? claims.email : null;
    const scopes = scopesOf(tokens.scope ?? params.get("scope"));

    const creds = load();
    // The registration is kept whether or not the plan was allowed, so a
    // second try asks the same client again.
    const known = creds.accounts.find((account) => account.clientId === clientId);
    if (known) {
      known.email = email;
    } else {
      creds.accounts.push({ subject: claims.sub, email, clientId });
    }
    if (!scopes.includes(PLAN_SCOPE)) {
      save(creds);
      throw refuse("NotePane was not allowed to use your ChatGPT plan. Sign in again and allow it.");
    }
    if (!tokens.refresh_token) {
      save(creds);
      throw refuse("OpenAI sent no refresh token.");
    }
    if (current !== login) {
      save(creds);
      throw new AiError("ai_cancelled", "ChatGPT sign-in was cancelled.");
    }
    const plan = claims[AUTH_CLAIM]?.chatgpt_plan_type;
    creds.session = {
      subject: claims.sub,
      email,
      plan: typeof plan === "string" ? plan : null,
      clientId,
      idToken: tokens.id_token,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresAt: nowSeconds() + Number(tokens.expires_in || 0),
      scopes,
    };
    save(creds);
  }

  // ---- Tokens --------------------------------------------------------------

  async function accessToken() {
    const { session } = load();
    if (!session) {
      throw new AiError("ai_signed_out", SIGNED_OUT_MESSAGE);
    }
    if (session.expiresAt > nowSeconds() + REFRESH_MARGIN_S) {
      return session.accessToken;
    }
    if (!refreshing) {
      refreshing = refresh(session).finally(() => {
        refreshing = null;
      });
    }
    return refreshing;
  }

  async function refresh(session) {
    const what = "Could not renew ChatGPT sign-in";
    const answer = await postForm(
      endpoints.token,
      {
        grant_type: "refresh_token",
        client_id: session.clientId,
        refresh_token: session.refreshToken,
        resource: RESOURCE,
      },
      what,
    );
    if (!answer.ok) {
      const { code, message } = oauthError(answer.text);
      if (DEAD_REFRESH.has(code)) {
        // Revoked, expired, or disconnected in ChatGPT: only a new login helps.
        const creds = load();
        if (creds.session?.refreshToken === session.refreshToken) {
          creds.session = null;
          save(creds);
        }
        lastError = SESSION_ENDED_MESSAGE;
        emit();
        throw new AiError("ai_signed_out", SESSION_ENDED_MESSAGE);
      }
      throw new AiError("ai_provider_error", `${what}: ${answer.status} ${message}`);
    }
    const tokens = parseJson(answer.text);
    if (!tokens?.access_token) {
      throw new AiError("ai_provider_error", `${what}: the answer cannot be read.`);
    }
    const creds = load();
    if (!creds.session) {
      throw new AiError("ai_signed_out", SIGNED_OUT_MESSAGE);
    }
    if (creds.session.refreshToken !== session.refreshToken) {
      // A login finished meanwhile: its tokens are the current ones.
      return creds.session.accessToken;
    }
    creds.session = {
      ...creds.session,
      accessToken: tokens.access_token,
      expiresAt: nowSeconds() + Number(tokens.expires_in || 0),
      ...(tokens.refresh_token ? { refreshToken: tokens.refresh_token } : {}),
      ...(tokens.id_token ? { idToken: tokens.id_token } : {}),
      ...(tokens.scope ? { scopes: scopesOf(tokens.scope) } : {}),
    };
    save(creds);
    return tokens.access_token;
  }

  // Ends the session: OpenAI is asked to revoke the refresh token, and the
  // tokens are cleared here either way. The account's registration and the
  // host ID stay for the next login.
  async function logout() {
    // A renewal in flight would write back the tokens being cleared.
    await refreshing?.catch(() => {});
    const creds = load();
    const session = creds.session;
    if (!session) {
      return;
    }
    creds.session = null;
    save(creds);
    lastError = null;
    emit();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const answer = await postForm(
          endpoints.revoke,
          { token: session.refreshToken, token_type_hint: "refresh_token", client_id: session.clientId },
          "Could not reach ChatGPT",
        );
        // A refusal will not change on a retry; a 5xx might.
        if (answer.status < 500) {
          return;
        }
      } catch {
        // Unreachable: retried below.
      }
      if (attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
      }
    }
  }

  // The models the signed-in account may use, in OpenAI's order.
  async function models() {
    const token = await accessToken();
    const what = "Could not read the ChatGPT models";
    const answer = await request(
      `${endpoints.api}/models`,
      { headers: { authorization: `Bearer ${token}` } },
      what,
    );
    if (!answer.ok) {
      throw new AiError("ai_provider_error", `${what}: ${answer.status} ${oauthError(answer.text).message}`);
    }
    const list = parseJson(answer.text)?.models;
    return (Array.isArray(list) ? list : [])
      .filter((model) => model?.visibility === "list" && typeof model.slug === "string")
      .map((model) => ({
        id: model.slug,
        name: typeof model.display_name === "string" ? model.display_name : model.slug,
      }));
  }

  return {
    status,
    startLogin,
    cancelLogin,
    logout,
    models,
    accessToken,
    apiBase: () => endpoints.api,
    onChange,
  };
}

module.exports = {
  createChatGpt,
  headerWindows,
  kindOf,
  DEFAULT_ENDPOINTS,
  USAGE_LIMIT_CODE,
};
