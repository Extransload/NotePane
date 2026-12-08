import {
  DEFAULT_CROP,
  MIN_CROP_SIZE,
  electronApi,
} from "../constants.js";
import {
  clamp,
} from "../utils/values.js";

export function urlsMatch(left, right) {
  if (!left || !right) {
    return false;
  }

  if (left === right) {
    return true;
  }

  try {
    return new URL(left, window.location.href).href === new URL(right, window.location.href).href;
  } catch {
    return false;
  }
}

export function imageFileName(name, url) {
  const fallbackExtension = extensionFromSource(url);
  const sourceName =
    name ||
    (() => {
      try {
        const pathname = new URL(url, window.location.href).pathname;
        return decodeURIComponent(pathname.split("/").filter(Boolean).pop() || "");
      } catch {
        return "";
      }
    })() ||
    `image.${fallbackExtension}`;

  const sanitized = sourceName
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
  return /\.[a-z0-9]{2,5}$/i.test(sanitized)
    ? sanitized
    : `${sanitized || "image"}.${fallbackExtension}`;
}

export function ensurePngName(name) {
  return name.replace(/\.[a-z0-9]{2,5}$/i, "") + ".png";
}

export function extensionFromSource(source) {
  if (/^data:image\/jpeg/i.test(source)) {
    return "jpg";
  }
  if (/^data:image\/gif/i.test(source)) {
    return "gif";
  }
  if (/^data:image\/webp/i.test(source)) {
    return "webp";
  }
  if (/\.(jpe?g)(?:[?#]|$)/i.test(source)) {
    return "jpg";
  }
  if (/\.(gif)(?:[?#]|$)/i.test(source)) {
    return "gif";
  }
  if (/\.(webp)(?:[?#]|$)/i.test(source)) {
    return "webp";
  }
  return "png";
}

export function downloadInBrowser(url, fileName) {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = "noreferrer";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}

export function preventFocusLoss(event) {
  event.preventDefault();
}

// The image and crop box that cropping starts from. A cropped image keeps its original, so cropping
// again can widen the crop. Once the image is replaced, its URL is no longer the crop's result and
// the new image starts uncropped. A crop saved before `croppedUrl` existed starts from the cropped
// image, since there is no telling whether it was replaced since.
export function getCropSource(props = {}) {
  const isCrop = Boolean(props.originalUrl) && props.croppedUrl === props.url;
  return isCrop
    ? { url: props.originalUrl, crop: getStoredImageCrop(props) }
    : { url: props.url, crop: { ...DEFAULT_CROP } };
}

export function getStoredImageCrop(props = {}) {
  const crop = {
    x: props.cropX,
    y: props.cropY,
    width: props.cropWidth,
    height: props.cropHeight,
  };
  return Object.values(crop).every(Number.isFinite)
    ? normalizeCrop(crop)
    : { ...DEFAULT_CROP };
}

export function normalizeCrop(crop = DEFAULT_CROP) {
  const x = clamp(Number(crop.x), 0, 1 - MIN_CROP_SIZE, DEFAULT_CROP.x);
  const y = clamp(Number(crop.y), 0, 1 - MIN_CROP_SIZE, DEFAULT_CROP.y);
  const width = clamp(
    Number(crop.width),
    MIN_CROP_SIZE,
    1 - x,
    DEFAULT_CROP.width,
  );
  const height = clamp(
    Number(crop.height),
    MIN_CROP_SIZE,
    1 - y,
    DEFAULT_CROP.height,
  );
  return { x, y, width, height };
}

export function resizeCrop({ crop, handle }, point) {
  let left = crop.x;
  let top = crop.y;
  let right = crop.x + crop.width;
  let bottom = crop.y + crop.height;

  if (handle.includes("w")) {
    left = clamp(point.x, 0, right - MIN_CROP_SIZE, left);
  }
  if (handle.includes("e")) {
    right = clamp(point.x, left + MIN_CROP_SIZE, 1, right);
  }
  if (handle.includes("n")) {
    top = clamp(point.y, 0, bottom - MIN_CROP_SIZE, top);
  }
  if (handle.includes("s")) {
    bottom = clamp(point.y, top + MIN_CROP_SIZE, 1, bottom);
  }

  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function moveCrop({ crop, point: startPoint }, point) {
  return {
    ...crop,
    x: clamp(point.x - startPoint.x + crop.x, 0, 1 - crop.width, crop.x),
    y: clamp(point.y - startPoint.y + crop.y, 0, 1 - crop.height, crop.y),
  };
}

export function getImagePoint(event, image) {
  if (!image) {
    return null;
  }

  const rect = image.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return null;
  }

  return {
    x: clamp((event.clientX - rect.left) / rect.width, 0, 1, 0),
    y: clamp((event.clientY - rect.top) / rect.height, 0, 1, 0),
  };
}

export async function cropImageToPng(image, crop) {
  await waitForImage(image);

  const sourceWidth = image.naturalWidth;
  const sourceHeight = image.naturalHeight;
  const sx = Math.floor(crop.x * sourceWidth);
  const sy = Math.floor(crop.y * sourceHeight);
  const sw = Math.max(1, Math.floor(crop.width * sourceWidth));
  const sh = Math.max(1, Math.floor(crop.height * sourceHeight));

  const canvas = document.createElement("canvas");
  canvas.width = sw;
  canvas.height = sh;
  const context = canvas.getContext("2d");
  context.drawImage(image, sx, sy, sw, sh, 0, 0, sw, sh);
  return canvas.toDataURL("image/png");
}

// The picture file itself. For a picture wider than the editor shows, notepane-asset:// sends a
// copy that wide (electron/assetPreviews.cjs); cropping cuts from the full picture instead.
export function originalImageUrl(url) {
  return typeof url === "string" && url.startsWith("notepane-asset://") ? `${url}?original` : url;
}

// Loads `url` the way the crop dialog's image does, in full and in CORS mode for the canvas
// export, so the dialog opens with the image already decoded and laid out. WebKit does not reuse
// the editor's non-CORS copy, and an original replaced by its crop is not on the page at all;
// without this the dialog opens with an empty frame and a collapsed selection until it arrives.
export async function preloadCropSource(url) {
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.src = originalImageUrl(url);
  try {
    await image.decode();
  } catch {
    // The dialog still opens; Apply reports the failed load.
  }
}

export function waitForImage(image) {
  if (!image) {
    return Promise.reject(new Error("No image selected."));
  }

  if (image.complete && image.naturalWidth > 0) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    image.addEventListener("load", resolve, { once: true });
    image.addEventListener(
      "error",
      () => reject(new Error("Image could not be loaded for cropping.")),
      { once: true },
    );
  });
}

// In the desktop app uploads become content-addressed asset files. The browser
// preview has no file store, so it keeps data URLs.
export async function uploadFile(file) {
  if (electronApi?.storeAsset) {
    return await electronApi.storeAsset({
      bytes: new Uint8Array(await file.arrayBuffer()),
      mimeType: file.type,
    });
  }
  return await readFileAsDataUrl(file);
}

// BlockNote takes a paste or a drop as files only when it carries none of the text it would rather
// insert.
const TEXT_TRANSFER_TYPES = ["vscode-editor-data", "blocknote/html", "text/markdown", "text/html", "text/plain"];

export function isFileTransfer(dataTransfer) {
  const types = dataTransfer?.types ?? [];
  return types.includes("Files") && !TEXT_TRANSFER_TYPES.some((type) => types.includes(type));
}

// Falls back to the data URL on failure; the main process externalizes any
// data URL left in a note when it is saved.
export async function storeDataUrlAsAsset(dataUrl) {
  if (!electronApi?.storeAsset) {
    return dataUrl;
  }
  try {
    const response = await fetch(dataUrl);
    return await electronApi.storeAsset({
      bytes: new Uint8Array(await response.arrayBuffer()),
      mimeType: response.headers.get("content-type") ?? "application/octet-stream",
    });
  } catch {
    return dataUrl;
  }
}

export function canCopyImageToClipboard() {
  return Boolean(
    electronApi?.copyImage ||
      (typeof navigator !== "undefined" &&
        typeof navigator.clipboard?.write === "function" &&
        typeof ClipboardItem !== "undefined"),
  );
}

// Asset URLs only resolve inside NotePane, so copying an image hands other apps
// the pixels instead of the URL. Electron writes a native image; the browser
// preview uses the async clipboard, which only accepts PNG.
export async function copyImageToClipboard(url) {
  if (electronApi?.copyImage) {
    await electronApi.copyImage({ url });
    return;
  }

  if (!canCopyImageToClipboard()) {
    throw new Error("Image copy is not available here.");
  }

  const response = await fetch(url);
  const blob = await response.blob();
  const pngBlob = blob.type === "image/png" ? blob : await convertImageBlobToPng(blob);
  await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
}

async function convertImageBlobToPng(blob) {
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d").drawImage(bitmap, 0, 0);
  bitmap.close?.();
  return await new Promise((resolve, reject) => {
    canvas.toBlob(
      (pngBlob) => (pngBlob ? resolve(pngBlob) : reject(new Error("Image could not be copied."))),
      "image/png",
    );
  });
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(reader.result));
    reader.addEventListener("error", () => {
      reject(reader.error ?? new Error("Could not read selected file."));
    });
    reader.readAsDataURL(file);
  });
}

// Where a media block's bytes live, which decides what its menu offers: "web" (an address the
// browser opens and can copy), "file" (a linked local file Finder can show), "embedded" (an asset
// or data URL kept with the note), or null when there is no file yet.
export function mediaUrlKind(url) {
  if (typeof url !== "string" || url === "") {
    return null;
  }
  if (/^https?:\/\//i.test(url)) {
    return "web";
  }
  if (url.startsWith("file:")) {
    return "file";
  }
  return "embedded";
}

// The path of a linked local file, as Finder shows it.
export function mediaFilePath(url) {
  try {
    return decodeURIComponent(new URL(url).pathname);
  } catch {
    return "";
  }
}
