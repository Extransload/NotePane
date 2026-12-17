// Pictures for AI chat (docs/ai.md, "AI chat"): a note's picture or a pasted one, read and scaled
// down so its longer side is at most 1568 px, the size the providers read best, and sent as JPEG
// (PNG for a picture with see-through parts, which JPEG would turn black).

import { originalImageUrl } from "./images.js";

const MAX_SIDE = 1568;
const JPEG_QUALITY = 0.88;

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

/**
 * `source`: a picture's URL (notepane-asset:// or data:) or a pasted File. Returns
 * { mediaType, data (base64), width, height, preview (a small data URL to show) }, or null when
 * it cannot be read.
 */
export async function loadImageForAi(source) {
  try {
    const blob = source instanceof Blob ? source : await (await fetch(originalImageUrl(source))).blob();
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
