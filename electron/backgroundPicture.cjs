// A window background picture is stored no larger than the largest display shows it. The picture
// covers the window, so pixels beyond the display's own are never seen, but the renderer decodes
// and the GPU holds every one of them: a 7680×4961 photo took about 370 MB of the app's memory,
// where one sized to a 4K display takes about a quarter of that.

// Never below this, so a picture stays sharp on a display added later.
const MIN_BACKGROUND_LONG_EDGE = 2560;

// The longest edge, in device pixels, of the largest of `displays` (Electron's screen displays).
function backgroundLongEdgeLimit(displays) {
  const edges = (displays ?? []).map((display) =>
    Math.round(Math.max(display.size?.width ?? 0, display.size?.height ?? 0) * (display.scaleFactor || 1)));
  return Math.max(MIN_BACKGROUND_LONG_EDGE, ...edges);
}

// The size a `width`×`height` picture is stored at: the same, or scaled down until its longest
// edge is `limit`.
function fitBackgroundSize(width, height, limit) {
  const longEdge = Math.max(width, height);
  if (!(longEdge > limit)) {
    return { width, height };
  }
  const scale = limit / longEdge;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

// A PNG's, JPEG's or WebP's size from its header, without decoding it; null for anything else.
function readImageSize(buffer, mimeType) {
  if (mimeType === "image/png" && buffer.length >= 24) {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  if (mimeType === "image/jpeg") {
    // The first start-of-frame marker (SOF0-SOF15, but not DHT, JPG or DAC) carries the size.
    let offset = 2;
    while (offset + 9 < buffer.length && buffer[offset] === 0xff) {
      const marker = buffer[offset + 1];
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { width: buffer.readUInt16BE(offset + 7), height: buffer.readUInt16BE(offset + 5) };
      }
      offset += 2 + buffer.readUInt16BE(offset + 2);
    }
    return null;
  }
  if (mimeType === "image/webp" && buffer.length >= 30 && buffer.toString("ascii", 12, 16) === "VP8X") {
    return { width: 1 + buffer.readUIntLE(24, 3), height: 1 + buffer.readUIntLE(27, 3) };
  }
  return null;
}

// A JPEG's EXIF orientation (1 when upright or absent). Re-encoding drops EXIF, and the browser
// turns a photo by it, so a turned photo is kept as it is.
function readJpegOrientation(buffer) {
  let offset = 2;
  while (offset + 4 < buffer.length && buffer[offset] === 0xff) {
    const marker = buffer[offset + 1];
    const length = buffer.readUInt16BE(offset + 2);
    if (marker === 0xe1 && buffer.toString("ascii", offset + 4, offset + 8) === "Exif") {
      const tiff = offset + 10;
      const little = buffer.toString("ascii", tiff, tiff + 2) === "II";
      const read16 = (at) => (little ? buffer.readUInt16LE(at) : buffer.readUInt16BE(at));
      const read32 = (at) => (little ? buffer.readUInt32LE(at) : buffer.readUInt32BE(at));
      const ifd = tiff + read32(tiff + 4);
      const count = read16(ifd);
      for (let index = 0; index < count; index += 1) {
        const entry = ifd + 2 + index * 12;
        if (entry + 10 > buffer.length) {
          break;
        }
        if (read16(entry) === 0x0112) {
          return read16(entry + 8);
        }
      }
      return 1;
    }
    if (marker === 0xda) {
      return 1;
    }
    offset += 2 + length;
  }
  return 1;
}

// The picture to store for `buffer`: scaled down when it is larger than `limit`, else as it came.
// A GIF may move and is kept as it is. A PNG stays a PNG (it may be transparent); any other
// picture becomes a JPEG. A picture whose header shows it fits is not decoded at all.
function downscaleBackground(nativeImage, buffer, mimeType, limit) {
  if (mimeType === "image/gif" || (mimeType === "image/jpeg" && readJpegOrientation(buffer) !== 1)) {
    return { buffer, mimeType };
  }
  const header = readImageSize(buffer, mimeType);
  if (header && Math.max(header.width, header.height) <= limit) {
    return { buffer, mimeType };
  }
  const image = nativeImage.createFromBuffer(buffer);
  if (image.isEmpty()) {
    return { buffer, mimeType };
  }
  const { width, height } = image.getSize();
  const fitted = fitBackgroundSize(width, height, limit);
  if (fitted.width === width && fitted.height === height) {
    return { buffer, mimeType };
  }
  const resized = image.resize({ ...fitted, quality: "best" });
  return mimeType === "image/png"
    ? { buffer: resized.toPNG(), mimeType: "image/png" }
    : { buffer: resized.toJPEG(90), mimeType: "image/jpeg" };
}

// Scales down the Look's background pictures stored before pictures were sized on import, in
// place in the Look. The originals are left to the asset clean-up once nothing refers to them.
// Returns whether any picture changed.
function downscaleStoredBackgrounds(store, nativeImage, limit) {
  const preferences = store.getEditorPreferences();
  const background = preferences.look?.background;
  if (!background) {
    return false;
  }
  const replacements = new Map();
  for (const url of new Set([background.picture, ...(background.pictures ?? [])])) {
    const asset = url ? store.assets.read(url) : null;
    if (!asset) {
      continue;
    }
    const fitted = downscaleBackground(nativeImage, asset.buffer, asset.mimeType, limit);
    if (fitted.buffer !== asset.buffer) {
      replacements.set(url, store.assets.put(fitted.buffer, fitted.mimeType));
    }
  }
  if (replacements.size === 0) {
    return false;
  }
  const replace = (url) => replacements.get(url) ?? url;
  store.updateEditorPreferences({
    ...preferences,
    look: {
      ...preferences.look,
      background: {
        ...background,
        picture: replace(background.picture),
        pictures: (background.pictures ?? []).map(replace),
      },
    },
  });
  return true;
}

module.exports = {
  backgroundLongEdgeLimit,
  readJpegOrientation,
  downscaleBackground,
  downscaleStoredBackgrounds,
  fitBackgroundSize,
  readImageSize,
};
