// Sandbox'lı preload: renderer'a sadece bu dar köprü açılır.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("yaren", {
  isElectron: true,
  showWorkspace: () => ipcRenderer.send("yaren:show-workspace"),
  hideHud: () => ipcRenderer.send("yaren:hide-hud"),
  setHotkey: (accel) => ipcRenderer.send("yaren:set-hotkey", String(accel)),
  onHotkeyStatus: (cb) => ipcRenderer.on("yaren:hotkey-status", (_e, s) => cb(s)),
});
