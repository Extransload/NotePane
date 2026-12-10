import fs from "node:fs";
import path from "node:path";

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function readItems(directory) {
  return fs.readdirSync(directory)
    .filter((fileName) => fileName.endsWith(".json"))
    .map((fileName) => readJson(path.join(directory, fileName)));
}

function byOrderKey(a, b) {
  return a.order < b.order ? -1 : a.order > b.order ? 1 : (a.createdAt ?? 0) - (b.createdAt ?? 0);
}

// What NotePane has stored, in the shape notes.json had before the storage split: settings from
// local/device.json, each note from workspace/notes with its window state from local/windows.json
// and its rank as `sortOrder`, folders from workspace/folders in order with their collapse state.
// notes.json itself is now a copy for older versions, written once a minute and on quit.
export function readStoredState(userDataDirectory) {
  const device = readJson(path.join(userDataDirectory, "local", "device.json"));
  const windowsPath = path.join(userDataDirectory, "local", "windows.json");
  const windows = fs.existsSync(windowsPath) ? readJson(windowsPath).windows ?? {} : {};
  const collapsed = new Set(device.collapsedFolderIds ?? []);
  const notes = readItems(path.join(userDataDirectory, "workspace", "notes"))
    .sort(byOrderKey)
    .map((note, index) => ({
      ...note,
      bounds: windows[note.id]?.bounds,
      alwaysOnTop: windows[note.id]?.alwaysOnTop === true,
      sortOrder: index + 1,
    }));
  const folders = readItems(path.join(userDataDirectory, "workspace", "folders"))
    .sort(byOrderKey)
    .map((folder) => ({ id: folder.id, name: folder.name, collapsed: collapsed.has(folder.id) }));
  return {
    appTheme: device.appTheme,
    layoutMode: device.layoutMode,
    tabsWindow: device.tabsWindow,
    editorPreferences: device.editorPreferences,
    notes,
    folders,
  };
}

// Changes this device's settings (local/device.json) between two launches.
export function updateStoredDevice(userDataDirectory, update) {
  const devicePath = path.join(userDataDirectory, "local", "device.json");
  fs.writeFileSync(devicePath, JSON.stringify(update(readJson(devicePath)), null, 2), "utf8");
}
