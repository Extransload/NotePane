// Pictures and files for AI chat (docs/ai.md, "AI chat"): what a note holds, or a pasted picture,
// read and made ready to send. A picture is scaled down so its longer side is at most 1568 px,
// the size the providers read best, and sent as JPEG (PNG for a picture with see-through parts,
// which JPEG would turn black). A file is sent as its text (text, HTML, data and code files, and
// Word, Excel and PowerPoint files) or as a document (PDF). NotePane's own files are read here; a
// file on the web is fetched by the main process, since the site's CORS rules would stop a fetch
// from this page.

import { electronApi } from "../constants.js";
import { originalImageUrl } from "./images.js";
import { OFFICE_EXTENSIONS, OFFICE_TYPES, officeText } from "./officeText.js";

const MAX_SIDE = 1568;
const JPEG_QUALITY = 0.88;
// A file's text past this many characters is cut, with a line saying so.
const TEXT_LIMIT = 100000;
// The largest PDF sent; providers refuse larger ones.
const PDF_LIMIT = 20 * 1024 * 1024;

const TEXT_EXTENSIONS = /\.(txt|md|markdown|csv|tsv|json|jsonl|xml|html?|xhtml|css|js|jsx|ts|tsx|mjs|cjs|py|rb|go|rs|java|kt|swift|c|h|cpp|hpp|cs|php|sh|zsh|sql|ya?ml|toml|ini|cfg|conf|log|tex|rtf|srt|vtt|svg)$/i;

function hasTransparency(context, width, height) {
  const { data } = context.getImageData(0, 0, width, height);
  for (let index = 3; index < data.length; index += 4 * 16) {
    if (data[index] < 250) {
      return true;
    }
  }
  return false;
}

function base64Of(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

// The bytes at `url`: NotePane's own file or a data: URL read here, a web address through main.
async function fetchBlob(url) {
  if (/^https?:\/\//i.test(url)) {
    const result = await electronApi?.ai?.fetchFile?.(url);
    if (!result?.ok) {
      throw new Error(result?.error?.message ?? "Could not fetch the file");
    }
    const bytes = Uint8Array.from(atob(result.value.data), (char) => char.charCodeAt(0));
    return new Blob([bytes], { type: result.value.mediaType });
  }
  return (await fetch(originalImageUrl(url))).blob();
}

/**
 * `source`: a picture's URL (notepane-asset://, data: or the web) or a pasted File. Returns
 * { mediaType, data (base64), width, height, preview (a small data URL to show) }, or null when
 * it cannot be read.
 */
export async function loadImageForAi(source) {
  try {
    const blob = source instanceof Blob ? source : await fetchBlob(source);
    const bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    context.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    const mediaType = hasTransparency(context, width, height) ? "image/png" : "image/jpeg";
    const encoded = await canvas.convertToBlob({ type: mediaType, quality: JPEG_QUALITY });
    const previewScale = Math.min(1, 96 / Math.max(width, height));
    const small = new OffscreenCanvas(Math.max(1, Math.round(width * previewScale)), Math.max(1, Math.round(height * previewScale)));
    small.getContext("2d").drawImage(canvas, 0, 0, small.width, small.height);
    const preview = `data:image/png;base64,${await base64Of(await small.convertToBlob({ type: "image/png" }))}`;
    return { mediaType, data: await base64Of(encoded), width, height, preview };
  } catch (error) {
    console.error("[NotePane] AI picture:", error);
    return null;
  }
}

const cutText = (text) => ({
  kind: "text",
  text: text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT)}\n[cut: ${text.length - TEXT_LIMIT} more characters]` : text,
});

// An HTML file's readable text: what a browser would show, without scripts and styles.
function htmlText(html) {
  const document = new DOMParser().parseFromString(html, "text/html");
  document.querySelectorAll("script, style, noscript, template").forEach((element) => element.remove());
  // A parsed document is not laid out, so its text has no line breaks of its own: blocks and
  // table cells get them here, or words from two paragraphs would run together.
  document.querySelectorAll("br").forEach((element) => element.replaceWith("\n"));
  document.querySelectorAll("p, div, li, tr, h1, h2, h3, h4, h5, h6, section, article, header, footer, blockquote, pre, table, dt, dd")
    .forEach((element) => element.after("\n"));
  document.querySelectorAll("td, th").forEach((element) => element.after("\t"));
  const title = document.title.trim();
  const body = (document.body?.textContent ?? "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return title ? `${title}\n\n${body}` : body;
}

/**
 * An attached file, ready to send: { kind: "text", text } for a file that reads as text (an HTML
 * file as what it shows), { kind: "pdf", mediaType, data } for a PDF, { kind: "image", … } for a
 * picture, or { kind: "unreadable", reason }.
 */
export async function loadFileForAi(url, name = "") {
  try {
    const blob = await fetchBlob(url);
    const type = blob.type.toLowerCase();
    const label = name || url;
    if (type.startsWith("image/") || /\.(png|jpe?g|gif|webp|bmp|heic|avif)$/i.test(label)) {
      const picture = await loadImageForAi(blob);
      return picture ? { kind: "image", ...picture } : { kind: "unreadable", reason: "the picture could not be read" };
    }
    if (type === "application/pdf" || /\.pdf$/i.test(label)) {
      return blob.size > PDF_LIMIT
        ? { kind: "unreadable", reason: "the PDF is larger than 20 MB" }
        : { kind: "pdf", mediaType: "application/pdf", data: await base64Of(blob) };
    }
    const office = OFFICE_TYPES[type] ?? label.match(OFFICE_EXTENSIONS)?.[1]?.toLowerCase();
    if (office) {
      return cutText(await officeText(blob, office));
    }
    if (type.startsWith("text/") || /json|xml|javascript|csv|yaml|sql/.test(type) || TEXT_EXTENSIONS.test(label)) {
      const raw = await blob.text();
      return cutText(/html/.test(type) || /\.x?html?$/i.test(label) ? htmlText(raw) : raw);
    }
    if (type.startsWith("video/") || type.startsWith("audio/")) {
      return { kind: "unreadable", reason: `the connected models cannot take ${type.startsWith("video/") ? "video" : "sound"}` };
    }
    return { kind: "unreadable", reason: `a ${type || "binary"} file cannot be read as text` };
  } catch (error) {
    console.error("[NotePane] AI file:", error);
    return { kind: "unreadable", reason: "it could not be fetched" };
  }
}
