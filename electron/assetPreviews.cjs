const fs = require("fs");
const path = require("path");
const { writeFileAtomic } = require("./atomicWrite.cjs");
const { readImageSize, readJpegOrientation } = require("./backgroundPicture.cjs");

// A picture in a note is shown at most as wide as the text column, yet the renderer decodes and
// the GPU holds every pixel of the file: three 7680 px photos shown 700 px wide took about 150 MB
// of the renderer. notepane-asset:// answers an image wider than PREVIEW_WIDTH with a copy that
// wide, made once and kept beside the assets, while the file itself stays as it was for saving,
// copying, opening, exporting and cropping; the renderer asks for it with `?original`.

// Device pixels: twice a text column of 1200 CSS pixels, the widest the editor draws a picture.
const PREVIEW_WIDTH = 2400;
const PREVIEW_DIRECTORY = "previews";
const ORIGINAL_QUERY = "original";
// What a copy can be made of. A GIF may move and an SVG has no pixels to spare.
const PREVIEWABLE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/bmp"]);
// Enough of a file for its size and EXIF orientation.
const HEADER_BYTES = 128 * 1024;

// The asset URL a request names, and whether it asks for the file itself.
function readAssetRequest(requestUrl) {
  const queryStart = requestUrl.indexOf("?");
  if (queryStart < 0) {
    return { url: requestUrl, original: false };
  }
  const query = new URLSearchParams(requestUrl.slice(queryStart + 1));
  return { url: requestUrl.slice(0, queryStart), original: query.has(ORIGINAL_QUERY) };
}

function previewPathFor(filePath, mimeType) {
  const base = path.basename(filePath).replace(/\.[^.]+$/, "");
  const extension = mimeType === "image/png" ? "png" : "jpg";
  return path.join(path.dirname(filePath), PREVIEW_DIRECTORY, `${base}-w${PREVIEW_WIDTH}.${extension}`);
}

function readHeader(filePath) {
  const descriptor = fs.openSync(filePath, "r");
  try {
    const buffer = Buffer.alloc(HEADER_BYTES);
    return buffer.subarray(0, fs.readSync(descriptor, buffer, 0, HEADER_BYTES, 0));
  } finally {
    fs.closeSync(descriptor);
  }
}

// The preview notepane-asset:// sends for the asset at `filePath`, `{ buffer, mimeType }`, made on
// the first request; null when the asset itself should go: not a still picture, no wider than
// PREVIEW_WIDTH, or a turned (EXIF) photo, whose copy would lose the turn. A file read is only its
// header unless a preview has to be made.
function readAssetPreview(filePath, mimeType, nativeImage) {
  if (!PREVIEWABLE_TYPES.has(mimeType)) {
    return null;
  }
  const previewType = mimeType === "image/png" ? "image/png" : "image/jpeg";
  const previewPath = previewPathFor(filePath, mimeType);
  if (fs.existsSync(previewPath)) {
    return { buffer: fs.readFileSync(previewPath), mimeType: previewType };
  }
  const header = readHeader(filePath);
  const size = readImageSize(header, mimeType);
  if (
    (size && size.width <= PREVIEW_WIDTH) ||
    (mimeType === "image/jpeg" && readJpegOrientation(header) !== 1)
  ) {
    return null;
  }
  const image = nativeImage.createFromBuffer(fs.readFileSync(filePath));
  if (image.isEmpty() || image.getSize().width <= PREVIEW_WIDTH) {
    return null;
  }
  const { width, height } = image.getSize();
  const resized = image.resize({
    width: PREVIEW_WIDTH,
    height: Math.max(1, Math.round((height * PREVIEW_WIDTH) / width)),
    quality: "best",
  });
  const buffer = previewType === "image/png" ? resized.toPNG() : resized.toJPEG(90);
  fs.mkdirSync(path.dirname(previewPath), { recursive: true });
  writeFileAtomic(previewPath, buffer);
  return { buffer, mimeType: previewType };
}

// Deletes the previews of assets that are gone.
function collectPreviewGarbage(assetsDirectory) {
  const directory = path.join(assetsDirectory, PREVIEW_DIRECTORY);
  if (!fs.existsSync(directory)) {
    return;
  }
  const assetBases = new Set(
    fs.readdirSync(assetsDirectory).map((fileName) => fileName.replace(/\.[^.]+$/, "")),
  );
  for (const fileName of fs.readdirSync(directory)) {
    if (!assetBases.has(fileName.replace(/-w\d+\.[^.]+$/, ""))) {
      fs.unlinkSync(path.join(directory, fileName));
    }
  }
}

module.exports = {
  PREVIEW_WIDTH,
  collectPreviewGarbage,
  readAssetPreview,
  readAssetRequest,
};
