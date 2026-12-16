// Sensitive information held back from AI requests (docs/ai.md, "Sensitive information"):
// passwords, keys and tokens, private keys, Korean resident registration numbers, card numbers
// and bank account numbers are replaced by markers such as [[hidden-1]] before any text leaves
// the computer. The originals stay in a map on this computer; an answer's markers are put back
// before it is shown or goes into a note, so nothing is lost from the note. Names, e-mail
// addresses and phone numbers are not held back. Apart from React so it can be tested.

export const HIDDEN_KINDS = {
  "private-key": ["private key", "private keys"],
  token: ["API key or token", "API keys or tokens"],
  password: ["password", "passwords"],
  "id-number": ["resident registration number", "resident registration numbers"],
  card: ["card number", "card numbers"],
  account: ["bank account number", "bank account numbers"],
};

// The rule every prompt carries when its text may hold markers.
export const HIDDEN_RULE = "Text written as [[hidden-1]], [[hidden-2]] and so on was kept back for privacy. Keep each such marker exactly as written where it belongs, and never guess or ask what it stands for.";

const MARKER = /\[\[hidden-(\d+)\]\]/g;

// A letter or digit just before a label means it is part of another word.
const NOT_IN_WORD = "(?<![\\p{L}\\p{N}_])";
const VALUE = "([^\\s\"'`,;<>]{3,})";

const PATTERNS = [
  { kind: "private-key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { kind: "token", pattern: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/g },
  { kind: "token", pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/g },
  { kind: "token", pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { kind: "token", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: "token", pattern: /\bAIza[0-9A-Za-z_-]{35}/g },
  { kind: "token", pattern: /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/g },
  { kind: "token", pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  { kind: "token", pattern: /\bBearer\s+([A-Za-z0-9._~+/-]{20,}=*)/g, group: 1 },
  // A labeled value: only the value is held back, the label stays.
  {
    kind: "token",
    pattern: new RegExp(`${NOT_IN_WORD}(?:api[ _-]?key|access[ _-]?token|secret(?:[ _-]?key)?|client[ _-]?secret|token|토큰|시크릿)\\s*[:=：]\\s*${VALUE}`, "giu"),
    group: 1,
  },
  {
    kind: "password",
    pattern: new RegExp(`${NOT_IN_WORD}(?:password|passwd|passcode|pwd|pw|비밀번호|비번|암호|패스워드)\\s*[:=：]\\s*${VALUE}`, "giu"),
    group: 1,
  },
  {
    kind: "id-number",
    pattern: /(?<!\d)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\s?-\s?[1-8]\d{6}(?!\d)/g,
  },
  { kind: "card", pattern: /(?<!\d)[3-6]\d{3}(?:[ -]?\d{4}){2}[ -]?\d{1,7}(?!\d)/g, check: isCardNumber },
  {
    kind: "account",
    pattern: new RegExp(`${NOT_IN_WORD}(?:계좌(?:번호)?|account\\s*(?:no\\.?|number|#))\\s*[:：]?\\s*([0-9][0-9 -]{7,}[0-9])`, "giu"),
    group: 1,
  },
];

// Whether 13 to 19 digits pass the Luhn check, as card numbers do.
function isCardNumber(text) {
  const digits = text.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) {
    return false;
  }
  let sum = 0;
  for (let index = 0; index < digits.length; index += 1) {
    let digit = Number(digits[digits.length - 1 - index]);
    if (index % 2 === 1) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
  }
  return sum % 10 === 0;
}

// One request's (or one Organize run's) held-back values: the same value gets the same marker
// in every text it hides in.
export function createRedaction() {
  return { values: [], byValue: new Map(), kinds: new Map() };
}

function markerFor(state, kind, value) {
  let index = state.byValue.get(value);
  if (index === undefined) {
    state.values.push(value);
    index = state.values.length;
    state.byValue.set(value, index);
    state.kinds.set(kind, (state.kinds.get(kind) ?? 0) + 1);
  }
  return `[[hidden-${index}]]`;
}

// The text with every sensitive value replaced by its marker.
export function redactSensitive(text, state) {
  let result = String(text ?? "");
  for (const { kind, pattern, group, check } of PATTERNS) {
    result = result.replace(pattern, (match, ...rest) => {
      const value = group ? rest[group - 1] : match;
      if (!value || value.startsWith("[[hidden-") || (check && !check(value))) {
        return match;
      }
      return group ? match.replace(value, markerFor(state, kind, value)) : markerFor(state, kind, value);
    });
  }
  return result;
}

// An answer with the markers put back; a marker the model invented stays as written.
export function restoreHidden(text, state) {
  if (!state || state.values.length === 0) {
    return text;
  }
  return String(text ?? "").replace(MARKER, (marker, number) => state.values[Number(number) - 1] ?? marker);
}

// "1 password and 2 API keys or tokens", or "" when nothing was held back.
export function describeHidden(state) {
  const parts = Object.entries(HIDDEN_KINDS).filter(([kind]) => state?.kinds.has(kind)).map(([kind, [one, many]]) => {
    const count = state.kinds.get(kind);
    return `${count} ${count === 1 ? one : many}`;
  });
  if (parts.length <= 1) {
    return parts[0] ?? "";
  }
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}
