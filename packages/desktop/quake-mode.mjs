// Dive HUD — Quake modu: aynı kısayol açar/kapatır.
// Wayland: Electron globalShortcut → org.freedesktop.portal.GlobalShortcuts (KDE destekler).
// Portal reddederse yedek: KDE özel kısayolu `yaren-linux-dive --toggle-hud` çalıştırır
// (tek örnek kilidi ikinci süreci ana sürece yönlendirir).
import { BrowserWindow, globalShortcut, screen } from "electron";
import { daemonFetch } from "./daemon-boot.mjs";

const HUD_W = 760;
const HUD_H = 262; // başlık + görev satırı + Son görev + 3 adım

/** KDE/insan biçimi → Electron accelerator. "Super+Space" → "Super+Space", "Meta+Space" → "Super+Space" */
export function toAccelerator(s) {
  return String(s || "Super+Space")
    .split("+")
    .map((p) => p.trim())
    .map((p) => ({ meta: "Super", win: "Super", super: "Super", ctrl: "Control", control: "Control", alt: "Alt", shift: "Shift", space: "Space" })[p.toLowerCase()] ?? p)
    .join("+");
}

export class QuakeHud {
  /**
   * @param {{ url: string, preload: string,
   *   onStatus: (s: {accel: string, ok: boolean, via: string}) => void,
   *   onCreate?: (w: BrowserWindow) => void,
   *   onShow?: () => void,   // HUD açılmadan hemen önce (ana pencereyi gizlemek için)
   *   onHide?: () => void }} o  // HUD kapandıktan sonra (Workspace'e Geç hariç)
   */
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
      if (this.win && !this.win.isDestroyed() && !this.win.webContents.isDevToolsOpened()) this.hide();
    });
    return this.win;
  }

  isOpen() {
    return !!this.win && !this.win.isDestroyed() && this.win.isVisible();
  }

  toggle() {
    const w = this.create();
    if (w.isVisible() && w.isFocused()) this.hide();
    else this.show();
  }

  async show() {
    const w = this.create();
    const wasOpen = w.isVisible();
    // Odak HUD'a geçmeden önce kullanıcının penceresini daemon'a hatırlat (en fazla 600ms bekle)
    if (!wasOpen) {
      await Promise.race([
        daemonFetch("/window/remember", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
          signal: AbortSignal.timeout(500), // askıda fetch kalmasın (UI geçişi beklemesin)
        }).catch(() => {}),
        new Promise((r) => setTimeout(r, 600)),
      ]);
    }
    const show = () => {
      if (!wasOpen) this.o.onShow?.();
      w.show();
      w.setAlwaysOnTop(true, "screen-saver");
      w.focus();
    };
    if (w.webContents.isLoading()) w.webContents.once("did-finish-load", show);
    else show();
  }

  /** @param {{ restore?: boolean }} [opts] restore=false → Workspace'e Geç (ana pencereyi çağıran kendisi açar) */
  hide(opts = {}) {
    if (!this.isOpen()) return;
    this.win.hide();
    if (opts.restore !== false) this.o.onHide?.();
  }

  /** Kısayolu (yeniden) kaydet. Alt+Space KRunner'ındır → varsayılan Super+Space.
   *  `onTrigger` verilirse kısayol HUD yerine onu çağırır (tasarım: ada composer'ı açar). */
  register(accelText, onTrigger) {
    const accel = toAccelerator(accelText);
    if (this.accel) globalShortcut.unregister(this.accel);
    this.accel = accel;
    let ok = false;
    try {
      ok = globalShortcut.register(accel, () => (typeof onTrigger === "function" ? onTrigger() : this.toggle()));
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
