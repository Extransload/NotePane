import { useCallback, useEffect, useRef, useState } from "react";
import { electronApi } from "../constants.js";

// Connections whose plan usage Settings › AI shows once they are connected.
const USAGE_PROVIDERS = ["chatgpt", "codex"];

/**
 * Settings › AI as the main process reports it (`window.blocknoteSticky.ai`, docs/ai.md): the
 * status kept current by the `ai:status` broadcast, each connection's model list, and the plan
 * usage of ChatGPT and the Codex CLI. A connection's models are read again whenever it becomes
 * ready (a key saved, a sign-in finished) or a local server's address changes; a local server
 * counts as running once its list answers. The browser preview has no AI bridge, so `available`
 * is false there and the page does not show.
 */
export function useAiSettings() {
  const api = electronApi?.ai ?? null;
  const [status, setStatus] = useState(null);
  const [models, setModels] = useState({});
  const [usage, setUsage] = useState({});
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState({});
  const listedFor = useRef({});

  useEffect(() => {
    if (!api) {
      return undefined;
    }
    let active = true;
    void api.getStatus().then((result) => {
      if (active && result?.ok) {
        setStatus(result.value);
      }
    });
    const unsubscribe = api.onStatus((next) => setStatus(next));
    return () => {
      active = false;
      unsubscribe();
    };
  }, [api]);

  const loadModels = useCallback(async (provider) => {
    setModels((current) => ({ ...current, [provider]: { ...current[provider], state: "loading" } }));
    const result = await api.models(provider);
    setModels((current) => ({
      ...current,
      [provider]: result.ok
        ? { state: "ok", models: result.value }
        : { state: "error", models: [], error: result.error },
    }));
  }, [api]);

  const loadUsage = useCallback(async (provider, fresh = false) => {
    const result = await api.usage(provider, { fresh });
    setUsage((current) => ({ ...current, [provider]: result.ok ? result.value : { error: result.error } }));
  }, [api]);

  // What each connection's list depends on: ready or not, and a local server's address. A change
  // reads that list again.
  useEffect(() => {
    if (!status) {
      return;
    }
    for (const connection of status.connections) {
      const provider = status.providers[connection.id];
      const key = provider.ready === null ? `url:${provider.url}` : `ready:${provider.ready}`;
      if (listedFor.current[connection.id] === key) {
        continue;
      }
      listedFor.current[connection.id] = key;
      if (provider.ready === false) {
        setModels((current) => ({ ...current, [connection.id]: undefined }));
        if (USAGE_PROVIDERS.includes(connection.id)) {
          setUsage((current) => ({ ...current, [connection.id]: undefined }));
        }
        continue;
      }
      void loadModels(connection.id);
      if (provider.ready === true && USAGE_PROVIDERS.includes(connection.id)) {
        void loadUsage(connection.id);
      }
    }
  }, [loadModels, loadUsage, status]);

  // Runs an action for one connection (or "page"), keeping its busy flag and its last error.
  const run = useCallback(async (scope, action) => {
    setBusy((current) => ({ ...current, [scope]: true }));
    setErrors((current) => ({ ...current, [scope]: null }));
    try {
      const result = await action();
      if (result && result.ok === false) {
        setErrors((current) => ({ ...current, [scope]: result.error }));
        return false;
      }
      if (result?.value && typeof result.value === "object" && "providers" in result.value) {
        setStatus(result.value);
      }
      return true;
    } finally {
      setBusy((current) => ({ ...current, [scope]: false }));
    }
  }, []);

  const actions = {
    configure: (patch) => run("page", () => api.configure(patch)),
    saveKey: (provider, key) => run(provider, () => api.setKey(provider, key)),
    deleteKey: (provider) => run(provider, () => api.setKey(provider, null)),
    chatgptLogin: (anotherAccount = false) => run("chatgpt", () => api.chatgptLogin({ anotherAccount })),
    chatgptCancel: () => run("chatgpt", () => api.chatgptCancel()),
    chatgptLogout: () => run("chatgpt", () => api.chatgptLogout()),
    // A CLI installed or signed in from a terminal since: look again now.
    checkAgain: (provider) => run(provider, async () => {
      const result = await api.getStatus({ fresh: true });
      if (result.ok) {
        setStatus(result.value);
        listedFor.current[provider] = null;
      }
      return result;
    }),
    reloadModels: (provider) => loadModels(provider),
    refreshUsage: (provider) => loadUsage(provider, true),
  };

  return { available: Boolean(api), status, models, usage, errors, busy, actions };
}
