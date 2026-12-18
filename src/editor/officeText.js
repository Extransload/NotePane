// The text of a Word, Excel or PowerPoint file (.docx, .xlsx, .pptx), for AI chat
// (src/editor/aiImages.js). Each is a ZIP archive of XML parts; the archive is read here with the
// browser's own DecompressionStream, so no library is needed.

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

export const OFFICE_EXTENSIONS = /\.(docx|xlsx|pptx)$/i;

export const OFFICE_TYPES = {
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
};

// The archive's entries: name -> { method, offset, size }, from its central directory.
function zipEntries(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  // The end record sits in the last 22 bytes, or before a comment of up to 64 KB.
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at -= 1) {
    if (view.getUint32(at, true) === EOCD_SIGNATURE) {
      end = at;
      break;
    }
  }
  if (end < 0) {
    throw new Error("Not a ZIP archive");
  }
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const decoder = new TextDecoder();
  const entries = new Map();
  for (let index = 0; index < count && view.getUint32(at, true) === CENTRAL_SIGNATURE; index += 1) {
    const nameLength = view.getUint16(at + 28, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    entries.set(name, {
      method: view.getUint16(at + 10, true),
      size: view.getUint32(at + 20, true),
      offset: view.getUint32(at + 42, true),
    });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return entries;
}

async function readEntry(bytes, entry) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(entry.offset, true) !== LOCAL_SIGNATURE) {
    throw new Error("Broken ZIP entry");
  }
  const start = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true);
  const data = bytes.subarray(start, start + entry.size);
  if (entry.method === 0) {
    return new TextDecoder().decode(data);
  }
  if (entry.method !== 8) {
    throw new Error(`Unsupported ZIP compression ${entry.method}`);
  }
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Response(stream).text();
}

function parseXml(text) {
  return new DOMParser().parseFromString(text, "application/xml");
}

// Every element named `name` (with its prefix, as `w:p`) under `root`.
const all = (root, name) => [...root.getElementsByTagName(name)];

// `ppt/slides/slide12.xml` sorts after `slide2.xml`.
const byNumber = (a, b) => Number(a.match(/(\d+)\.xml$/)?.[1] ?? 0) - Number(b.match(/(\d+)\.xml$/)?.[1] ?? 0);

function wordText(document) {
  return all(document, "w:p").map((paragraph) => {
    let line = "";
    for (const node of all(paragraph, "*")) {
      if (node.tagName === "w:t") {
        line += node.textContent;
      } else if (node.tagName === "w:tab") {
        line += "\t";
      } else if (node.tagName === "w:br") {
        line += "\n";
      }
    }
    return line;
  }).join("\n");
}

async function docx(bytes, entries) {
  const main = entries.get("word/document.xml");
  if (!main) {
    throw new Error("No document.xml");
  }
  return wordText(parseXml(await readEntry(bytes, main)));
}

async function xlsx(bytes, entries) {
  const shared = entries.has("xl/sharedStrings.xml")
    ? all(parseXml(await readEntry(bytes, entries.get("xl/sharedStrings.xml"))), "si")
      .map((item) => all(item, "t").map((text) => text.textContent).join(""))
    : [];
  const names = entries.has("xl/workbook.xml")
    ? all(parseXml(await readEntry(bytes, entries.get("xl/workbook.xml"))), "sheet").map((sheet) => sheet.getAttribute("name"))
    : [];
  const sheets = [...entries.keys()].filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name)).sort(byNumber);
  const parts = [];
  for (const [index, name] of sheets.entries()) {
    const rows = all(parseXml(await readEntry(bytes, entries.get(name))), "row").map((row) => all(row, "c").map((cell) => {
      const type = cell.getAttribute("t");
      if (type === "inlineStr") {
        return all(cell, "t").map((text) => text.textContent).join("");
      }
      const value = cell.getElementsByTagName("v")[0]?.textContent ?? "";
      return type === "s" ? shared[Number(value)] ?? "" : value;
    }).join("\t")).filter((row) => row.trim());
    parts.push(`Sheet ${names[index] ?? index + 1}\n${rows.join("\n")}`);
  }
  return parts.join("\n\n");
}

async function pptx(bytes, entries) {
  const slides = [...entries.keys()].filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name)).sort(byNumber);
  const parts = [];
  for (const [index, name] of slides.entries()) {
    const lines = all(parseXml(await readEntry(bytes, entries.get(name))), "a:p")
      .map((paragraph) => all(paragraph, "a:t").map((text) => text.textContent).join(""))
      .filter((line) => line.trim());
    parts.push(`Slide ${index + 1}\n${lines.join("\n")}`);
  }
  return parts.join("\n\n");
}

/** The readable text of an Office file's bytes; `kind` is "docx", "xlsx" or "pptx". */
export async function officeText(blob, kind) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const entries = zipEntries(bytes);
  const read = { docx, xlsx, pptx }[kind];
  return read(bytes, entries);
}
