import {
  ChevronDown,
  Cpu,
  ExternalLink,
  KeyRound,
  LogIn,
  LogOut,
  MessageCircle,
  RefreshCw,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  useRef,
  useState,
} from "react";
import {
  preventFocusLoss,
} from "../editor/images.js";
import {
  useAiSettings,
} from "../hooks/useAiSettings.js";
import {
  formatKeyboardShortcutLabel,
} from "../model/keyboardShortcuts.js";
import {
  accountLine,
  connectionName,
  describeWindow,
  formatTokens,
  isConnectionReady,
  modelLabel,
  pickerGroups,
  tokenMonths,
} from "../model/ai.js";
import {
  DropdownMenuOption,
  FloatingDropdownMenu,
} from "./FloatingDropdownMenu.jsx";
import {
  Segmented,
  SettingRow,
  SettingsGroup,
  Switch,
} from "./settingsControls.jsx";

// Settings › AI (docs/ai.md): one switch, one model picker across every connection ready to use,
// then the ways to reach each model family, each set up on its own row, and the plans' usage.
// Ported from TablePeek's Settings › AI; the settings live in the main process, keys included.

const CONNECTION_ICONS = {
  signin: MessageCircle,
  key: KeyRound,
  local: Cpu,
};

const CONNECTION_TONES = {
  gpt: "tabs",
  claude: "pin",
  gemini: "palette",
  local: "sticky",
};

function ActionButton({ Icon, children, primary = false, ...props }) {
  return (
    <button
      type="button"
      className={`preference-data-button${primary ? " is-primary" : ""}`}
      onMouseDown={preventFocusLoss}
      {...props}
    >
      {Icon && <Icon size={13} aria-hidden="true" />}
      {children}
    </button>
  );
}

function ExternalLinkButton({ href, children }) {
  return (
    <a className="preference-data-button" href={href} target="_blank" rel="noreferrer">
      <ExternalLink size={13} aria-hidden="true" />
      {children}
    </a>
  );
}

// ● Connected, ○ Sign-in needed, ◌ Waiting…: the dot carries the state, the words say it.
function StateBadge({ tone, children }) {
  return (
    <span className="ai-state" data-tone={tone}>
      <span className="ai-state-dot" aria-hidden="true" />
      {children}
    </span>
  );
}

function ConnectionRow({ connection, family, state, detail = null, error = null, children }) {
  const Icon = CONNECTION_ICONS[connection.kind];
  return (
    <div className="settings-row ai-connection-row" data-setting-id={`ai-${connection.id}`}>
      <div className="ai-connection-head">
        <span className="sync-row-icon" data-tone={CONNECTION_TONES[family.id]} aria-hidden="true">
          <Icon size={16} />
        </span>
        <div className="settings-row-text">
          <div className="settings-row-title">
            <span>{connection.label}</span>
            {state}
          </div>
          {detail && <div className="settings-row-description">{detail}</div>}
        </div>
        <div className="settings-row-control ai-connection-actions">{children}</div>
      </div>
      {error && <div className="ai-connection-error" role="alert">{error.message}</div>}
    </div>
  );
}

function ChatGptRow({ connection, family, ai }) {
  const provider = ai.status.providers.chatgpt;
  const busy = ai.busy.chatgpt;
  let state;
  let detail;
  let actions;
  if (provider.loginPending) {
    state = <StateBadge tone="wait">Waiting for your browser…</StateBadge>;
    detail = "Allow NotePane in the ChatGPT tab that opened, then come back.";
    actions = <ActionButton onClick={() => void ai.actions.chatgptCancel()}>Cancel</ActionButton>;
  } else if (provider.signedIn) {
    state = <StateBadge tone="on">Connected</StateBadge>;
    detail = accountLine(provider.account) || "Uses your ChatGPT plan.";
    actions = (
      <>
        <ActionButton Icon={LogIn} disabled={busy} onClick={() => void ai.actions.chatgptLogin(true)}>
          Use another account
        </ActionButton>
        <ActionButton Icon={LogOut} disabled={busy} onClick={() => void ai.actions.chatgptLogout()}>
          Sign out
        </ActionButton>
      </>
    );
  } else {
    state = <StateBadge tone="off">Sign-in needed</StateBadge>;
    detail = "Requests use your ChatGPT Go, Plus or Pro plan.";
    actions = (
      <ActionButton Icon={LogIn} primary disabled={busy} onClick={() => void ai.actions.chatgptLogin(false)}>
        Continue with ChatGPT
      </ActionButton>
    );
  }
  const error = ai.errors.chatgpt ?? (provider.lastError ? { message: provider.lastError } : null);
  return (
    <ConnectionRow connection={connection} family={family} state={state} detail={detail} error={error}>
      {actions}
    </ConnectionRow>
  );
}

function KeyRow({ connection, family, ai }) {
  const provider = ai.status.providers[connection.id];
  const [draft, setDraft] = useState("");
  const [replacing, setReplacing] = useState(false);
  const busy = ai.busy[connection.id];
  const save = async () => {
    if (await ai.actions.saveKey(connection.id, draft)) {
      setDraft("");
      setReplacing(false);
    }
  };
  const showInput = !provider.hasKey || replacing;
  const familyName = family.label.split(" · ")[0];
  return (
    <ConnectionRow
      connection={connection}
      family={family}
      state={provider.hasKey
        ? <StateBadge tone="on">Key saved</StateBadge>
        : <StateBadge tone="off">No key</StateBadge>}
      detail={provider.hasKey
        ? `Kept on this computer only. Requests are billed to your ${familyName} account.`
        : `Paste a key from your ${familyName} account. NotePane checks it with the provider before saving it.`}
      error={ai.errors[connection.id]}
    >
      {showInput ? (
        <>
          <input
            type="password"
            className="ai-key-input"
            aria-label={`${familyName} API key`}
            placeholder="API key"
            spellCheck={false}
            autoComplete="off"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && draft.trim()) {
                event.preventDefault();
                void save();
              } else if (event.key === "Escape" && replacing) {
                setReplacing(false);
                setDraft("");
              }
            }}
          />
          <ActionButton primary disabled={busy || !draft.trim()} onClick={() => void save()}>
            {busy ? "Checking…" : "Save"}
          </ActionButton>
          {!provider.hasKey && connection.keyUrl && (
            <ExternalLinkButton href={connection.keyUrl}>Get a key</ExternalLinkButton>
          )}
        </>
      ) : (
        <>
          <ActionButton Icon={KeyRound} disabled={busy} onClick={() => setReplacing(true)}>Replace key</ActionButton>
          <ActionButton
            Icon={Trash2}
            aria-label={`Delete ${familyName} API key`}
            disabled={busy}
            onClick={() => void ai.actions.deleteKey(connection.id)}
          />
        </>
      )}
    </ConnectionRow>
  );
}

function LocalRow({ connection, family, ai }) {
  const provider = ai.status.providers[connection.id];
  const listed = ai.models[connection.id];
  const [draft, setDraft] = useState(null);
  const address = draft ?? provider.url;
  const commit = () => {
    if (draft === null) {
      return;
    }
    const next = draft.trim().replace(/\/+$/, "");
    setDraft(null);
    if (next !== provider.url) {
      void ai.actions.configure({ urls: { [connection.id]: next === provider.defaultUrl ? "" : next } });
    }
  };
  const state = listed?.state === "ok"
    ? <StateBadge tone="on">{`Running · ${listed.models.length} ${listed.models.length === 1 ? "model" : "models"}`}</StateBadge>
    : listed?.state === "loading"
      ? <StateBadge tone="wait">Checking…</StateBadge>
      : <StateBadge tone="off">Not running</StateBadge>;
  return (
    <ConnectionRow
      connection={connection}
      family={family}
      state={state}
      detail={listed?.state === "ok"
        ? "Runs on this computer; nothing leaves it."
        : `Start ${connection.label}, then check again.`}
    >
      <input
        type="text"
        className="ai-url-input"
        aria-label={`${connection.label} address`}
        spellCheck={false}
        value={address}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          } else if (event.key === "Escape") {
            setDraft(null);
          }
        }}
      />
      <ActionButton
        Icon={RefreshCw}
        aria-label={`Check ${connection.label} again`}
        disabled={listed?.state === "loading"}
        onClick={() => void ai.actions.reloadModels(connection.id)}
      />
    </ConnectionRow>
  );
}

const ROWS = {
  signin: ChatGptRow,
  key: KeyRow,
  local: LocalRow,
};

// One picker for every ready connection's models: type to filter, or use a model that is not
// listed as typed.
function ModelPicker({ ai }) {
  const anchorRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const { status, models } = ai;
  const { groups, custom } = pickerGroups(status, models, query);
  const pick = status.model;
  const anyReady = status.connections.some((connection) => isConnectionReady(status, models, connection.id));
  const choose = (provider, model) => {
    setOpen(false);
    setQuery("");
    void ai.actions.configure({ model: { provider, model } });
  };
  return (
    <div className="ai-model-picker" ref={anchorRef}>
      <input
        type="text"
        className="ai-model-input"
        role="combobox"
        aria-label="Model"
        aria-expanded={open ? "true" : "false"}
        aria-haspopup="listbox"
        spellCheck={false}
        placeholder={anyReady ? "Pick a model" : "Connect a provider below first"}
        disabled={!anyReady}
        value={open ? query : modelLabel(status, pick, models)}
        onFocus={() => setOpen(true)}
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            const first = groups[0]?.models[0];
            if (first) {
              choose(groups[0].provider, first.id);
            } else if (custom[0]) {
              choose(custom[0].provider, custom[0].model);
            }
            event.currentTarget.blur();
          } else if (event.key === "Escape") {
            setOpen(false);
            setQuery("");
            event.currentTarget.blur();
          }
        }}
      />
      <ChevronDown className="ai-model-chevron" size={14} aria-hidden="true" />
      <FloatingDropdownMenu
        anchorRef={anchorRef}
        ariaLabel="Models"
        className="ai-model-menu"
        isOpen={open && anyReady}
        maxHeight={300}
        maxWidth={380}
        minWidth={260}
        preferredWidth={340}
        onRequestClose={() => {
          setOpen(false);
          setQuery("");
        }}
      >
        {groups.map((group) => (
          <div key={group.provider} className="ai-model-group" role="group" aria-label={group.label}>
            <div className="ai-model-group-label">{group.label}</div>
            {group.models.map((model) => (
              <DropdownMenuOption
                key={model.id}
                selected={pick?.provider === group.provider && pick?.model === model.id}
                meta={model.name.toLowerCase() !== model.id.toLowerCase() ? model.id : null}
                onClick={() => choose(group.provider, model.id)}
              >
                {model.name}
              </DropdownMenuOption>
            ))}
          </div>
        ))}
        {custom.map((entry) => (
          <DropdownMenuOption key={`custom-${entry.provider}`} onClick={() => choose(entry.provider, entry.model)}>
            {`Use “${entry.model}” · ${entry.label}`}
          </DropdownMenuOption>
        ))}
        {groups.length === 0 && custom.length === 0 && (
          <div className="ai-model-empty">Type a model name to use one that isn't listed</div>
        )}
      </FloatingDropdownMenu>
    </div>
  );
}

// The picked model's connection's reasoning effort; hidden for connections that take none.
function EffortRow({ ai }) {
  const { status } = ai;
  const provider = status.model?.provider;
  const connection = status.connections.find((entry) => entry.id === provider);
  if (!connection?.efforts?.length) {
    return null;
  }
  return (
    <SettingRow
      id="ai-effort"
      title="Reasoning effort"
      description="How long the model thinks before it answers. Higher takes longer and uses more tokens."
    >
      <Segmented
        label="Reasoning effort"
        value={status.effort?.[provider] ?? connection.defaultEffort}
        options={connection.efforts.map((value) => ({ value, label: value[0].toUpperCase() + value.slice(1) }))}
        onChange={(value) => void ai.actions.configure({ effort: { provider, value } })}
      />
    </SettingRow>
  );
}

// The ChatGPT plan's limits, as its last answer reported them.
function UsageRows({ ai }) {
  const entry = ai.usage.chatgpt;
  if (!entry || entry.error || !ai.status.providers.chatgpt?.ready) {
    return null;
  }
  const windows = entry.windows ?? [];
  return (
    <SettingsGroup label="Usage">
      <div className="settings-row ai-usage-row" data-setting-id="ai-usage-chatgpt">
        <div className="settings-row-text">
          <div className="settings-row-title"><span>{connectionName(ai.status, "chatgpt")}</span></div>
          {windows.length === 0 ? (
            <div className="settings-row-description">Shows after the first answer.</div>
          ) : (
            windows.map((window) => {
              const { text, used, tone } = describeWindow(window);
              return (
                <div key={window.kind} className="ai-usage-window">
                  <span className="ai-usage-bar" data-tone={tone} style={{ "--ai-usage": `${used}%` }} aria-hidden="true" />
                  <span className="settings-row-description">{text}</span>
                </div>
              );
            })
          )}
        </div>
      </div>
    </SettingsGroup>
  );
}

// The tokens AI requests from this computer took, by month and model, as providers reported them.
function TokenRows({ status }) {
  const months = tokenMonths(status.tokens);
  if (months.length === 0) {
    return null;
  }
  const plural = (count) => `${count.toLocaleString("en-US")} ${count === 1 ? "request" : "requests"}`;
  return (
    <SettingsGroup label="Tokens used" note="Counted on this computer from what each provider reports. Your provider's own page is the bill.">
      {months.map((entry) => (
        <div key={entry.month} className="settings-row ai-tokens-row" data-setting-id={`ai-tokens-${entry.month}`}>
          <div className="settings-row-text">
            <div className="settings-row-title">
              <span>{entry.label}</span>
            </div>
            {entry.rows.map((row) => (
              <div key={`${row.provider}/${row.model}`} className="settings-row-description ai-tokens-model">
                <span>{`${row.model} · ${connectionName(status, row.provider)}`}</span>
                <span>{`${formatTokens(row)} · ${plural(row.requests)}`}</span>
              </div>
            ))}
          </div>
          <div className="settings-row-control ai-tokens-total">{formatTokens(entry.total)}</div>
        </div>
      ))}
    </SettingsGroup>
  );
}

// Where AI shows up once it is on (docs/ai.md, "Commands", "AI chat"), with the user's own shortcuts.
function HowToUse({ shortcut, chatShortcut }) {
  const ways = [
    {
      id: "chat",
      title: "Chat about your notes",
      description: "Opens the AI chat beside the note. It reads this note and the notes or folders you add with @, and proposes changes as cards you apply or not.",
      key: formatKeyboardShortcutLabel(chatShortcut),
    },
    {
      id: "shortcut",
      title: "Ask AI in a note",
      description: "Opens the AI box at the cursor: type what you want done, or pick summarize, polish, continue writing or pull out to-dos.",
      key: formatKeyboardShortcutLabel(shortcut),
    },
    {
      id: "toolbar",
      title: "Select text, then Ask AI",
      description: "At the top of the toolbar over a selection. Polish then rewrites just what you selected.",
      key: <><Sparkles size={11} aria-hidden="true" /> Ask AI</>,
    },
    {
      id: "slash",
      title: "Type /ai on a line",
      description: "Continue writing, summarize the note or pull out to-dos from the slash menu.",
      key: "/ai",
    },
    {
      id: "organize",
      title: "Organize notes",
      description: "Folders, tags, notes to combine and Trash moves, for all your notes or one folder (right-click it), with a request of your own if you like. Last in the AI box, or AI: Organize notes in the command palette.",
      key: null,
    },
  ];
  return (
    <SettingsGroup label="How to use" note="Nothing goes into a note until you press Insert or Apply, and one undo takes it out again.">
      {ways.map((way) => (
        <div key={way.id} className="settings-row ai-how-row" data-setting-id={`ai-how-${way.id}`}>
          <div className="settings-row-text">
            <div className="settings-row-title"><span>{way.title}</span></div>
            <div className="settings-row-description">{way.description}</div>
          </div>
          {way.key && <div className="settings-row-control"><kbd className="ai-how-key">{way.key}</kbd></div>}
        </div>
      ))}
    </SettingsGroup>
  );
}

// `shortcut`: the AI box's shortcut, or "" when it is turned off in Keyboard settings.
// `chatShortcut`: the AI chat's, likewise.
export function AiPreferencesPage({ shortcut = "", chatShortcut = "" }) {
  const ai = useAiSettings();
  if (!ai.available || !ai.status) {
    return null;
  }
  const { status } = ai;
  return (
    <>
      <SettingsGroup
        description="Summarize, polish, continue and pull out to-dos with your own model."
        note="Requests go from this computer straight to the provider you pick, with the text you asked about. Keys and sign-ins stay on this computer."
      >
        <SettingRow
          id="aiEnabled"
          title="Use AI"
          description="Off: nothing is sent anywhere and no AI command shows in your notes."
          changed={status.enabled}
          onReset={() => void ai.actions.configure({ enabled: false })}
        >
          <Switch
            label="Use AI"
            checked={status.enabled}
            onChange={(enabled) => void ai.actions.configure({ enabled })}
          />
        </SettingRow>
        <SettingRow id="aiModel" title="Model" description="Any model of a connection below that is ready." wide>
          <ModelPicker ai={ai} />
        </SettingRow>
        <EffortRow ai={ai} />
        {ai.errors.page && <div className="ai-connection-error" role="alert">{ai.errors.page.message}</div>}
      </SettingsGroup>
      <HowToUse shortcut={shortcut} chatShortcut={chatShortcut} />
      <UsageRows ai={ai} />
      <TokenRows status={status} />
      {status.families.map((family) => {
        const connections = status.connections.filter((connection) => connection.family === family.id);
        return (
          <SettingsGroup
            key={family.id}
            label={family.label}
            note={family.id === "gemini"
              ? <>Google may use free-tier requests to improve its models. <a href={connections[0]?.termsUrl} target="_blank" rel="noreferrer">Free tier terms</a></>
              : null}
          >
            {connections.map((connection) => {
              const Row = ROWS[connection.kind];
              return <Row key={connection.id} connection={connection} family={family} ai={ai} />;
            })}
          </SettingsGroup>
        );
      })}
    </>
  );
}

export const AI_PAGE_ICON = Sparkles;
