import { afterEach, describe, expect, test } from "bun:test";
import {
  DEFAULT_STT_MIN_CONF,
  DEFAULT_VAD_RMS,
  checkFinal,
  finalConfidence,
  isLikelyForeign,
  sttLang,
  sttMinConfidence,
  vadRms,
} from "../src/stt-guard";

const KEYS = ["YAREN_STT_LANG", "YAREN_VAD_RMS", "YAREN_STT_MIN_CONF"];
const saved: Record<string, string | undefined> = {};

function setEnv(key: string, value: string | undefined) {
  if (!(key in saved)) saved[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

afterEach(() => {
  for (const k of KEYS) {
    if (k in saved) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
      delete saved[k];
    }
  }
});

describe("STT ayarları — env", () => {
  test("sttLang: varsayılan tr, YAREN_STT_LANG ile ezilir, geçersiz değer tr'ye döner", () => {
    setEnv("YAREN_STT_LANG", undefined);
    expect(sttLang()).toBe("tr");
    setEnv("YAREN_STT_LANG", "en");
    expect(sttLang()).toBe("en");
    setEnv("YAREN_STT_LANG", "auto");
    expect(sttLang()).toBe("auto");
    setEnv("YAREN_STT_LANG", "gecersiz dil!");
    expect(sttLang()).toBe("tr");
  });

  test("vadRms: varsayılan 400 (barge eşiğiyle uyumlu), 0 kapalı, geçersiz değer varsayılana döner", () => {
    setEnv("YAREN_VAD_RMS", undefined);
    expect(vadRms()).toBe(DEFAULT_VAD_RMS);
    expect(DEFAULT_VAD_RMS).toBe(400);
    setEnv("YAREN_VAD_RMS", "800");
    expect(vadRms()).toBe(800);
    setEnv("YAREN_VAD_RMS", "0");
    expect(vadRms()).toBe(0);
    setEnv("YAREN_VAD_RMS", "-5");
    expect(vadRms()).toBe(DEFAULT_VAD_RMS);
    setEnv("YAREN_VAD_RMS", "abc");
    expect(vadRms()).toBe(DEFAULT_VAD_RMS);
  });

  test("sttMinConfidence: varsayılan 0.3, YAREN_STT_MIN_CONF ile ezilir", () => {
    setEnv("YAREN_STT_MIN_CONF", undefined);
    expect(sttMinConfidence()).toBe(DEFAULT_STT_MIN_CONF);
    setEnv("YAREN_STT_MIN_CONF", "0.5");
    expect(sttMinConfidence()).toBe(0.5);
    setEnv("YAREN_STT_MIN_CONF", "0");
    expect(sttMinConfidence()).toBe(0);
    setEnv("YAREN_STT_MIN_CONF", "2");
    expect(sttMinConfidence()).toBe(1);
    setEnv("YAREN_STT_MIN_CONF", "abc");
    expect(sttMinConfidence()).toBe(DEFAULT_STT_MIN_CONF);
  });
});

describe("STT — güven skoru ve dil kapısı", () => {
  test("finalConfidence: skor yoksa null, varsa kelime güvenlerinin ortalaması", () => {
    expect(finalConfidence([])).toBeNull();
    expect(finalConfidence([["a", 0.2], ["b", 0.8]])).toBeCloseTo(0.5, 5);
    expect(finalConfidence([["a", Number.NaN], ["b", 0.9]])).toBeCloseTo(0.9, 5);
  });

  test("isLikelyForeign: bilinen İngilizce halüsinasyonları yakalar, Türkçe komutları bırakır", () => {
    expect(isLikelyForeign("Minimal", "tr")).toBe(true);
    expect(isLikelyForeign("Meadowway", "tr")).toBe(true);
    expect(isLikelyForeign("Not a way out of", "tr")).toBe(true);

    expect(isLikelyForeign("Yaren, terminali aç", "tr")).toBe(false);
    expect(isLikelyForeign("terminali ac", "tr")).toBe(false);
    expect(isLikelyForeign("spotify ac", "tr")).toBe(false);
    expect(isLikelyForeign("not al", "tr")).toBe(false);
    expect(isLikelyForeign("merhaba", "tr")).toBe(false);
    expect(isLikelyForeign("tamam", "tr")).toBe(false);
    // Dil kilidi kapalıysa (en/auto) dokunma
    expect(isLikelyForeign("Minimal", "en")).toBe(false);
    expect(isLikelyForeign("Not a way out of", "auto")).toBe(false);
  });

  test("checkFinal: sırayla VAD → dil → güven; skor yoksa güven kuralı uygulanmaz", () => {
    const base = { words: [["merhaba", 0.9]] as [string, number][], rms: 1000, vadThreshold: 400, minConfidence: 0.3, lang: "tr" };

    expect(checkFinal({ ...base, text: "merhaba", rms: 100 })).toMatchObject({ drop: true, reason: "vad" });
    expect(checkFinal({ ...base, text: "Minimal" })).toMatchObject({ drop: true, reason: "language" });
    expect(checkFinal({ ...base, text: "merhaba", words: [["merhaba", 0.1]] })).toMatchObject({
      drop: true,
      reason: "confidence",
    });

    expect(checkFinal({ ...base, text: "merhaba" }).drop).toBe(false);
    expect(checkFinal({ ...base, text: "merhaba", words: [] })).toEqual({ drop: false, confidence: null });
    expect(checkFinal({ ...base, text: "merhaba", rms: 100, vadThreshold: 0 }).drop).toBe(false);
    expect(checkFinal({ ...base, text: "Minimal", lang: "en" }).drop).toBe(false);
    expect(checkFinal({ ...base, text: "merhaba", words: [["merhaba", 0.1]], minConfidence: 0 }).drop).toBe(false);
  });
});
