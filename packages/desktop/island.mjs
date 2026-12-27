// Ada (Floating Island) penceresi — Cloudglide OverlayWindows.swift karşılığı (Electron, KDE Wayland).
//
// - Ölçüler island-policy.mjs'ten: 568 genişlik, 216 çökmüş / 368 genişlemiş, görünür hap 240x40.
// - Konum KWin pencere kuralıyla verilir (FAZ 3 kwin-rules.mjs, [yaren-island], positionrule=2 Force).
// - Odak: yalnızca composer açıkken klavye odağı (focusable), kapanınca önceki uygulamaya döner.
// - Sürükleme: çökmüşte her yer / genişlemişte üst 62 şerit; 5.0 eşiği; merkez snap 18; dikey snap 14;
//   onay beklerken (pendingConfirmation) sürükleme yok.
import { BrowserWindow, screen } from "electron";
import { ISLAND_RULE_ID, ISLAND_TITLE, applyKwinRule, islandRuleKeys, kwinRulesActive } from "./kwin-rules.mjs";
import {
  clampIslandPosition,
  canStartDrag,
  dragThresholdExceeded,
  escapeDragPosition,
  expandPositionAnchor,
  islandWindowSize,
  presetPosition,
  snapCenterX,
  snapVertical,
} from "./island-policy.mjs";
import { createHyprlandVisibility } from "./island-visibility.mjs";

export class IslandController {
  /** @param {{ url: string, preload: string, initial?: any, onCreate?: (w: BrowserWindow) => void }} o */
  constructor(o) {
    this.o = o;
    const init = o.initial && typeof o.initial === "object" ? o.initial : {};
    this.settings = { preset: init.preset === "topCenter" ? "topCenter" : "bottomCenter" };
    this.win = null;
    this.expanded = false; // composer / settings açık mı
    this.pos = null;
    this.kwin = kwinRulesActive(process.env);
    this.ruleTimer = null;
    this.pendingRule = null;
    this.ruleWarned = false;
    this.lastRuleAt = 0;
    this.drag = null; // { startPos }
    this.pendingConfirmation = false;
    this.hypr = createHyprlandVisibility({ pid: process.pid });
    this.topTimers = new Set();
  }

  /** Hyprland'de Ada'yı pinle/üste al; pencere henüz eşlenmediyse kısa gecikmelerle tekrar dene. */
  ensureOnTop(delays = [0]) {
    if (!this.hypr?.available()) return;
    for (const ms of delays) {
      const fire = () => {
        if (!this.win || this.win.isDestroyed()) return;
        try {
          this.hypr.ensureOnTop();
        } catch { /* hyprctl yoksa/geçici hata: görünürlük kuralı zaten yok */ }
      };
      if (ms <= 0) {
        fire();
        continue;
      }
      const t = setTimeout(() => {
        this.topTimers.delete(t);
        fire();
      }, ms);
      if (typeof t.unref === "function") t.unref();
      this.topTimers.add(t);
    }
  }

  log(msg) {
    console.log(`[island] ${msg}`);
  }

  area() {
    const d = screen.getPrimaryDisplay();
    return d.workArea || d.bounds;
  }

  syncRule(pos) {
    if (!this.kwin) return;
    this.lastRuleAt = Date.now();
    const r = applyKwinRule({ id: ISLAND_RULE_ID, keys: islandRuleKeys(pos) });
    if (!r.ok && !this.ruleWarned) {
      this.ruleWarned = true;
      this.log(`KWin kuralı uygulanamadı (${ISLAND_RULE_ID}): ${r.error ?? "bilinmeyen"}`);
    }
  }

  scheduleRule(pos, ms = 120) {
    if (!this.kwin) return;
    this.pendingRule = pos;
    const wait = Math.max(0, ms - (Date.now() - this.lastRuleAt));
    if (this.ruleTimer) clearTimeout(this.ruleTimer);
    this.ruleTimer = setTimeout(() => {
      this.ruleTimer = null;
      const p = this.pendingRule;
      this.pendingRule = null;
      if (p) this.syncRule(p);
    }, wait);
  }

  flushRule() {
    if (this.ruleTimer) clearTimeout(this.ruleTimer);
    this.ruleTimer = null;
    const p = this.pendingRule;
    this.pendingRule = null;
    if (p) this.syncRule(p);
  }

  create() {
    if (this.win && !this.win.isDestroyed()) return this.win;
    const area = this.area();
    const size = islandWindowSize(this.expanded);
    const pos = presetPosition(this.settings.preset, area, this.expanded);
    this.pos = pos;
    this.syncRule(pos); // KDE Wayland: pencere eşlenmeden önce kural yazılır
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
      focusable: false, // çökmüşken klavye odağı YOK (canBecomeKey = allowKeyFocus)
      show: false,
      title: ISLAND_TITLE,
      webPreferences: {
        preload: this.o.preload,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        spellcheck: false,
        backgroundThrottling: false,
      },
    });
    win.setAlwaysOnTop(true, "screen-saver");
    this.o.onCreate?.(win);
    win.loadURL(`${this.o.url}?mode=island`);
    win.on("closed", () => {
      this.win = null;
    });
    win.webContents.on("did-fail-load", (_e, code, desc) => this.log(`pencere yüklenemedi: ${code} ${desc}`));
    // Odak kaybı (blur) → composer/settings kapanır, önceki uygulamaya odak döner.
    win.on("blur", () => {
      if (this.expanded) this.setExpanded(false);
    });
    this.win = win;
    return win;
  }

  send(channel, data) {
    try {
      if (this.win && !this.win.isDestroyed()) this.win.webContents.send(channel, data);
    } catch { /* pencere kapatılmışsa mesaj gönderilmez */ }
  }

  show() {
    const w = this.create();
    const go = () => {
      if (w.isDestroyed()) return;
      w.showInactive(); // odak çalma yok
      w.setAlwaysOnTop(true, "screen-saver");
      this.ensureOnTop([0, 250, 1000]);
    };
    if (w.webContents.isLoading()) w.webContents.once("did-finish-load", go);
    else go();
    return w;
  }

  /** Vision durumu/sonucu gösterilirken pencereyi yeniden görünür ve üstte tut (odak çalmadan). */
  keepVisible() {
    const w = this.create();
    if (w.isDestroyed()) return w;
    try {
      w.showInactive();
    } catch { /* pencere kapanmış olabilir */ }
    try {
      w.setAlwaysOnTop(true, "screen-saver");
    } catch { /* Wayland'de desteklenmeyebilir */ }
    this.ensureOnTop([0, 200, 800]);
    return w;
  }

  hide() {
    if (this.win && !this.win.isDestroyed()) this.win.hideInactive();
  }

  isVisible() {
    return !!this.win && !this.win.isDestroyed() && this.win.isVisible();
  }

  /** Genişlet / çökert (composer veya settings). bottomCenter'da alt sabit, topCenter'da üst sabit. */
  setExpanded(open, opts = {}) {
    const next = !!open;
    if (next === this.expanded && opts.force !== true) return;
    this.expanded = next;
    const w = this.create();
    const area = this.area();
    const size = islandWindowSize(next);
    const base = this.pos ?? presetPosition(this.settings.preset, area, false);
    const pos = next ? expandPositionAnchor(base, this.settings.preset, area, true) : clampIslandPosition(base, area, false);
    this.pos = pos;
    this.syncRule(pos);
    if (w.isDestroyed()) return;
    w.setBounds({ x: pos.x, y: pos.y, width: size.width, height: size.height });
    try {
      w.setFocusable(next); // klavye odağı yalnızca composer/settings açıkken
    } catch { /* Wayland'da desteklenmeyebilir */ }
    if (next) {
      w.show();
      w.focus();
    } else {
      w.showInactive();
    }
    this.ensureOnTop([0, 250]);
    this.send("yaren:island-mode", { expanded: next });
  }

  toggleComposer() {
    if (this.expanded) this.setExpanded(false);
    else {
      this.show();
      this.setExpanded(true);
    }
  }

  setPendingConfirmation(on) {
    this.pendingConfirmation = !!on;
  }

  /** Sürükleme başlat (çökmüşte her yer, genişlemişte üst 62 şerit, onay beklerken YOK). */
  startDrag(localY) {
    if (!canStartDrag({ expanded: this.expanded, localY, pendingConfirmation: this.pendingConfirmation })) return false;
    this.drag = { startPos: { ...(this.pos ?? { x: 0, y: 0 }) } };
    return true;
  }

  /** Sürükle: eşik 5.0 geçilince taşı; merkez snap 18 + dikey snap 14 uygulanır. */
  dragTo(rawX, rawY, dxFromStart = 0, dyFromStart = 0) {
    if (!this.drag) return false;
    if (!dragThresholdExceeded(dxFromStart, dyFromStart)) return false;
    const area = this.area();
    const sx = snapCenterX(rawX, area);
    const sy = snapVertical(rawY, area, this.expanded);
    const pos = clampIslandPosition({ x: sx.x, y: sy.y }, area, this.expanded);
    this.pos = pos;
    this.scheduleRule(pos);
    const w = this.win;
    if (w && !w.isDestroyed()) {
      const b = w.getBounds();
      w.setBounds({ x: pos.x, y: pos.y, width: b.width, height: b.height });
    }
    return true;
  }

  /** Esc: sürüklemeyi iptal eder ve başlangıç konumuna döner. */
  cancelDrag() {
    if (!this.drag) return false;
    const pos = escapeDragPosition(this.drag.startPos);
    this.drag = null;
    this.pos = pos;
    this.syncRule(pos);
    const w = this.win;
    if (w && !w.isDestroyed()) {
      const b = w.getBounds();
      w.setBounds({ x: pos.x, y: pos.y, width: b.width, height: b.height });
    }
    return true;
  }

  endDrag() {
    const had = !!this.drag;
    this.drag = null;
    this.flushRule();
    return had;
  }

  /** Konum preseti: bottomCenter | topCenter (merkez hizalama). */
  applyPreset(preset) {
    if (preset !== "bottomCenter" && preset !== "topCenter") return false;
    this.settings.preset = preset;
    const area = this.area();
    const pos = presetPosition(preset, area, this.expanded);
    this.pos = pos;
    this.syncRule(pos);
    const w = this.win;
    if (w && !w.isDestroyed()) {
      const b = w.getBounds();
      w.setBounds({ x: pos.x, y: pos.y, width: b.width, height: b.height });
    }
    return true;
  }

  bounds() {
    if (!this.win || this.win.isDestroyed()) return null;
    const b = this.win.getBounds();
    if (this.kwin && this.pos) return { x: this.pos.x, y: this.pos.y, width: b.width, height: b.height, expanded: this.expanded };
    return { x: b.x, y: b.y, width: b.width, height: b.height, expanded: this.expanded };
  }

  destroy() {
    if (this.ruleTimer) clearTimeout(this.ruleTimer);
    this.ruleTimer = null;
    this.pendingRule = null;
    for (const t of this.topTimers) clearTimeout(t);
    this.topTimers.clear();
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }
}
