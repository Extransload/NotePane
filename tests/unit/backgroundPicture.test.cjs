const test = require("node:test");
const assert = require("node:assert/strict");
const {
  backgroundLongEdgeLimit,
  downscaleBackground,
  downscaleStoredBackgrounds,
  fitBackgroundSize,
  readImageSize,
} = require("../../electron/backgroundPicture.cjs");

// A JPEG header: SOI, an optional APP1 EXIF segment with an orientation, then SOF0 with the size.
function jpegHeader(width, height, orientation) {
  const parts = [Buffer.from([0xff, 0xd8])];
  if (orientation) {
    const tiff = Buffer.alloc(26);
    tiff.write("MM", 0, "ascii");
    tiff.writeUInt16BE(42, 2);
    tiff.writeUInt32BE(8, 4);
    tiff.writeUInt16BE(1, 8);
    tiff.writeUInt16BE(0x0112, 10);
    tiff.writeUInt16BE(3, 12);
    tiff.writeUInt32BE(1, 14);
    tiff.writeUInt16BE(orientation, 18);
    const exif = Buffer.concat([Buffer.from("Exif\0\0", "ascii"), tiff]);
    const app1 = Buffer.alloc(4);
    app1.writeUInt16BE(0xffe1, 0);
    app1.writeUInt16BE(exif.length + 2, 2);
    parts.push(app1, exif);
  }
  const sof = Buffer.alloc(11);
  sof.writeUInt16BE(0xffc0, 0);
  sof.writeUInt16BE(9, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  parts.push(sof, Buffer.alloc(16));
  return Buffer.concat(parts);
}

function pngHeader(width, height) {
  const header = Buffer.alloc(32);
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
}

// Stands in for Electron's nativeImage, recording what it decoded and resized.
function fakeNativeImage(width, height, calls) {
  return {
    createFromBuffer() {
      calls.push("decode");
      return {
        isEmpty: () => false,
        getSize: () => ({ width, height }),
        resize(size) {
          calls.push(`resize ${size.width}x${size.height}`);
          return { toJPEG: () => Buffer.from("small jpeg"), toPNG: () => Buffer.from("small png") };
        },
      };
    },
  };
}

test("the limit is the largest display's longest edge in device pixels, never below 2560", () => {
  assert.equal(backgroundLongEdgeLimit([{ size: { width: 1920, height: 1080 }, scaleFactor: 2 }]), 3840);
  assert.equal(backgroundLongEdgeLimit([
    { size: { width: 1440, height: 900 }, scaleFactor: 2 },
    { size: { width: 2560, height: 1440 }, scaleFactor: 2 },
  ]), 5120);
  assert.equal(backgroundLongEdgeLimit([{ size: { width: 1280, height: 800 }, scaleFactor: 1 }]), 2560);
  assert.equal(backgroundLongEdgeLimit([]), 2560);
});

test("a picture larger than the limit keeps its proportions at the limit", () => {
  assert.deepEqual(fitBackgroundSize(7680, 4961, 3840), { width: 3840, height: 2481 });
  assert.deepEqual(fitBackgroundSize(2000, 6000, 3000), { width: 1000, height: 3000 });
  assert.deepEqual(fitBackgroundSize(3840, 2160, 3840), { width: 3840, height: 2160 });
});

test("reads a PNG's and a JPEG's size from the header", () => {
  assert.deepEqual(readImageSize(pngHeader(7680, 4961), "image/png"), { width: 7680, height: 4961 });
  assert.deepEqual(readImageSize(jpegHeader(7680, 4961), "image/jpeg"), { width: 7680, height: 4961 });
  assert.deepEqual(readImageSize(jpegHeader(4000, 3000, 1), "image/jpeg"), { width: 4000, height: 3000 });
  assert.equal(readImageSize(Buffer.from("GIF89a"), "image/gif"), null);
});

test("a large JPEG is scaled down to a JPEG, and a PNG stays a PNG", () => {
  const calls = [];
  const jpeg = downscaleBackground(fakeNativeImage(7680, 4961, calls), jpegHeader(7680, 4961), "image/jpeg", 3840);
  assert.deepEqual(jpeg, { buffer: Buffer.from("small jpeg"), mimeType: "image/jpeg" });
  assert.deepEqual(calls, ["decode", "resize 3840x2481"]);

  const png = downscaleBackground(fakeNativeImage(6000, 4000, []), pngHeader(6000, 4000), "image/png", 3840);
  assert.deepEqual(png, { buffer: Buffer.from("small png"), mimeType: "image/png" });
});

test("a picture that fits, a GIF and a turned photo are kept as they are, without decoding", () => {
  const calls = [];
  const fits = jpegHeader(3840, 2160);
  assert.equal(downscaleBackground(fakeNativeImage(3840, 2160, calls), fits, "image/jpeg", 3840).buffer, fits);
  const gif = Buffer.from("GIF89a");
  assert.equal(downscaleBackground(fakeNativeImage(9000, 9000, calls), gif, "image/gif", 3840).buffer, gif);
  const turned = jpegHeader(8000, 6000, 6);
  assert.equal(downscaleBackground(fakeNativeImage(8000, 6000, calls), turned, "image/jpeg", 3840).buffer, turned);
  assert.deepEqual(calls, []);
});

test("stored background pictures are replaced by their scaled copies in the Look", () => {
  const files = new Map([
    ["notepane-asset://local/big.jpg", { buffer: jpegHeader(7680, 4961), mimeType: "image/jpeg" }],
    ["notepane-asset://local/fits.jpg", { buffer: jpegHeader(3840, 2160), mimeType: "image/jpeg" }],
  ]);
  let preferences = {
    other: true,
    look: {
      corners: "default",
      background: {
        type: "picture",
        picture: "notepane-asset://local/big.jpg",
        pictures: ["notepane-asset://local/fits.jpg", "notepane-asset://local/big.jpg"],
      },
    },
  };
  const store = {
    assets: {
      read: (url) => files.get(url) ?? null,
      put: () => "notepane-asset://local/small.jpg",
    },
    getEditorPreferences: () => preferences,
    updateEditorPreferences: (next) => {
      preferences = next;
    },
  };

  assert.equal(downscaleStoredBackgrounds(store, fakeNativeImage(7680, 4961, []), 3840), true);
  assert.deepEqual(preferences, {
    other: true,
    look: {
      corners: "default",
      background: {
        type: "picture",
        picture: "notepane-asset://local/small.jpg",
        pictures: ["notepane-asset://local/fits.jpg", "notepane-asset://local/small.jpg"],
      },
    },
  });
  // Nothing left to scale on the next start.
  files.set("notepane-asset://local/small.jpg", { buffer: jpegHeader(3840, 2481), mimeType: "image/jpeg" });
  assert.equal(downscaleStoredBackgrounds(store, fakeNativeImage(3840, 2481, []), 3840), false);
});
