import { Check, Copy } from "lucide-react";
import { cloneElement, useCallback, useEffect, useMemo, useState } from "react";
import { preventFocusLoss } from "../editor/images.js";

// Markdown read lightly, for AI chat answers and release notes: headings, lists and checkboxes,
// quotes, code, tables, and bold, italic, code and links inside a line. Links show as text, not
// as something to follow. Styled by the `ai-chat-md-*` rules of src/styles/ai-chat.css.

// How long Copy says Copied.
const COPIED_MS = 1500;

const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*|__[^_\n]+__)|(\*[^*\s\n][^*\n]*\*|_[^_\s\n][^_\n]*_)|(\[[^\]\n]+\]\([^)\s]+\))/g;

function Inline({ text }) {
  const parts = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    if (match.index > last) {
      parts.push(text.slice(last, match.index));
    }
    const [token] = match;
    const key = parts.length;
    if (match[1]) {
      parts.push(<code key={key}>{token.slice(1, -1)}</code>);
    } else if (match[2]) {
      parts.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (match[3]) {
      parts.push(<em key={key}>{token.slice(1, -1)}</em>);
    } else {
      const link = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      parts.push(<span key={key} className="ai-chat-md-link" title={link[2]}>{link[1]}</span>);
    }
    last = match.index + token.length;
  }
  if (last < text.length) {
    parts.push(text.slice(last));
  }
  return parts;
}

// `copied` is true for a moment after `copy()`.
export function useCopied() {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) {
      return undefined;
    }
    const timer = window.setTimeout(() => setCopied(false), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = useCallback((text) => {
    void navigator.clipboard?.writeText(text);
    setCopied(true);
  }, []);
  return [copied, copy];
}

// A code block, with a button that copies it.
function CodeBlock({ code }) {
  const [copied, copy] = useCopied();
  return (
    <div className="ai-chat-md-code-wrap">
      <pre className="ai-chat-md-code"><code>{code}</code></pre>
      <button
        type="button"
        className="ai-chat-md-code-copy"
        aria-label="Copy code"
        onMouseDown={preventFocusLoss}
        onClick={() => copy(code)}
      >
        {copied ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
      </button>
    </div>
  );
}

const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const cells = (line) => line.trim().replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim());

function markdownBlocks(text) {
  const lines = text.split("\n");
  const blocks = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const key = blocks.length;
    const fence = line.match(/^\s*```/);
    if (fence) {
      const code = [];
      index += 1;
      while (index < lines.length && !/^\s*```/.test(lines[index])) {
        code.push(lines[index]);
        index += 1;
      }
      blocks.push(<CodeBlock key={key} code={code.join("\n")} />);
      continue;
    }
    if (line.includes("|") && TABLE_RULE.test(lines[index + 1] ?? "")) {
      const head = cells(line);
      const rows = [];
      index += 2;
      while (index < lines.length && lines[index].includes("|")) {
        rows.push(cells(lines[index]));
        index += 1;
      }
      index -= 1;
      blocks.push(
        <div key={key} className="ai-chat-md-table">
          <table>
            <thead><tr>{head.map((cell, cellIndex) => <th key={cellIndex}><Inline text={cell} /></th>)}</tr></thead>
            <tbody>{rows.map((row, rowIndex) => (
              <tr key={rowIndex}>{head.map((_, cellIndex) => <td key={cellIndex}><Inline text={row[cellIndex] ?? ""} /></td>)}</tr>
            ))}</tbody>
          </table>
        </div>,
      );
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      blocks.push(<div key={key} className={`ai-chat-md-heading is-h${Math.min(heading[1].length, 3)}`}><Inline text={heading[2]} /></div>);
      continue;
    }
    if (/^\s*([-*_])\s*\1\s*\1[\s\1]*$/.test(line)) {
      blocks.push(<hr key={key} className="ai-chat-md-rule" />);
      continue;
    }
    const indent = Math.min(Math.floor((line.match(/^\s*/)[0].length) / 2), 4);
    const todo = line.match(/^\s*[-*+]\s+\[([ xX]?)\]\s*(.*)$/);
    if (todo) {
      const done = todo[1].toLowerCase() === "x";
      blocks.push(
        <div key={key} className="ai-chat-md-item is-todo" data-done={done ? "true" : undefined} style={{ "--md-indent": indent }}>
          <span className="ai-chat-md-check" aria-hidden="true">{done && <Check size={10} />}</span>
          <span><Inline text={todo[2]} /></span>
        </div>,
      );
      continue;
    }
    const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
    if (bullet) {
      // In a span, so a bold start stays in the line rather than becoming a column of its own.
      blocks.push(<div key={key} className="ai-chat-md-item is-bullet" style={{ "--md-indent": indent }}><span><Inline text={bullet[1]} /></span></div>);
      continue;
    }
    const numbered = line.match(/^\s*(\d+)[.)]\s+(.*)$/);
    if (numbered) {
      blocks.push(
        <div key={key} className="ai-chat-md-item is-numbered" style={{ "--md-indent": indent }}>
          <span className="ai-chat-md-number">{`${numbered[1]}.`}</span>
          <span><Inline text={numbered[2]} /></span>
        </div>,
      );
      continue;
    }
    const quote = line.match(/^\s*>\s?(.*)$/);
    if (quote) {
      blocks.push(<div key={key} className="ai-chat-md-quote"><Inline text={quote[1]} /></div>);
      continue;
    }
    if (!line.trim()) {
      blocks.push(<div key={key} className="ai-chat-md-gap" />);
      continue;
    }
    blocks.push(<p key={key} className="ai-chat-md-p"><Inline text={line} /></p>);
  }
  return blocks;
}

const CARET = <span className="ai-box-caret" aria-hidden="true" />;
// Blocks that end in a line of text, where the caret goes right after the last word.
const TEXT_BLOCK = /\bai-chat-md-(p|heading|item|quote)\b/;

// `streaming`: an answer still coming in, with the caret after its last word.
export function ChatMarkdown({ text, streaming = false }) {
  const blocks = useMemo(() => markdownBlocks(text), [text]);
  const last = blocks.at(-1);
  const caretInLast = streaming && last && TEXT_BLOCK.test(last.props.className ?? "");
  return (
    <div className="ai-chat-md">
      {caretInLast ? [...blocks.slice(0, -1), cloneElement(last, undefined, last.props.children, CARET)] : blocks}
      {streaming && !caretInLast && CARET}
    </div>
  );
}
