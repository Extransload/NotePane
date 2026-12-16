import {
  AlertCircle,
  AppWindow,
  Check,
  ChevronDown,
  Cloud,
  CloudCheck,
  CloudOff,
  Copy,
  Eye,
  EyeOff,
  FileText,
  FolderX,
  GitCompare,
  HardDrive,
  KeyRound,
  Laptop,
  Lock,
  LogIn,
  LogOut,
  Monitor,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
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
  Switch,
} from "./settingsControls.jsx";
import {
  ChangeKeyDialog,
  DeleteDriveDataDialog,
  DisconnectDialog,
  ProtectionDialog,
  RemoveDeviceDialog,
  SaveRecoveryCodeDialog,
} from "./syncDialogs.jsx";

// Settings > Data > Sync (design 4장 2단계-1). Before connecting: a picture of this device and the
// others joined through Google Drive, Connect, and three short facts. Once connected: the status
// card (the same picture, live, with the state, account, counts and Sync now, then what needs the
// user), device cards, the encryption card with the recovery code shown in place, a Drive space
// gauge, and Disconnect and Delete synced data folded under "Turn off sync".

function DataButton({ Icon, children, ...props }) {
  return (
    <button type="button" className="preference-data-button" onMouseDown={preventFocusLoss} {...props}>
      {Icon && <Icon size={13} aria-hidden="true" />}
      {children}
    </button>
  );
}

function PrimaryButton({ Icon, children, ...props }) {
  return (
    <button type="button" className="sync-primary-button" onMouseDown={preventFocusLoss} {...props}>
      {Icon && <Icon size={15} aria-hidden="true" />}
      {children}
    </button>
  );
}

// A Settings group without the card, for content that brings its own cards.
function SyncSection({ label, children }) {
  return (
    <section className="settings-group" aria-label={label}>
      <h3 className="settings-group-label">{label}</h3>
      {children}
    </section>
  );
}

// A Settings row led by an icon in the tone of what it is about (Trash's "Deleted on other devices").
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

function getDeviceIcon(device) {
  return /book|laptop/i.test(device?.name ?? "") ? Laptop : Monitor;
}

function DeviceNode({ Icon, label, ghost = false }) {
  return (
    <span className="sync-node" data-ghost={ghost ? "true" : undefined}>
      <span className="sync-node-icon"><Icon size={18} /></span>
      <span className="sync-node-label">{label}</span>
    </span>
  );
}

// This device on the left, Google Drive in the middle, the other devices on the right. Dots run
// along the links while syncing (or, before connecting, to show what Connect does). Decorative:
// the same facts are in the text and the device cards.
function SyncMap({ tone, motion, OrbIcon, BadgeIcon = null, left, right }) {
  return (
    <div className="sync-map" data-tone={tone} data-motion={motion} aria-hidden="true">
      <div className="sync-map-side is-left">{left}</div>
      <span className="sync-map-link" />
      <span className="sync-orb">
        <span className="sync-orb-halo" />
        <OrbIcon size={26} className={motion === "syncing" ? "sync-spin" : undefined} />
        {BadgeIcon && <span className="sync-orb-badge"><BadgeIcon size={11} /></span>}
      </span>
      <span className="sync-map-link" />
      <div className="sync-map-side is-right">{right}</div>
    </div>
  );
}

const INTRO_FACTS = [
  { Icon: Lock, text: "Encrypted before upload" },
  { Icon: EyeOff, text: "Sees only its own Drive folder" },
  { Icon: AppWindow, text: "Layout stays per device" },
];

function SyncIntro({ tone = "quiet", motion = "flowing", OrbIcon = Cloud, BadgeIcon = Lock, title, text, children = null, facts = true }) {
  const thisDeviceLabel = getThisDeviceLabel(electronApi?.platform);
  return (
    <div className="settings-card sync-intro" data-testid="sync-intro">
      <SyncMap
        tone={tone}
        motion={motion}
        OrbIcon={OrbIcon}
        BadgeIcon={BadgeIcon}
        left={<DeviceNode Icon={Monitor} label={thisDeviceLabel} />}
        right={<DeviceNode Icon={Laptop} label="Other devices" ghost />}
      />
      <div className="sync-intro-title">{title}</div>
      {text && <div className="sync-intro-text">{text}</div>}
      {children && <div className="sync-intro-actions">{children}</div>}
      {facts && (
        <ul className="sync-facts">
          {INTRO_FACTS.map(({ Icon, text: fact }) => (
            <li key={fact}><Icon size={13} aria-hidden="true" />{fact}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function DisconnectedSyncPage({ sync, onConnect }) {
  const { status, api } = sync;
  const state = status?.state;
  if (!status || state === "unavailable") {
    return (
      <SyncSection label="Google Drive">
        <SyncIntro
          tone="off"
          motion="still"
          OrbIcon={CloudOff}
          BadgeIcon={null}
          title="Sync is not available in this build"
          text="Your notes keep working on this device."
          facts={false}
        />
      </SyncSection>
    );
  }
  const signingIn = state === "signing-in";
  const signInError = status.error && ["sign-in-cancelled", "sign-in-timeout", "network", "failed"].includes(status.error.code)
    ? status.error.message || "Signing in didn't finish. Try again."
    : "";
  return (
    <SyncSection label="Google Drive">
      {state === "turned-off" && (
        <div className="sync-hero-alert sync-page-alert" role="status">
          <AlertCircle size={15} aria-hidden="true" />
          <span>{status.message || "Sync was turned off from another device. Your notes are still here."}</span>
        </div>
      )}
      <SyncIntro
        motion={signingIn ? "syncing" : "flowing"}
        title="Your notes on every device"
        text="Encrypted and kept in your own Google Drive. Your Google sign-in is all a new device needs."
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
          <PrimaryButton Icon={Cloud} onClick={onConnect}>Connect Google account</PrimaryButton>
        )}
      </SyncIntro>
      {signInError && <div className="sync-dialog-error sync-row-error" role="alert">{signInError}</div>}
    </SyncSection>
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
        status.message || "The key was changed on another device. Enter the new recovery code to keep syncing.",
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

const ATTENTION_STATES = new Set(["to-check", "deletions-to-confirm", "cant-read", "sign-in-again", "new-code", "drive-full", "update-to-sync", "data-missing", "save-code", "needs-code"]);
// A device that synced within this long shows a live dot.
const RECENT_DEVICE_MS = 15 * 60 * 1000;
// The recovery code shown in place hides itself again after this long.
const CODE_SHOWN_MS = 60 * 1000;

function StatusCard({ sync, onConnect, onOpenSyncDialog }) {
  const { status, api } = sync;
  const attention = ATTENTION_STATES.has(status.state);
  const syncing = status.state === "syncing";
  const OrbIcon = status.state === "to-check" ? Copy
    : status.state === "offline" ? CloudOff
      : syncing ? RefreshCw
        : attention ? AlertCircle : CloudCheck;
  const tone = attention ? "attention" : status.state === "offline" ? "off" : "quiet";
  const thisDeviceLabel = getThisDeviceLabel(electronApi?.platform);
  const others = (status.devices ?? []).filter((device) => !device.isThisDevice);
  const shownOthers = others.slice(0, 2);
  const email = status.account?.email ?? "";
  const stats = [
    { value: status.noteCount ?? 0, label: (status.noteCount ?? 0) === 1 ? "Note" : "Notes" },
    { value: status.folderCount ?? 0, label: (status.folderCount ?? 0) === 1 ? "Folder" : "Folders" },
    { value: status.trashCount ?? 0, label: "In Trash" },
  ];
  return (
    <div className="settings-card sync-hero" data-tone={tone} data-testid="sync-status-card">
      <button
        type="button"
        className="sync-now-button"
        aria-label="Sync now"
        title="Sync now"
        disabled={syncing}
        onMouseDown={preventFocusLoss}
        onClick={() => void api.syncNow()}
      >
        <RefreshCw size={15} aria-hidden="true" className={syncing ? "sync-spin" : undefined} />
      </button>
      <SyncMap
        tone={tone}
        motion={syncing ? "syncing" : tone === "quiet" ? "idle" : "still"}
        OrbIcon={OrbIcon}
        left={<DeviceNode Icon={Monitor} label={thisDeviceLabel} />}
        right={shownOthers.length > 0 ? (
          <>
            {shownOthers.map((device) => (
              <DeviceNode key={device.id} Icon={getDeviceIcon(device)} label={device.name} />
            ))}
            {others.length > shownOthers.length && <span className="sync-node-more">{`+${others.length - shownOthers.length}`}</span>}
          </>
        ) : <DeviceNode Icon={Laptop} label="Add a device" ghost />}
      />
      <div className="sync-hero-title">{getSyncHeadline(status)}</div>
      {email && (
        <div className="sync-account" title={`${email} · Google Drive`}>
          <span className="sync-account-avatar" aria-hidden="true">{email.slice(0, 1).toUpperCase()}</span>
          <span>{email}</span>
        </div>
      )}
      <div className="sync-stats">
        {stats.map((stat) => (
          <div key={stat.label} className="sync-stat">
            <b>{stat.value}</b>
            <span>{stat.label}</span>
          </div>
        ))}
      </div>
      <StatusAlerts sync={sync} onConnect={onConnect} onOpenSyncDialog={onOpenSyncDialog} />
    </div>
  );
}

function DeviceCards({ status, onRemove }) {
  const thisDeviceLabel = getThisDeviceLabel(electronApi?.platform);
  const now = Date.now();
  return (
    <SyncSection label="Devices">
      <div className="sync-devices">
        {(status.devices ?? []).map((device) => {
          const DeviceIcon = getDeviceIcon(device);
          const live = device.isThisDevice
            ? status.state === "synced" || status.state === "syncing"
            : Boolean(device.lastSyncedAt) && now - device.lastSyncedAt < RECENT_DEVICE_MS;
          return (
            <div key={device.id} className="sync-device" data-this={device.isThisDevice ? "true" : undefined}>
              <span className="sync-device-icon" aria-hidden="true"><DeviceIcon size={20} /></span>
              <div className="sync-device-text">
                <div className="sync-device-name">
                  <span>{device.name}</span>
                  {device.isThisDevice && <span className="sync-badge">{thisDeviceLabel}</span>}
                </div>
                <div className="sync-device-meta">
                  <span className="sync-dot" data-live={live ? "true" : undefined} aria-hidden="true" />
                  {describeDevice(device, status, now)}
                </div>
              </div>
              {!device.isThisDevice && (
                <button
                  type="button"
                  className="sync-device-remove"
                  aria-label={`Remove ${device.name}`}
                  title="Remove this device"
                  onMouseDown={preventFocusLoss}
                  onClick={() => onRemove(device)}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </SyncSection>
  );
}

// How the notes in Drive are locked: by the Google sign-in (the default), or with extra protection,
// by a recovery code only the user keeps. With it on, the code shows as six groups of four: dots
// until Show code asks main for it, then the code itself with Copy, hidden again after a minute.
function EncryptionCard({ api, protection, onChangeKey, onProtectionChange }) {
  const isProtected = protection === "code";
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const hideTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(hideTimer.current), []);
  const hide = () => {
    window.clearTimeout(hideTimer.current);
    setCode("");
    setCopied(false);
  };
  const show = async () => {
    const result = await api.showRecoveryCode();
    if (result?.code) {
      setCode(result.code);
      window.clearTimeout(hideTimer.current);
      hideTimer.current = window.setTimeout(hide, CODE_SHOWN_MS);
    }
  };
  const groups = code ? code.split("-") : Array.from({ length: 6 }, () => "••••");
  return (
    <SyncSection label="Encryption">
      <div className="settings-card sync-vault">
        <div className="sync-vault-head" data-setting-id="syncExtraProtection">
          <span className="sync-vault-icon" aria-hidden="true">{isProtected ? <ShieldCheck size={20} /> : <Lock size={20} />}</span>
          <div className="sync-vault-text">
            <b>Extra protection</b>
            <span>
              {isProtected
                ? "On: only your devices and your recovery code open your notes. Google can't read them."
                : "Off: your Google sign-in opens your notes on a new device. Turn it on so only you can read them, not even Google."}
            </span>
          </div>
          <Switch label="Extra protection" checked={isProtected} onChange={onProtectionChange} />
        </div>
        {isProtected && (
        <div className="sync-vault-code" data-shown={code ? "true" : undefined}>
          <span className="sync-vault-code-label">Recovery code</span>
          <span className="sync-code-groups" data-testid={code ? "sync-recovery-code" : undefined} aria-label={code || "Hidden"}>
            {groups.map((group, index) => (
              <span key={`slot-${index}`} className="sync-code-group">{group}</span>
            ))}
          </span>
          {code ? (
            <span className="sync-vault-code-actions">
              <DataButton
                Icon={copied ? Check : Copy}
                onClick={() => {
                  void navigator.clipboard?.writeText(code).then(() => setCopied(true), () => {});
                }}
              >
                {copied ? "Copied" : "Copy"}
              </DataButton>
              <DataButton Icon={EyeOff} onClick={hide}>Hide</DataButton>
            </span>
          ) : (
            <span className="sync-vault-code-actions">
              <DataButton Icon={Eye} onClick={() => void show()}>Show code</DataButton>
              <DataButton Icon={KeyRound} onClick={onChangeKey}>Change key…</DataButton>
            </span>
          )}
        </div>
        )}
      </div>
    </SyncSection>
  );
}

// Drive's space as a bar: NotePane's own files, the rest of the account, and what is free.
function StorageGauge({ storage }) {
  const usage = Math.max(0, Number(storage.usage) || 0);
  const limit = Number(storage.limit) || 0;
  const appUsage = Math.min(usage, Math.max(0, Number(storage.appUsage) || 0));
  const percent = (part) => (limit > 0 ? Math.min(100, (part / limit) * 100) : 0);
  // NotePane's slice stays visible even when it is a sliver of a large Drive.
  const appPercent = appUsage > 0 ? Math.max(percent(appUsage), 1.2) : 0;
  const otherPercent = Math.max(0, percent(usage) - percent(appUsage));
  const full = limit > 0 && usage / limit >= 0.9;
  return (
    <SyncSection label="Storage">
      <div className="settings-card sync-storage" data-full={full ? "true" : undefined}>
        <div className="sync-storage-head">
          <span className="sync-storage-name"><HardDrive size={14} aria-hidden="true" />Google Drive</span>
          <span className="sync-storage-total">
            {limit > 0 ? <><b>{formatBytes(usage)}</b>{` of ${formatBytes(limit)} used`}</> : <><b>{formatBytes(usage)}</b> used</>}
          </span>
        </div>
        {limit > 0 && (
          <div
            className="sync-gauge"
            role="meter"
            aria-label="Google Drive space used"
            aria-valuemin={0}
            aria-valuemax={limit}
            aria-valuenow={usage}
          >
            <span className="sync-gauge-fill">
              <span className="sync-gauge-part" data-part="app" style={{ width: `${appPercent}%` }} />
              <span className="sync-gauge-part" data-part="other" style={{ width: `${otherPercent}%` }} />
            </span>
          </div>
        )}
        <div className="sync-gauge-legend">
          <span><i data-part="app" />{`NotePane ${formatBytes(appUsage)}`}</span>
          <span><i data-part="other" />Other files</span>
          {limit > 0 && <span><i data-part="free" />{`${formatBytes(Math.max(0, limit - usage))} free`}</span>}
        </div>
      </div>
    </SyncSection>
  );
}

function TurnOffSection({ thisDeviceLabel, onDisconnect, onDeleteData }) {
  return (
    <details className="settings-group sync-turn-off">
      <summary>
        <span>Turn off sync</span>
        <ChevronDown size={14} aria-hidden="true" />
      </summary>
      <div className="settings-card">
        <SyncRow
          id="syncDisconnect"
          Icon={LogOut}
          tone="pin"
          title={`Disconnect ${thisDeviceLabel.replace(/^This /, "this ")}`}
          description="Notes stay here and in Drive."
        >
          <DataButton Icon={LogOut} onClick={onDisconnect}>Disconnect…</DataButton>
        </SyncRow>
        <SyncRow
          id="syncDeleteDriveData"
          Icon={FolderX}
          tone="delete"
          title="Delete synced data"
          description="Clears Drive and stops sync everywhere. Notes stay on each device."
        >
          <DataButton Icon={FolderX} onClick={onDeleteData}>Delete synced data…</DataButton>
        </SyncRow>
      </div>
    </details>
  );
}

function ConnectedSyncPage({ sync, onConnect, onOpenSyncDialog }) {
  const { status, api } = sync;
  const [dialog, setDialog] = useState(null);
  const [changeKeyState, setChangeKeyState] = useState({ busy: false, error: "" });
  const thisDeviceLabel = getThisDeviceLabel(electronApi?.platform);
  const closeDialog = useCallback(() => setDialog(null), []);

  // Extra protection on shows its new code next; off just closes.
  const setProtection = async (on) => {
    setChangeKeyState({ busy: true, error: "" });
    try {
      const result = await api.setProtection(on);
      if (!result?.ok) {
        setChangeKeyState({ busy: false, error: result?.error?.message || "Couldn't change extra protection. Try again." });
        return;
      }
      setChangeKeyState({ busy: false, error: "" });
      setDialog(on && result.code ? { type: "code", mode: "protected", code: result.code } : null);
    } catch (error) {
      setChangeKeyState({ busy: false, error: String(error?.message ?? error) });
    }
  };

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

  return (
    <>
      <SyncSection label="Google Drive">
        <StatusCard sync={sync} onConnect={onConnect} onOpenSyncDialog={onOpenSyncDialog} />
      </SyncSection>
      <DeviceCards status={status} onRemove={(device) => setDialog({ type: "remove", device })} />
      <EncryptionCard
        api={api}
        protection={status.protection}
        onChangeKey={() => {
          setChangeKeyState({ busy: false, error: "" });
          setDialog({ type: "change-key" });
        }}
        onProtectionChange={(on) => {
          setChangeKeyState({ busy: false, error: "" });
          setDialog({ type: "protection", on });
        }}
      />
      {status.storage && <StorageGauge storage={status.storage} />}
      <TurnOffSection
        thisDeviceLabel={thisDeviceLabel}
        onDisconnect={() => setDialog({ type: "disconnect" })}
        onDeleteData={() => setDialog({ type: "delete-data" })}
      />
      <Presence when={dialog}>
        {(current) => {
          switch (current.type) {
            case "remove":
              return (
                <RemoveDeviceDialog
                  device={current.device}
                  protection={status.protection}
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
            case "protection":
              return (
                <ProtectionDialog
                  on={current.on}
                  error={changeKeyState.error}
                  isBusy={changeKeyState.busy}
                  onCancel={closeDialog}
                  onConfirm={() => void setProtection(current.on)}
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
  const state = sync.status?.state;
  if (isSyncConnected(sync.status) && state !== "save-code" && state !== "needs-code") {
    return <ConnectedSyncPage sync={sync} onConnect={connect} onOpenSyncDialog={onOpenSyncDialog} />;
  }
  if (state === "save-code" || state === "needs-code") {
    const saving = state === "save-code";
    return (
      <SyncSection label="Google Drive">
        <SyncIntro
          tone="attention"
          motion="still"
          OrbIcon={KeyRound}
          BadgeIcon={null}
          title={saving ? "Save your recovery code" : "Enter your recovery code"}
          text={saving
            ? "Sync is almost on. Save the code to finish."
            : sync.status.message || "This Google account already syncs NotePane. Enter its code to join."}
          facts={false}
        >
          <PrimaryButton Icon={KeyRound} onClick={() => onOpenSyncDialog({ type: "code" })}>
            {saving ? "Show code" : "Enter code"}
          </PrimaryButton>
          <DataButton onClick={() => void sync.api.disconnect()}>Cancel</DataButton>
        </SyncIntro>
      </SyncSection>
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
