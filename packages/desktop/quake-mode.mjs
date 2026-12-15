// Dive HUD — Quake modu: aynı kısayol açar/kapatır.
// Wayland: Electron globalShortcut → org.freedesktop.portal.GlobalShortcuts (KDE destekler).
// Portal reddederse yedek: KDE özel kısayolu `yaren-linux-dive --toggle-hud` çalıştırır
// (tek örnek kilidi ikinci süreci ana sürece yönlendirir).
import { BrowserWindow, globalShortcut, screen } from "electron";

const HUD_W = 720;
const HUD_H = 210;

/** KDE/insan biçimi → Electron accelerator. "Super+Space" → "Super+Space", "Meta+Space" → "Super+Space" */
export function toAccelerator(s) {
  return String(s || "Super+Space")
    .split("+")
    .map((p) => p.trim())
    .map((p) => ({ meta: "Super", win: "Super", super: "Super", ctrl: "Control", control: "Control", alt: "Alt", shift: "Shift", space: "Space" })[p.toLowerCase()] ?? p)
    .join("+");
}

export class QuakeHud {
  /** @param {{ url: string, preload: string, onStatus: (s: {accel: string, ok: boolean, via: string}) => void, onCreate?: (w: BrowserWindow) => void }} o */
  constructor(o) {
    this.o = o;
    this.win = null;
    this.accel = null;
    globalShortcut.on?.("registration-resolved", (accel, bound) => {
      if (accel === this.accel) this.o.onStatus({ accel, ok: bound, via: "xdg-desktop-portal" });
    });
  }

  create() {
    if (this.win && !this.win.isDestroyed()) return this.win;
    const { workArea } = screen.getPrimaryDisplay();
    this.win = new BrowserWindow({
      width: HUD_W,
      height: HUD_H,
      x: Math.round(workArea.x + (workArea.width - HUD_W) / 2),
      y: Math.round(workArea.y + workArea.height * 0.12),
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      show: false,
      backgroundColor: "#00000000",
      title: "Yaren Dive HUD",
      webPreferences: {
        preload: this.o.preload,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        spellcheck: false,
        backgroundThrottling: true,
      },
    });
    this.win.setAlwaysOnTop(true, "screen-saver");
    this.o.onCreate?.(this.win);
    this.win.loadURL(`${this.o.url}?mode=hud`);
    this.win.on("blur", () => {
      // Quake hissi: odak kaybında gizle (izin kartı bekliyorsa da Workspace'te görünür)
      if (this.win && !this.win.isDestroyed() && !this.win.webContents.isDevToolsOpened()) this.win.hide();
    });
    return this.win;
  }

  toggle() {
    const w = this.create();
    if (w.isVisible() && w.isFocused()) w.hide();
    else this.show();
  }

  show() {
    const w = this.create();
    const show = () => (w.show(), w.focus());
    if (w.webContents.isLoading()) w.webContents.once("did-finish-load", show);
    else show();
  }

  hide() {
    if (this.win && !this.win.isDestroyed()) this.win.hide();
  }

  /** Kısayolu (yeniden) kaydet. Alt+Space KRunner'ındır → varsayılan Super+Space. */
  register(accelText) {
    const accel = toAccelerator(accelText);
    if (this.accel) globalShortcut.unregister(this.accel);
    this.accel = accel;
    let ok = false;
    try {
      ok = globalShortcut.register(accel, () => this.toggle());
    } catch (e) {
      ok = false;
    }
    const wayland = process.env.XDG_SESSION_TYPE === "wayland";
    // Wayland'da dönüş değeri sadece "istek gönderildi" demek; asıl sonuç registration-resolved ile gelir.
    this.o.onStatus({ accel, ok, via: wayland ? "portal isteği gönderildi" : "X11" });
    return ok;
  }

  destroy() {
    globalShortcut.unregisterAll();
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
  }
}
