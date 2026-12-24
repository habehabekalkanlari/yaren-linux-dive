// Guide overlay — ayrı, şeffaf, click-through Electron penceresi.
// Ada (Yaren Ada) penceresine ve KWin kurallarına dokunmaz; kendi tam ekran penceresini kullanır.
// Tıklama / tuş / fare oynatma YOK; yalnızca çerçeve + ok çizer, 5 sn sonra veya Esc ile kapanır.
import { BrowserWindow, globalShortcut, screen } from "electron";
import {
  GUIDE_OVERLAY_TITLE,
  GUIDE_OVERLAY_TTL_MS,
  buildGuideOverlayDataUrl,
  guideOverlayLocalRect,
  shouldShowGuideOverlay,
} from "./guide-overlay-policy.mjs";

export class GuideOverlay {
  /** @param {{ ttlMs?: number, onLog?: (msg: string) => void }} [opts] */
  constructor(opts = {}) {
    this.ttlMs = typeof opts.ttlMs === "number" && opts.ttlMs > 0 ? opts.ttlMs : GUIDE_OVERLAY_TTL_MS;
    this.onLog = opts.onLog ?? ((msg) => console.log(`[guide-overlay] ${msg}`));
    this.win = null;
    this.timer = null;
    this.escRegistered = false;
  }

  create() {
    if (this.win && !this.win.isDestroyed()) return this.win;
    const bounds = screen.getPrimaryDisplay().bounds;
    const win = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: false, // odak çalma yok
      show: false,
      title: GUIDE_OVERLAY_TITLE,
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        spellcheck: false,
        backgroundThrottling: false,
      },
    });
    win.setAlwaysOnTop(true, "screen-saver");
    // Tıklamalar alttaki pencereye geçsin.
    win.setIgnoreMouseEvents(true, { forward: true });
    try {
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    } catch { /* pencere yöneticisi desteklemiyorsa atlanır */ }
    win.webContents.on("will-navigate", (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("did-fail-load", (_e, code, desc) => this.onLog(`yüklenemedi: ${code} ${desc}`));
    win.on("closed", () => {
      this.win = null;
    });
    this.win = win;
    return win;
  }

  registerEsc() {
    if (this.escRegistered) return;
    try {
      const ok = globalShortcut.register("Escape", () => this.hide("esc"));
      if (ok) this.escRegistered = true;
      else this.onLog("Esc genel kısayolu kaydedilemedi");
    } catch {
      this.onLog("Esc genel kısayolu kaydedilemedi");
    }
  }

  unregisterEsc() {
    if (!this.escRegistered) return;
    try {
      globalShortcut.unregister("Escape");
    } catch { /* kısayol zaten kayıtlı değilse atlanır */ }
    this.escRegistered = false;
  }

  clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Hedef dikdörtgenini göster; tıklamaları engellemeden 5 sn sonra kendiliğinden kapanır. tooBroad ise çizmez. */
  show(target) {
    if (!shouldShowGuideOverlay(target)) {
      this.hide(target?.tooBroad ? "çok geniş" : target?.noCoords ? "koordinat yok" : "geçersiz");
      return false;
    }
    const display = screen.getDisplayMatching({
      x: Math.round(target.x),
      y: Math.round(target.y),
      width: Math.round(target.width),
      height: Math.round(target.height),
    });
    const db = display.bounds;
    const win = this.create();
    if (win.isDestroyed()) return false;

    // Pencereyi hedefin bulunduğu ekrana yay (X11'de setBounds; Wayland'da fullscreen compositor'a bırakılır).
    try {
      win.setBounds({ x: db.x, y: db.y, width: db.width, height: db.height });
    } catch { /* Wayland'da compositor yönetir */ }
    try {
      win.setFullScreen(true);
    } catch { /* Wayland'da compositor yönetir */ }
    const local = guideOverlayLocalRect(target, db);
    win.loadURL(buildGuideOverlayDataUrl(target, local, { width: db.width, height: db.height }));

    const reveal = () => {
      if (!this.win || this.win.isDestroyed()) return;
      this.win.setAlwaysOnTop(true, "screen-saver");
      this.win.setIgnoreMouseEvents(true, { forward: true });
      this.win.showInactive(); // odak çalma yok
    };
    if (win.webContents.isLoading()) win.webContents.once("did-finish-load", reveal);
    else reveal();

    this.registerEsc();
    this.clearTimer();
    this.timer = setTimeout(() => this.hide("süre doldu"), this.ttlMs);
    return true;
  }

  hide(reason = "") {
    this.clearTimer();
    this.unregisterEsc();
    if (this.win && !this.win.isDestroyed()) {
      try {
        if (this.win.isFullScreen()) this.win.setFullScreen(false);
      } catch { /* pencere kapatılmış olabilir */ }
      try {
        this.win.hide();
      } catch { /* pencere kapatılmış olabilir */ }
    }
    if (reason === "esc") this.onLog("Esc ile kapatıldı");
  }

  isVisible() {
    return !!this.win && !this.win.isDestroyed() && this.win.isVisible();
  }

  destroy() {
    this.clearTimer();
    this.unregisterEsc();
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }
}
