import { useCallback } from "react";
import { Presence } from "../hooks/usePresence.js";
import { findNoteToCheck } from "../model/sync.js";
import {
  CompareVersionsDialog,
  EmptyAccountDialog,
  EnterRecoveryCodeDialog,
  JoinResultDialog,
  MassDeleteDialog,
  SameTitleDialog,
  SaveRecoveryCodeDialog,
  SyncUpdateNotice,
  SyncWelcomeDialog,
} from "./syncDialogs.jsx";

/**
 * The sync dialogs that cover the whole window, Settings included: the recovery code steps of
 * connecting, what joining did, comparing a note's versions, the deletions to confirm, and the
 * one-time offer to sync. `request` is the dialog the user asked for ({ type: "compare", noteId },
 * { type: "deletions" }, { type: "code" }, { type: "new-code" }, { type: "join-result", result },
 * { type: "same-title", group }); the recovery code steps also open on their own in the window
 * that started connecting, and the offer only in the tabs layout, so sticky windows do not all
 * ask at once.
 */
export function SyncOverlays({
  sync,
  layoutMode,
  noteCount,
  request,
  onRequestChange,
  onOpenSyncPage,
  onMoveNoteToTrash,
}) {
  const { api, status } = sync;
  const close = useCallback(() => onRequestChange(null), [onRequestChange]);
  const state = status?.state;

  let active = null;
  if (request?.type === "compare") {
    const entry = findNoteToCheck(status, request.noteId);
    active = entry ? { type: "compare", entry } : null;
  } else if (request?.type === "deletions") {
    active = status?.pendingDeletions?.notes?.length > 0
      ? { type: "deletions", pending: status.pendingDeletions }
      : null;
  } else if (request?.type === "join-result" || request?.type === "same-title" || request?.type === "empty-account") {
    active = request;
  } else if (request?.type === "new-code") {
    active = state === "new-code" ? request : null;
  }
  if (!active && (state === "save-code" || state === "needs-code") &&
    (sync.connectStartedHere || request?.type === "code")) {
    active = state === "save-code"
      ? { type: "save-code", code: status.recoveryCode ?? "" }
      : { type: "needs-code" };
  }
  const offersWelcome = !active && layoutMode === "tabs" && status?.prompt === "welcome";
  if (offersWelcome) {
    active = { type: "welcome" };
  }

  const startConnecting = () => {
    void api.dismissPrompt();
    onOpenSyncPage();
    void sync.connect();
  };

  return (
    <>
      <Presence when={active}>
        {(current) => {
          switch (current.type) {
            case "compare":
              return (
                <CompareVersionsDialog
                  entry={current.entry}
                  onCancel={close}
                  onChoose={async (keep) => {
                    const result = await api.chooseVersion({ noteId: current.entry.noteId, keep });
                    if (result?.ok !== false) {
                      close();
                    }
                    return result;
                  }}
                />
              );
            case "deletions":
              return (
                <MassDeleteDialog
                  pending={current.pending}
                  onCancel={close}
                  onAnswer={async (deleteHere) => {
                    await api.confirmDeletions({ deleteHere });
                    close();
                  }}
                />
              );
            case "save-code":
              return (
                <SaveRecoveryCodeDialog
                  code={current.code}
                  onCancel={() => {
                    close();
                    void api.disconnect();
                  }}
                  onContinue={() => {
                    close();
                    void api.confirmCodeSaved();
                  }}
                />
              );
            case "needs-code":
            case "new-code":
              return (
                <EnterRecoveryCodeDialog
                  mode={current.type === "new-code" ? "new-code" : "join"}
                  joinFrom={status?.joinFrom}
                  message={current.type === "needs-code" ? status?.message : ""}
                  noteCount={noteCount}
                  onCancel={() => {
                    close();
                    if (current.type === "needs-code") {
                      void api.disconnect();
                    }
                  }}
                  onSubmit={async (code) => {
                    const result = await api.enterRecoveryCode(code);
                    if (result?.ok) {
                      onRequestChange(result.joinResult ? { type: "join-result", result: result.joinResult } : null);
                    }
                    return result;
                  }}
                />
              );
            case "join-result":
              return (
                <JoinResultDialog
                  result={current.result}
                  onShowSafetyCopy={() => void api.showSafetyCopy()}
                  onReviewSameTitle={(group) => onRequestChange({ type: "same-title", group, result: current.result })}
                  onDone={close}
                />
              );
            case "same-title":
              return (
                <SameTitleDialog
                  group={current.group}
                  onCancel={() => onRequestChange({ type: "join-result", result: current.result })}
                  onMoveToTrash={async (noteId) => {
                    await onMoveNoteToTrash(noteId);
                    onRequestChange({ type: "join-result", result: current.result });
                  }}
                />
              );
            case "empty-account":
              return (
                <EmptyAccountDialog
                  email={current.email}
                  message={current.message}
                  onCancel={close}
                  onStart={() => {
                    close();
                    void sync.connect({ startEmpty: true });
                  }}
                />
              );
            case "welcome":
              return (
                <SyncWelcomeDialog
                  onLater={() => void api.dismissPrompt()}
                  onStart={startConnecting}
                />
              );
            default:
              return null;
          }
        }}
      </Presence>
      {!active && layoutMode === "tabs" && status?.prompt === "update" && (
        <SyncUpdateNotice
          onDismiss={() => void api.dismissPrompt()}
          onSetUp={() => {
            void api.dismissPrompt();
            onOpenSyncPage();
          }}
        />
      )}
    </>
  );
}
