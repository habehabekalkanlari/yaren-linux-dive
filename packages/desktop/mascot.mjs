// FAZ 3 — Maskot penceresi + çizim katmanı (Electron ana süreç).
//
// Wayland gerçekleri (bu makinede ölçüldü):
//  - Electron `screen.getCursorScreenPoint()` Wayland'da 0,0 döner → imleç konumu daemon'un
//    KWin `cursorPosChanged` akışından gelir (mascot:cursor SSE).
//  - Electron pencere konumu (x/y) KDE Wayland'da compositor tarafından belirlenir; `setPosition`
//    etkisiz kalır (pencere ortalanır, `getBounds()` 0,0 döner). Konum KWin pencere kuralıyla
//    (`kwinrulesrc`, positionrule=2 Force) verilir — ölçüldü: kural KWin tarafında uygular.
//  - KWin betiği pencere taşıyamaz (Window x/y salt-okunur — ölçüldü).
import { BrowserWindow, Menu, screen } from "electron";
import { DAEMON } from "./daemon-boot.mjs";
import {
  DRAW_RULE_ID,
  MASCOT_RULE_ID,
  applyKwinRule,
  drawRuleKeys,
  kwinRulesActive,
  mascotRuleKeys,
} from "./kwin-rules.mjs";
import {
  MASCOT_SIZES,
  clampPosition,
  normalizeMascotSettings,
  resolvePosition,
  windowSizeFor,
} from "./mascot-policy.mjs";

export class MascotController {
  /** @param {{ url: string, preload: string, initial?: any, onCreate?: (w: BrowserWindow) => void }} o */
  constructor(o) {
    this.o = o;
    this.settings = normalizeMascotSettings(o.initial);
    this.win = null;
    this.drawWin = null;
    this.drawTimer = null;
    this.kwin = kwinRulesActive(process.env); // KDE Wayland: konum KWin kuralıyla
    this.pos = null; // izlenen mantıksal konum (Wayland'da getBounds x/y güvenilmez)
    this.ruleTimer = null;
    this.pendingRule = null;
    this.ruleWarned = false;
    this.lastRuleAt = 0;
  }

  /** KWin kuralını hemen uygula (pencere oluşmadan önce çağrılır — kural ilk eşleşmede geçerli olsun). */
  syncRule(id, keys) {
    if (!this.kwin) return;
    this.lastRuleAt = Date.now();
    const r = applyKwinRule({ id, keys });
    if (!r.ok && !this.ruleWarned) {
      this.ruleWarned = true;
      this.log(`KWin kuralı uygulanamadı (${id}): ${r.error ?? "bilinmeyen"}`);
    }
  }

  /** Sürüklemede kuralı en çok ~120ms'de bir yaz (her fare hareketinde reconfigure yapmamak için). */
  scheduleRule(id, keys, ms = 120) {
    if (!this.kwin) return;
    this.pendingRule = { id, keys };
    const wait = Math.max(0, ms - (Date.now() - this.lastRuleAt));
    if (this.ruleTimer) clearTimeout(this.ruleTimer);
    this.ruleTimer = setTimeout(() => {
      this.ruleTimer = null;
      const p = this.pendingRule;
      this.pendingRule = null;
      if (p) this.syncRule(p.id, p.keys);
    }, wait);
  }

  /** Bekleyen kuralı hemen yaz (sürükleme bitince / bounds isteğinde). */
  flushKwinRule() {
    if (this.ruleTimer) {
      clearTimeout(this.ruleTimer);
      this.ruleTimer = null;
    }
    const p = this.pendingRule;
    this.pendingRule = null;
    if (p) this.syncRule(p.id, p.keys);
  }

  log(msg) {
    console.log(`[mascot] ${msg}`);
  }

  async api(path, body) {
    try {
      const r = await fetch(`${DAEMON}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body ?? {}),
      });
      return await r.json().catch(() => ({}));
    } catch {
      return {};
    }
  }

  area() {
    const d = screen.getPrimaryDisplay();
    return d.workArea || d.bounds;
  }

  create() {
    if (this.win && !this.win.isDestroyed()) return this.win;
    const area = this.area();
    const size = windowSizeFor(this.settings.size);
    const pos = resolvePosition({ x: this.settings.x, y: this.settings.y }, area, size);
    this.pos = pos;
    // KDE Wayland: pencere eşlenmeden önce kural yazılır → KWin pencereyi bu konuma koyar.
    this.syncRule(MASCOT_RULE_ID, mascotRuleKeys(pos));
    const win = new BrowserWindow({
      width: size.width,
      height: size.height,
      x: pos.x,
      y: pos.y,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: false,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      show: false,
      title: "Yaren Maskot",
      webPreferences: {
        preload: this.o.preload,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        spellcheck: false,
      },
    });
    win.setAlwaysOnTop(true, "screen-saver");
    this.o.onCreate?.(win);
    win.loadURL(`${this.o.url}?mode=mascot`);
    win.on("closed", () => {
      this.win = null;
    });
    win.webContents.on("did-fail-load", (_e, code, desc) => this.log(`pencere yüklenemedi: ${code} ${desc}`));
    this.win = win;
    return win;
  }

  /** Ayarları daemon'a yaz (kalıcı) + yerel kopyayı güncelle. */
  saveSettings(patch) {
    this.settings = normalizeMascotSettings({ ...this.settings, ...patch });
    void this.api("/settings", { mascot: patch });
    return this.settings;
  }

  show() {
    const w = this.create();
    this.saveSettings({ hidden: false, enabled: true });
    const go = () => {
      if (w.isDestroyed()) return;
      w.showInactive(); // odak çalma yok
      w.setAlwaysOnTop(true, "screen-saver");
    };
    if (w.webContents.isLoading()) w.webContents.once("did-finish-load", go);
    else go();
    void this.api("/mascot/cursor/feed", { on: true }); // fare takibi için KWin imleç akışı
  }

  hide() {
    this.saveSettings({ hidden: true });
    if (this.win && !this.win.isDestroyed()) this.win.hide();
    void this.api("/mascot/cursor/feed", { on: false });
  }

  toggle() {
    if (this.isVisible()) this.hide();
    else this.show();
  }

  isVisible() {
    return !!this.win && !this.win.isDestroyed() && this.win.isVisible();
  }

  setSize(size) {
    const s = normalizeMascotSettings({ ...this.settings, size }).size;
    this.saveSettings({ size: s });
    const dim = windowSizeFor(s);
    if (this.win && !this.win.isDestroyed()) {
      const area = this.area();
      const cur = this.trackedPosition() ?? this.win.getBounds();
      const pos = clampPosition({ x: cur.x, y: cur.y }, dim, area);
      this.pos = pos;
      this.win.setBounds({ x: pos.x, y: pos.y, width: dim.width, height: dim.height });
      this.syncRule(MASCOT_RULE_ID, mascotRuleKeys(pos));
    }
  }

  /** Wayland'da Electron x/y vermez → kendi izlediğimiz mantıksal konum; diğer platformlarda pencere. */
  trackedPosition() {
    if (this.kwin) return this.pos;
    if (this.win && !this.win.isDestroyed()) {
      const b = this.win.getBounds();
      return { x: b.x, y: b.y };
    }
    return null;
  }

  setSound(on) {
    this.saveSettings({ sound: !!on });
  }

  /** Sürükleme: renderer'dan gelen ekran konumu (mantıksal px) — çalışma alanına sığdırılır. */
  moveTo(x, y) {
    if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const dim = this.win && !this.win.isDestroyed() ? this.win.getBounds() : windowSizeFor(this.settings.size);
    const pos = clampPosition({ x, y }, dim, this.area());
    this.pos = pos;
    if (this.win && !this.win.isDestroyed()) this.win.setPosition(pos.x, pos.y);
    this.saveSettings({ x: pos.x, y: pos.y });
    // KDE Wayland: setPosition etkisiz → pencereyi KWin kuralı taşır (geciktirilmiş yazım).
    this.scheduleRule(MASCOT_RULE_ID, mascotRuleKeys(pos));
  }

  bounds() {
    if (!this.win || this.win.isDestroyed()) return null;
    const b = this.win.getBounds();
    if (this.kwin && this.pos) {
      // Electron getBounds() Wayland'da x/y=0,0 verir; gerçek konum KWin kuralından (izlenen pos).
      return { x: this.pos.x, y: this.pos.y, width: b.width, height: b.height };
    }
    return { x: b.x, y: b.y, width: b.width, height: b.height };
  }

  /** Sağ tık menüsü: Gizle / Göster / Boyut / Ses Aç-Kapat / Durdur */
  popupMenu() {
    const sound = this.settings.sound;
    const size = this.settings.size;
    const menu = Menu.buildFromTemplate([
      { label: "Gizle", click: () => this.hide() },
      { label: "Göster", click: () => this.show() },
      { type: "separator" },
      {
        label: `Boyut (${size}px)`,
        submenu: MASCOT_SIZES.map((s) => ({
          label: `${s}px`,
          type: "radio",
          checked: size === s,
          click: () => this.setSize(s),
        })),
      },
      { label: sound ? "Ses: Açık" : "Ses: Kapalı", click: () => this.setSound(!sound) },
      { type: "separator" },
      { label: "Durdur", click: () => this.stop() },
    ]);
    menu.popup({ window: this.win && !this.win.isDestroyed() ? this.win : undefined });
  }

  /** Durdur: dinlemeyi kes, maskot Sleep'e geçsin (LED söner) + imleç akışını durdur. */
  stop() {
    void this.api("/mascot/stop", {});
    void this.api("/mascot/cursor/feed", { on: false });
    this.log("durduruldu (Sleep)");
  }

  /* ------------------------------ çizim katmanı (3.6) ------------------------------ */

  createDraw() {
    if (this.drawWin && !this.drawWin.isDestroyed()) return this.drawWin;
    const area = screen.getPrimaryDisplay().bounds;
    // KDE Wayland: tam ekran çizim katmanı ekranın sol-üstünde dursun (ortalanmasın).
    this.syncRule(DRAW_RULE_ID, drawRuleKeys({ x: area.x, y: area.y }));
    const w = new BrowserWindow({
      x: area.x,
      y: area.y,
      width: area.width,
      height: area.height,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: false,
      resizable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      title: "Yaren Çizim",
      webPreferences: {
        preload: this.o.preload,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        spellcheck: false,
        backgroundThrottling: false,
      },
    });
    w.setAlwaysOnTop(true, "screen-saver");
    w.setIgnoreMouseEvents(true); // tıklamayı engellemez
    try {
      w.setFocusable(false);
    } catch {}
    this.o.onCreate?.(w);
    w.loadURL(`${this.o.url}?mode=draw`);
    w.on("closed", () => {
      this.drawWin = null;
    });
    this.drawWin = w;
    return w;
  }

  /** Çizim geldiğinde şeffaf katmanı 1.4 sn göster (çizimler 1 sn'de silinir). */
  showDraw(ms = 1400) {
    const w = this.createDraw();
    const go = () => {
      if (w.isDestroyed()) return;
      w.showInactive();
      w.setIgnoreMouseEvents(true);
    };
    if (w.webContents.isLoading()) w.webContents.once("did-finish-load", go);
    else go();
    if (this.drawTimer) clearTimeout(this.drawTimer);
    this.drawTimer = setTimeout(() => {
      this.drawTimer = null;
      if (this.drawWin && !this.drawWin.isDestroyed()) this.drawWin.hide();
    }, ms);
  }

  destroy() {
    if (this.drawTimer) clearTimeout(this.drawTimer);
    this.drawTimer = null;
    if (this.ruleTimer) clearTimeout(this.ruleTimer);
    this.ruleTimer = null;
    this.pendingRule = null;
    if (this.drawWin && !this.drawWin.isDestroyed()) this.drawWin.destroy();
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.drawWin = null;
    this.win = null;
  }
}

/** Daemon /events SSE aboneliği (ana süreç): çizim olayında katmanı göster. */
export function watchDaemonEvents(onEvent) {
  let stopped = false;
  (async () => {
    while (!stopped) {
      try {
        const r = await fetch(`${DAEMON}/events`, { headers: { accept: "text/event-stream" } });
        if (!r.ok || !r.body) throw new Error("sse yok");
        const reader = r.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        while (!stopped) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const ev = /^event: (.*)$/m.exec(block)?.[1];
            const raw = /^data: (.*)$/m.exec(block)?.[1];
            if (!ev || ev === "open" || ev === "ping") continue;
            let data = {};
            try {
              data = raw ? JSON.parse(raw) : {};
            } catch {}
            try {
              onEvent(ev, data);
            } catch {}
          }
        }
      } catch {}
      if (!stopped) await new Promise((r) => setTimeout(r, 1500));
    }
  })();
  return () => {
    stopped = true;
  };
}
