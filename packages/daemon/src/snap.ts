/**
 * Parmak şıklatma özelliği: mikrofon → SnapDetector → video penceresinde F11/Esc.
 *
 * - Ayar varsayılan KAPALI (`snapEnabled`). Açıksa mikrofon dinlenir; kapalıyken dinlenmez.
 * - Aktif pencere video değilse (Chrome/Chromium/VLC/MPV değil) veya okunamazsa tuş GÖNDERİLMEZ; sonuç "ignored".
 * - Aynı pencerede ilk şıklatma → F11 (tam ekran), ikincisi → Esc (çık). Pencere değişince durum sıfırlanır.
 * - DRY-RUN (canlı mod kapalı): sadece plan gösterilir, ydotool çağrılmaz. CANLI: gerçek F11/Esc ydotool ile gider.
 * - Her deneme audit.log'a yazılır.
 */
import { audit } from "./audit";
import { activeWindow, sendKey } from "./desktop";
import type { Security } from "./security";
import { isVideoWindow, MicListener, SnapDetector, syntheticSilencePcm, syntheticSnapPcm, type SnapAnalysis } from "./snap-detector";

export type SnapEventResult = {
  status: "executed" | "dry_run" | "ignored" | "error";
  source: "mic" | "test";
  detected: boolean;
  action: "F11" | "Esc" | null;
  window: { title: string; app: string; pid: number } | null;
  plan?: string;
  message: string;
  analysis?: SnapAnalysis;
};

export type SnapStatus = {
  enabled: boolean;
  live: boolean;
  mic: { available: boolean; source: string | null; reason: string };
  windowKey: string | null;
  fullscreen: boolean;
};

export class SnapFeature {
  private detector = new SnapDetector();
  private state: { key: string | null; fullscreen: boolean } = { key: null, fullscreen: false };
  private mic: MicListener;

  constructor(private opts: { sec: Security; enabled: () => boolean }) {
    this.mic = new MicListener((pcm) => {
      const a = this.detector.push(pcm);
      if (a.trigger) void this.handle("mic").catch(() => {});
    });
    if (this.opts.enabled()) this.mic.start();
  }

  status(): SnapStatus {
    return {
      enabled: this.opts.enabled(),
      live: this.opts.sec.liveMode,
      mic: this.mic.status(),
      windowKey: this.state.key,
      fullscreen: this.state.fullscreen,
    };
  }

  /** Ayar değişince: aç → mikrofonu başlat, kapat → durdur ve tam ekran durumunu sıfırla. */
  applySetting(enabled: boolean) {
    if (enabled) this.mic.start();
    else {
      this.mic.stop();
      this.state = { key: null, fullscreen: false };
    }
  }

  /**
   * Test modu (POST /snap/test): sahte PCM'i gerçek algılayıcıdan geçirir; şıklatma algılanırsa normal akış
   * (ayar + video penceresi + dry-run/canlı) aynen çalışır. Gerçek mikrofon gerekmez.
   */
  async simulate(opts: { silence?: boolean } = {}): Promise<SnapEventResult> {
    const det = new SnapDetector();
    const frame = opts.silence ? syntheticSilencePcm() : syntheticSnapPcm();
    const a = det.push(frame, 0);
    if (!a.trigger) {
      return {
        status: "ignored",
        source: "test",
        detected: false,
        action: null,
        window: null,
        message: "Ses eşiği aşılmadı: şıklatma algılanmadı",
        analysis: a,
      };
    }
    return this.handle("test", a);
  }

  /** Bir şıklatma olayını işle (mikrofon veya test). */
  async handle(source: "mic" | "test", analysis?: SnapAnalysis): Promise<SnapEventResult> {
    const base = { source, detected: true, analysis };
    if (!this.opts.enabled()) {
      return { ...base, status: "ignored", action: null, window: null, message: "Parmak şıklatma kapalı (Ayarlar)" };
    }
    const w = await activeWindow();
    if (!w.ok) {
      return { ...base, status: "ignored", action: null, window: null, message: w.error };
    }
    const window = { title: w.title, app: w.app, pid: w.pid };
    if (!isVideoWindow({ title: w.title, app: w.app })) {
      return {
        ...base,
        status: "ignored",
        action: null,
        window,
        message: `Aktif pencere video değil (${w.app || "?"}: ${w.title || "?"})`,
      };
    }
    const key = `${w.pid}|${w.app}|${w.title}`;
    if (this.state.key !== key) this.state = { key, fullscreen: false };
    const action: "F11" | "Esc" = this.state.fullscreen ? "Esc" : "F11";
    const plan = `Parmak şıklatma → ${action} (${w.app}: ${w.title})`;

    if (!this.opts.sec.liveMode) {
      audit({ model: "snap", action: "snap", command: plan, result: `dry-run: ${action} gönderilmedi`, decision: "dry_run", mode: this.opts.sec.mode });
      return { ...base, status: "dry_run", action, window, plan, message: `Dry-run: ${plan}` };
    }
    try {
      await sendKey(action);
      this.state.fullscreen = action === "F11";
      audit({ model: "snap", action: "snap", command: plan, result: `çalıştı: ${action} gönderildi`, decision: "auto", mode: this.opts.sec.mode });
      return { ...base, status: "executed", action, window, plan, message: `${action} gönderildi` };
    } catch (e) {
      const msg = (e as Error).message;
      audit({ model: "snap", action: "snap", command: plan, result: `hata: ${msg}`, decision: "error", mode: this.opts.sec.mode });
      return { ...base, status: "error", action, window, plan, message: msg };
    }
  }
}
