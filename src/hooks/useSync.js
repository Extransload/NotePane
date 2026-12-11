import { useCallback, useEffect, useMemo, useState } from "react";
import { electronApi } from "../constants.js";

/**
 * Device sync as the main process reports it (`window.blocknoteSticky.sync`, design 4장 2단계
 * and 9장): the latest status, kept current by the `sync:status` broadcast, and the actions the
 * Settings page, the header pill and the dialogs run. The browser preview has no sync bridge, so
 * `available` is false there and no sync UI shows.
 *
 * `connectStartedHere` remembers that this window asked to connect, so the recovery code steps
 * that follow open in this window and not in every sticky window at once. `request` is the sync
 * dialog the user opened (src/ui/SyncOverlays.jsx); it lives here, in `App`, so it outlasts the
 * editor remounting when a choice moves the open note to Trash.
 */
export function useSync() {
  const api = electronApi?.sync ?? null;
  const [status, setStatus] = useState(null);
  const [connectStartedHere, setConnectStartedHere] = useState(false);
  const [request, setRequest] = useState(null);

  useEffect(() => {
    if (!api) {
      return undefined;
    }
    let active = true;
    void api.getStatus().then(
      (nextStatus) => {
        if (active && nextStatus) {
          setStatus(nextStatus);
        }
      },
      () => {},
    );
    const unsubscribe = api.onStatus?.((nextStatus) => setStatus(nextStatus));
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [api]);

  // The recovery code steps belong to the connection this window started; once it ends either
  // way, the window stops claiming them.
  useEffect(() => {
    const state = status?.state;
    if (state && state !== "signing-in" && state !== "save-code" && state !== "needs-code") {
      setConnectStartedHere(false);
    }
  }, [status?.state]);

  // An empty Google account other than the one this device last synced with asks first (design
  // 7.3); Start syncing connects again with `{ startEmpty: true }`.
  const connect = useCallback(async (options) => {
    setConnectStartedHere(true);
    const result = await api?.connect(options);
    if (result?.ok === false && result.error?.code === "empty-account") {
      setRequest({ type: "empty-account", email: result.error.email ?? "", message: result.error.message ?? "" });
    }
    return result;
  }, [api]);

  return useMemo(() => ({
    api,
    available: Boolean(api),
    status,
    connectStartedHere,
    connect,
    request,
    setRequest,
  }), [api, connect, connectStartedHere, request, status]);
}
