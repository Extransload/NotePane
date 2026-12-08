const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  PREVIEW_WIDTH,
  collectPreviewGarbage,
  readAssetPreview,
  readAssetRequest,
} = require("../../electron/assetPreviews.cjs");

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

function fakeNativeImage(width, height, calls) {
  return {
    createFromBuffer() {
      calls.push("decode");
      return {
        isEmpty: () => false,
        getSize: () => ({ width, height }),
        resize(size) {
          calls.push(`resize ${size.width}x${size.height}`);
          return { toJPEG: () => Buffer.from("preview jpeg"), toPNG: () => Buffer.from("preview png") };
        },
      };
    },
  };
}

function assetsDirectory() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "notepane-previews-"));
}

test("a request asks for the file itself only with ?original", () => {
  assert.deepEqual(readAssetRequest("notepane-asset://local/abc.jpg"), {
    url: "notepane-asset://local/abc.jpg",
    original: false,
  });
  assert.deepEqual(readAssetRequest("notepane-asset://local/abc.jpg?original"), {
    url: "notepane-asset://local/abc.jpg",
    original: true,
  });
});

test("a wide photo is sent as a copy PREVIEW_WIDTH wide, made once and then read back", () => {
  const directory = assetsDirectory();
  const filePath = path.join(directory, "photo.jpg");
  fs.writeFileSync(filePath, jpegHeader(8064, 6048));
  const calls = [];

  assert.deepEqual(readAssetPreview(filePath, "image/jpeg", fakeNativeImage(8064, 6048, calls)), {
    buffer: Buffer.from("preview jpeg"),
    mimeType: "image/jpeg",
  });
  assert.deepEqual(calls, ["decode", `resize ${PREVIEW_WIDTH}x1800`]);
  assert.equal(fs.readFileSync(path.join(directory, "previews", `photo-w${PREVIEW_WIDTH}.jpg`), "utf8"), "preview jpeg");

  const again = [];
  assert.equal(readAssetPreview(filePath, "image/jpeg", fakeNativeImage(8064, 6048, again)).buffer.toString(), "preview jpeg");
  assert.deepEqual(again, []);
});

test("a picture no wider than the editor, a GIF, a video and a turned photo are sent as they are", () => {
  const directory = assetsDirectory();
  const calls = [];
  const narrow = path.join(directory, "narrow.jpg");
  fs.writeFileSync(narrow, jpegHeader(2036, 9000));
  assert.equal(readAssetPreview(narrow, "image/jpeg", fakeNativeImage(2036, 9000, calls)), null);
  const turned = path.join(directory, "turned.jpg");
  fs.writeFileSync(turned, jpegHeader(8064, 6048, 6));
  assert.equal(readAssetPreview(turned, "image/jpeg", fakeNativeImage(8064, 6048, calls)), null);
  const gif = path.join(directory, "moving.gif");
  fs.writeFileSync(gif, "GIF89a");
  assert.equal(readAssetPreview(gif, "image/gif", fakeNativeImage(9000, 9000, calls)), null);
  const video = path.join(directory, "clip.mp4");
  fs.writeFileSync(video, "video");
  assert.equal(readAssetPreview(video, "video/mp4", fakeNativeImage(9000, 9000, calls)), null);
  assert.deepEqual(calls, []);
});

test("a wide PNG stays a PNG", () => {
  const directory = assetsDirectory();
  const filePath = path.join(directory, "wide.png");
  const header = Buffer.alloc(32);
  header.writeUInt32BE(5000, 16);
  header.writeUInt32BE(1000, 20);
  fs.writeFileSync(filePath, header);
  assert.deepEqual(readAssetPreview(filePath, "image/png", fakeNativeImage(5000, 1000, [])), {
    buffer: Buffer.from("preview png"),
    mimeType: "image/png",
  });
});

test("the previews of deleted assets go with them", () => {
  const directory = assetsDirectory();
  fs.writeFileSync(path.join(directory, "kept.jpg"), "kept");
  fs.mkdirSync(path.join(directory, "previews"));
  fs.writeFileSync(path.join(directory, "previews", `kept-w${PREVIEW_WIDTH}.jpg`), "preview");
  fs.writeFileSync(path.join(directory, "previews", `gone-w${PREVIEW_WIDTH}.jpg`), "preview");
  collectPreviewGarbage(directory);
  assert.deepEqual(fs.readdirSync(path.join(directory, "previews")), [`kept-w${PREVIEW_WIDTH}.jpg`]);
});
