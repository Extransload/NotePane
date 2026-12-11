import {
  AlertCircle,
  AppWindow,
  Cloud,
  CloudCheck,
  CloudOff,
  Copy,
  Eye,
  FileText,
  FolderX,
  GitCompare,
  HardDrive,
  KeyRound,
  Laptop,
  LogIn,
  LogOut,
  Monitor,
  RefreshCw,
  RotateCcw,
  Shield,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useState,
} from "react";
import {
  electronApi,
} from "../constants.js";
import {
  preventFocusLoss,
} from "../editor/images.js";
import {
  Presence,
} from "../hooks/usePresence.js";
import {
  countLabel,
  daysLeft,
  describeDevice,
  describeVersionDevices,
  formatBytes,
  getSyncHeadline,
  getThisDeviceLabel,
  isSyncConnected,
} from "../model/sync.js";
import {
  SettingsGroup,
} from "./settingsControls.jsx";
import {
  ChangeKeyDialog,
  DeleteDriveDataDialog,
  DisconnectDialog,
  RemoveDeviceDialog,
  SaveRecoveryCodeDialog,
} from "./syncDialogs.jsx";

// Settings > Data > Sync (design 4장 2단계-1, laid out as the mockup): before connecting, Connect
// Google account and what syncs; once connected, the status card (state, account, note count,
// Sync now, and what needs the user), Devices, Encryption, Storage, and at the bottom
// Disconnect and Delete synced data.

function DataButton({ Icon, children, ...props }) {
  return (
    <button type="button" className="preference-data-button" onMouseDown={preventFocusLoss} {...props}>
      {Icon && <Icon size={13} aria-hidden="true" />}
      {children}
    </button>
  );
}

// A Settings row with the coloured icon the Sync page leads each row with.
function SyncRow({ id, Icon, tone, title, badge = null, description, children = null }) {
  return (
    <div className="settings-row sync-row" data-setting-id={id}>
      <div className="sync-row-main">
        <span className="sync-row-icon" data-tone={tone} aria-hidden="true">
          <Icon size={16} />
        </span>
        <div className="settings-row-text">
          <div className="settings-row-title">
            <span>{title}</span>
            {badge}
          </div>
          {description && <div className="settings-row-description">{description}</div>}
        </div>
      </div>
      {children != null && <div className="settings-row-control">{children}</div>}
    </div>
  );
}

function WhatSyncs() {
  return (
    <SettingsGroup label="What syncs">
      <SyncRow
        Icon={FileText}
        tone="tabs"
        title="Notes, folders, tags and attachments"
        description="The same on every device you connect."
      />
      <SyncRow
        Icon={AppWindow}
        tone="palette"
        title="Window positions, layout, theme and settings"
        description="Stay on each device, so each screen keeps its own arrangement."
      />
    </SettingsGroup>
  );
}

const PRIVACY_NOTE = "NotePane only gets its own hidden folder in your Drive. It can't see your other files.";

function DisconnectedSyncPage({ sync, onConnect }) {
  const { status, api } = sync;
  const state = status?.state;
  if (!status || state === "unavailable") {
    return (
      <SettingsGroup label="Google Drive">
        <SyncRow
          id="syncConnect"
          Icon={CloudOff}
          tone="export"
          title="Sync is not available in this build"
          description="This copy of NotePane was built without Google sign-in, so it can't sync. Your notes work as before on this device."
        />
      </SettingsGroup>
    );
  }
  const signingIn = state === "signing-in";
  const signInError = status.error && ["sign-in-cancelled", "sign-in-timeout", "network", "failed"].includes(status.error.code)
    ? status.error.message || "Signing in didn't finish. Try again."
    : "";
  return (
    <>
      <SettingsGroup label="Google Drive" note={PRIVACY_NOTE}>
        {state === "turned-off" && (
          <div className="sync-hero-alert" role="status">
            <AlertCircle size={15} aria-hidden="true" />
            <span>{status.message || "Sync was turned off from another device. Your notes are still here."}</span>
          </div>
        )}
        <SyncRow
          id="syncConnect"
          Icon={Cloud}
          tone="export"
          title="Sync with Google Drive"
          description={signingIn
            ? "Finish signing in to Google in the browser window that just opened."
            : "Keep your notes the same on every Mac and PC. Notes are encrypted on this device before they leave it, so Google can't read them."}
        >
          {signingIn ? (
            <>
              <span className="sync-waiting" role="status">
                <RefreshCw size={13} aria-hidden="true" />
                Waiting for your browser…
              </span>
              <DataButton onClick={() => void api.disconnect()}>Cancel</DataButton>
            </>
          ) : (
            <DataButton Icon={Cloud} onClick={onConnect}>Connect Google account</DataButton>
          )}
        </SyncRow>
        {signInError && <div className="sync-dialog-error sync-row-error" role="alert">{signInError}</div>}
      </SettingsGroup>
      <WhatSyncs />
    </>
  );
}

// The lines inside the status card about what needs the user: notes with versions, deletions to
// confirm, kept notes, and the state's own step.
function StatusAlerts({ sync, onConnect, onOpenSyncDialog }) {
  const { status, api } = sync;
  const alerts = [];
  for (const entry of status.notesToCheck ?? []) {
    const versionCount = entry.versions?.length ?? 2;
    alerts.push(
      <div key={`check-${entry.noteId}`} className="sync-hero-alert">
        <Copy size={15} aria-hidden="true" />
        <span>
          <b>{entry.title}</b>{` was edited ${describeVersionDevices(entry)} at the same time. ${
            versionCount === 2 ? "Both versions are" : `All ${versionCount} versions are`
          } kept until you choose.`}
        </span>
        <DataButton
          Icon={GitCompare}
          aria-label={`Review ${entry.title}`}
          onClick={() => onOpenSyncDialog({ type: "compare", noteId: entry.noteId })}
        >
          Review
        </DataButton>
      </div>,
    );
  }
  if (status.pendingDeletions?.notes?.length > 0) {
    alerts.push(
      <div key="deletions" className="sync-hero-alert">
        <FolderX size={15} aria-hidden="true" />
        <span>
          {`${status.pendingDeletions.device} deleted ${countLabel(status.pendingDeletions.notes.length, "note")}. Nothing has been deleted here yet.`}
        </span>
        <DataButton Icon={Eye} onClick={() => onOpenSyncDialog({ type: "deletions" })}>Review</DataButton>
      </div>,
    );
  }
  for (const kept of status.keptNotes ?? []) {
    alerts.push(
      <div key={`kept-${kept.noteId}`} className="sync-hero-alert">
        <FileText size={15} aria-hidden="true" />
        <span><b>{kept.title}</b>{` was deleted on another device. Kept because it was edited on ${kept.device}.`}</span>
        <DataButton onClick={() => void api.dismissKept(kept.noteId)}>OK</DataButton>
      </div>,
    );
  }
  const stateAlert = (Icon, text, action = null) => (
    <div key="state" className="sync-hero-alert" role="status">
      <Icon size={15} aria-hidden="true" />
      <span>{text}</span>
      {action}
    </div>
  );
  switch (status.state) {
    case "sign-in-again": {
      const pinnedEmail = status.error?.code === "wrong-account" ? status.error.email : null;
      alerts.push(stateAlert(
        LogIn,
        pinnedEmail
          ? `That was a different Google account. Sign in as ${pinnedEmail} to keep syncing.`
          : "Your Google sign-in has expired. Sign in again with the same account; you won't need the recovery code.",
        <DataButton Icon={LogIn} onClick={onConnect}>
          {pinnedEmail ? `Sign in as ${pinnedEmail}` : "Sign in again"}
        </DataButton>,
      ));
      break;
    }
    case "new-code":
      alerts.push(stateAlert(
        KeyRound,
        "The key was changed on another device. Enter the new recovery code to keep syncing.",
        <DataButton Icon={KeyRound} onClick={() => onOpenSyncDialog({ type: "new-code" })}>Enter code</DataButton>,
      ));
      break;
    case "save-code":
      alerts.push(stateAlert(
        KeyRound,
        "Save your recovery code to finish turning on sync.",
        <DataButton Icon={KeyRound} onClick={() => onOpenSyncDialog({ type: "code" })}>Show code</DataButton>,
      ));
      break;
    case "needs-code":
      alerts.push(stateAlert(
        KeyRound,
        status.message || "Enter your recovery code to finish joining.",
        <DataButton Icon={KeyRound} onClick={() => onOpenSyncDialog({ type: "code" })}>Enter code</DataButton>,
      ));
      break;
    case "cant-read":
      alerts.push(stateAlert(
        AlertCircle,
        `${countLabel(status.unreadableCount ?? 1, "file")} in Google Drive can't be read. The notes it belongs to wait; everything else syncs.`,
        <DataButton Icon={RefreshCw} onClick={() => void api.syncNow()}>Retry</DataButton>,
      ));
      break;
    case "drive-full":
      alerts.push(stateAlert(
        HardDrive,
        "Your Google Drive is full. Your edits stay on this device and upload once there's space.",
      ));
      break;
    case "update-to-sync":
      alerts.push(stateAlert(
        AlertCircle,
        "A newer NotePane wrote the synced data. Update NotePane to keep syncing; your notes keep working here.",
      ));
      break;
    case "data-missing":
      alerts.push(stateAlert(
        AlertCircle,
        status.message || "NotePane's data is missing from your Google Drive. Nothing was deleted here. Restore it from this device, or disconnect.",
        <DataButton Icon={RotateCcw} onClick={() => void api.restoreSyncData()}>Restore sync data</DataButton>,
      ));
      break;
    case "waiting-to-merge":
      alerts.push(stateAlert(
        RefreshCw,
        "A note edited on two devices merges by itself once the device that can merge it opens, or within a day.",
      ));
      break;
    case "offline":
      alerts.push(stateAlert(CloudOff, "Your edits upload by themselves once you're back online."));
      break;
    default:
      break;
  }
  if (status.error?.code === "busy") {
    alerts.push(stateAlert(AlertCircle, status.error.message || "Another device is changing the key. Try again in a few minutes."));
  }
  return alerts;
}

function ConnectedSyncPage({ sync, onConnect, onOpenSyncDialog }) {
  const { status, api } = sync;
  const [dialog, setDialog] = useState(null);
  const [changeKeyState, setChangeKeyState] = useState({ busy: false, error: "" });
  const thisDeviceLabel = getThisDeviceLabel(electronApi?.platform);
  const attention = ["to-check", "deletions-to-confirm", "cant-read", "sign-in-again", "new-code", "drive-full", "update-to-sync", "data-missing", "save-code", "needs-code"].includes(status.state);
  const HeroIcon = status.state === "to-check" ? Copy
    : status.state === "offline" ? CloudOff
      : status.state === "syncing" ? RefreshCw
        : attention ? AlertCircle : CloudCheck;
  const devices = status.devices ?? [];
  const closeDialog = useCallback(() => setDialog(null), []);

  const rotateKey = async (afterRemove = false) => {
    setChangeKeyState({ busy: true, error: "" });
    try {
      const result = await api.rotateKey();
      if (result?.code) {
        setDialog({ type: "code", mode: "rotated", code: result.code });
        setChangeKeyState({ busy: false, error: "" });
        return;
      }
      const message = result?.error?.message ?? (typeof result?.error === "string" ? result.error : "") ?? "";
      setChangeKeyState({ busy: false, error: message || "Couldn't change the key. Try again." });
      if (afterRemove) {
        setDialog({ type: "change-key" });
      }
    } catch (error) {
      setChangeKeyState({ busy: false, error: String(error?.message ?? error) });
      if (afterRemove) {
        setDialog({ type: "change-key" });
      }
    }
  };

  const storage = status.storage;
  return (
    <>
      <SettingsGroup label="Google Drive">
        <div className="sync-hero" data-tone={attention ? "attention" : "quiet"} data-testid="sync-status-card">
          <div className="sync-hero-main">
            <span className="sync-hero-icon" aria-hidden="true">
              <HeroIcon size={22} className={status.state === "syncing" ? "sync-spin" : undefined} />
            </span>
            <div className="sync-hero-text">
              <div className="sync-hero-title">{getSyncHeadline(status)}</div>
              {status.account?.email && (
                <div className="sync-hero-meta">{`${status.account.email} · Google Drive`}</div>
              )}
              <div className="sync-hero-stats">
                <span><b>{status.noteCount ?? 0}</b>{(status.noteCount ?? 0) === 1 ? " note" : " notes"}</span>
                <span><b>{status.trashCount ?? 0}</b> in Trash</span>
                <span><b>{status.folderCount ?? 0}</b>{(status.folderCount ?? 0) === 1 ? " folder" : " folders"}</span>
              </div>
            </div>
            <DataButton
              Icon={RefreshCw}
              disabled={status.state === "syncing"}
              onClick={() => void api.syncNow()}
            >
              Sync now
            </DataButton>
          </div>
          <StatusAlerts sync={sync} onConnect={onConnect} onOpenSyncDialog={onOpenSyncDialog} />
        </div>
      </SettingsGroup>
      <SettingsGroup label="Devices">
        {devices.map((device) => (
          <SyncRow
            key={device.id}
            Icon={device.isThisDevice ? Monitor : Laptop}
            tone="copy"
            title={device.name}
            badge={device.isThisDevice && <span className="sync-badge">{thisDeviceLabel}</span>}
            description={describeDevice(device, status)}
          >
            {!device.isThisDevice && (
              <DataButton
                Icon={X}
                aria-label={`Remove ${device.name}`}
                onClick={() => setDialog({ type: "remove", device })}
              >
                Remove
              </DataButton>
            )}
          </SyncRow>
        ))}
      </SettingsGroup>
      <SettingsGroup label="Encryption">
        <SyncRow
          id="syncRecoveryCode"
          Icon={KeyRound}
          tone="pin"
          title="Recovery code"
          description="You need it to add another device. Keep it in a password manager or on paper."
        >
          <DataButton
            Icon={Eye}
            onClick={async () => {
              const result = await api.showRecoveryCode();
              if (result?.code) {
                setDialog({ type: "code", mode: "view", code: result.code });
              }
            }}
          >
            Show code
          </DataButton>
        </SyncRow>
        <SyncRow
          id="syncChangeKey"
          Icon={Shield}
          tone="palette"
          title="Change key"
          description="Use this if your recovery code may have leaked. Every device will need the new code."
        >
          <DataButton
            Icon={KeyRound}
            onClick={() => {
              setChangeKeyState({ busy: false, error: "" });
              setDialog({ type: "change-key" });
            }}
          >
            Change key…
          </DataButton>
        </SyncRow>
      </SettingsGroup>
      {storage && (
        <SettingsGroup label="Storage">
          <SyncRow
            id="syncStorage"
            Icon={HardDrive}
            tone="sticky"
            title="Google Drive space"
            description={storage.limit
              ? `${formatBytes(storage.usage)} of ${formatBytes(storage.limit)} used. NotePane's notes and attachments count toward your Google Drive storage.`
              : `${formatBytes(storage.usage)} used. NotePane's notes and attachments count toward your Google Drive storage.`}
          />
        </SettingsGroup>
      )}
      <SettingsGroup label="Turn off">
        <SyncRow
          id="syncDisconnect"
          Icon={LogOut}
          tone="pin"
          title={`Disconnect ${thisDeviceLabel.replace(/^This /, "this ")}`}
          description="Stops syncing here. Your notes stay on this device and in Google Drive."
        >
          <DataButton Icon={LogOut} onClick={() => setDialog({ type: "disconnect" })}>Disconnect…</DataButton>
        </SyncRow>
        <SyncRow
          id="syncDeleteDriveData"
          Icon={FolderX}
          tone="delete"
          title="Delete synced data from Google Drive"
          description="Removes NotePane's data from your Drive and turns sync off on every device. Notes stay on each device."
        >
          <DataButton Icon={FolderX} onClick={() => setDialog({ type: "delete-data" })}>Delete synced data…</DataButton>
        </SyncRow>
      </SettingsGroup>
      <Presence when={dialog}>
        {(current) => {
          switch (current.type) {
            case "remove":
              return (
                <RemoveDeviceDialog
                  device={current.device}
                  onCancel={closeDialog}
                  onConfirm={async ({ lost }) => {
                    await api.removeDevice(current.device.id);
                    if (lost) {
                      await rotateKey(true);
                      return;
                    }
                    closeDialog();
                  }}
                />
              );
            case "change-key":
              return (
                <ChangeKeyDialog
                  error={changeKeyState.error}
                  isBusy={changeKeyState.busy}
                  onCancel={closeDialog}
                  onConfirm={() => void rotateKey()}
                />
              );
            case "code":
              return (
                <SaveRecoveryCodeDialog
                  code={current.code}
                  mode={current.mode}
                  local
                  onCancel={closeDialog}
                  onContinue={closeDialog}
                />
              );
            case "disconnect":
              return (
                <DisconnectDialog
                  status={status}
                  onSyncNow={() => void api.syncNow()}
                  onCancel={closeDialog}
                  onConfirm={async () => {
                    closeDialog();
                    await api.disconnect();
                  }}
                />
              );
            case "delete-data":
              return (
                <DeleteDriveDataDialog
                  status={status}
                  onSyncNow={() => void api.syncNow()}
                  onCancel={closeDialog}
                  onConfirm={async () => {
                    await api.deleteDriveData();
                    closeDialog();
                  }}
                />
              );
            default:
              return null;
          }
        }}
      </Presence>
    </>
  );
}

export function SyncPreferencesPage({ sync, onOpenSyncDialog }) {
  const connect = useCallback(() => {
    void sync.connect();
  }, [sync]);
  if (isSyncConnected(sync.status) && sync.status.state !== "save-code" && sync.status.state !== "needs-code") {
    return <ConnectedSyncPage sync={sync} onConnect={connect} onOpenSyncDialog={onOpenSyncDialog} />;
  }
  if (sync.status?.state === "save-code" || sync.status?.state === "needs-code") {
    return (
      <>
        <SettingsGroup label="Google Drive" note={PRIVACY_NOTE}>
          <SyncRow
            id="syncConnect"
            Icon={KeyRound}
            tone="pin"
            title={sync.status.state === "save-code" ? "Save your recovery code" : "Enter your recovery code"}
            description={sync.status.state === "save-code"
              ? "Sync is almost on. Save the recovery code to finish."
              : sync.status.message || "This Google account already syncs NotePane. Enter its recovery code to join."}
          >
            <DataButton Icon={KeyRound} onClick={() => onOpenSyncDialog({ type: "code" })}>
              {sync.status.state === "save-code" ? "Show code" : "Enter code"}
            </DataButton>
            <DataButton onClick={() => void sync.api.disconnect()}>Cancel</DataButton>
          </SyncRow>
        </SettingsGroup>
        <WhatSyncs />
      </>
    );
  }
  return <DisconnectedSyncPage sync={sync} onConnect={connect} />;
}

/**
 * Settings > Trash's "Deleted on other devices" (design 6.1): notes another device deleted for
 * good, kept here 30 days. Restore brings one back under its own ID on every device.
 */
export function SyncDeletedNotesSection({ sync }) {
  const { api, status } = sync;
  const [notes, setNotes] = useState([]);
  const [restoringId, setRestoringId] = useState(null);

  useEffect(() => {
    if (!api?.listRecentlyDeleted) {
      return undefined;
    }
    let active = true;
    void api.listRecentlyDeleted().then(
      (list) => {
        if (active) {
          setNotes(Array.isArray(list) ? list : []);
        }
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [api, status]);

  if (notes.length === 0) {
    return null;
  }
  return (
    <SettingsGroup
      label="Deleted on other devices"
      note="These notes were permanently deleted on another device. They are kept here for 30 days."
    >
      {notes.map((note) => {
        const left = daysLeft(note.expiresAt);
        return (
          <SyncRow
            key={note.noteId}
            Icon={FileText}
            tone="restore"
            title={note.title}
            description={`Deleted on ${note.device} · ${countLabel(left, "day")} left`}
          >
            <DataButton
              Icon={RotateCcw}
              aria-label={`Restore ${note.title}`}
              disabled={restoringId === note.noteId}
              onClick={async () => {
                setRestoringId(note.noteId);
                try {
                  await api.restoreDeleted(note.noteId);
                  setNotes((current) => current.filter((item) => item.noteId !== note.noteId));
                } finally {
                  setRestoringId(null);
                }
              }}
            >
              Restore
            </DataButton>
          </SyncRow>
        );
      })}
    </SettingsGroup>
  );
}
