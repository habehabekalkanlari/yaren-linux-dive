// Sandbox'lı preload: renderer'a sadece bu dar köprü açılır.
const { contextBridge, ipcRenderer } = require("electron");

/** Abonelikler: her dinleyici kaldırılabilir (unsubscribe) döner → remount'ta listener birikmez. */
const onIpc = (channel, cb) => {
  const handler = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld("yaren", {
  isElectron: true,
  showWorkspace: () => ipcRenderer.send("yaren:show-workspace"),
  hideHud: () => ipcRenderer.send("yaren:hide-hud"),
  setHotkey: (accel) => ipcRenderer.send("yaren:set-hotkey", String(accel)),
  onHotkeyStatus: (cb) => onIpc("yaren:hotkey-status", cb),
  // Ada (Floating Island) köprüsü — dar; işler ana süreçte
  islandComposer: (open) => ipcRenderer.send("yaren:island-composer", !!open),
  islandOpenSettings: () => ipcRenderer.send("yaren:island-open-settings"),
  islandKeepVisible: () => ipcRenderer.send("yaren:island-keep-visible"),
  islandDragStart: (localY) => ipcRenderer.send("yaren:island-drag-start", Number(localY)),
  islandDragMove: (x, y, dx, dy) =>
    ipcRenderer.send("yaren:island-drag-move", { x: Number(x), y: Number(y), dx: Number(dx), dy: Number(dy) }),
  islandDragEnd: () => ipcRenderer.send("yaren:island-drag-end"),
  islandDragCancel: () => ipcRenderer.send("yaren:island-drag-cancel"),
  islandPreset: (preset) => ipcRenderer.send("yaren:island-preset", String(preset)),
  islandBounds: () => ipcRenderer.send("yaren:island-bounds"),
  onIslandBounds: (cb) => onIpc("yaren:island-bounds", cb),
  onIslandMode: (cb) => onIpc("yaren:island-mode", cb),
});
