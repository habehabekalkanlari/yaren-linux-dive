import { describe, test, expect, afterEach, spyOn } from "bun:test";
import { BargeDetector, pcmRmsS16le } from "../src/voice-ear";

const W = 30; // pencere süresi (ms)

/** Sahte saatle TTS aç/kapat ve pencere besleyen yardımcı. */
function driver() {
  const det = new BargeDetector();
  let t = 0;
  det.setTtsSpeaking(true, t);
  return {
    det,
    /** `ms` süre boyunca sabit `rms` pencereleri besle; tetiklenen pencere sayısını döndür. */
    feed(rms: number, ms: number): number {
      let hits = 0;
      for (let i = 0; i < ms; i += W) {
        if (det.pushWindow(rms, t)) hits++;
        t += W;
      }
      return hits;
    },
    feedWindows(rms: number, n: number): number {
      return this.feed(rms, n * W);
    },
    /** Her pencere için ayrı RMS ver. */
    feedList(rmsList: number[]): number {
      let hits = 0;
      for (const rms of rmsList) {
        if (det.pushWindow(rms, t)) hits++;
        t += W;
      }
      return hits;
    },
    setTts(on: boolean) {
      det.setTtsSpeaking(on, t);
    },
  };
}

/** s16le PCM üret: her örnek ±genlik (işaret sırayla). */
function pcmConstant(amplitude: number, samples: number): Uint8Array {
  const buf = new ArrayBuffer(samples * 2);
  const view = new DataView(buf);
  for (let i = 0; i < samples; i++) view.setInt16(i * 2, i % 2 === 0 ? amplitude : -amplitude, true);
  return new Uint8Array(buf);
}

const savedEnv: Record<string, string | undefined> = {};
afterEach(() => {
  for (const k of ["YAREN_BARGE_RATIO", "YAREN_BARGE_HOLD_MS", "YAREN_BARGE_WINDOWS", "YAREN_BARGE_MIN_ABOVE", "YAREN_BARGE_DEBUG"]) {
    if (k in savedEnv) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
      delete savedEnv[k];
    }
  }
});
function setEnv(key: string, value: string) {
  if (!(key in savedEnv)) savedEnv[key] = process.env[key];
  process.env[key] = value;
}

describe("barge-in — RMS ölçümü", () => {
  test("sessiz PCM → 0", () => {
    expect(pcmRmsS16le(new Uint8Array(960))).toBe(0);
  });

  test("sabit genlikli PCM → genlik", () => {
    const rms = pcmRmsS16le(pcmConstant(2000, 480));
    expect(rms).toBeGreaterThan(1990);
    expect(rms).toBeLessThan(2010);
  });

  test("tek tuhaf bayt yok sayılır, boş girdi 0", () => {
    expect(pcmRmsS16le(new Uint8Array(0))).toBe(0);
    expect(pcmRmsS16le(new Uint8Array([0x00]))).toBe(0);
  });
});

describe("barge-in — BargeDetector", () => {
  test("sadece yankı (RMS 1400): tetiklenmez", () => {
    const d = driver();
    expect(d.feed(1400, 60 * W)).toBe(0);
  });

  test("yankı + kullanıcı sesi (birleşik RMS 2500): tam bir kez tetiklenir", () => {
    const d = driver();
    expect(d.feed(1400, 500)).toBe(0); // taban ~1400, eşik 1400*1.3=1820
    const hits = d.feed(2500, 30 * W); // 2500 > 1820, 200 ms üst üste
    expect(hits).toBe(1);
  });

  test("kısa tık (3-4 pencere yüksek, gerisi düşük): tetiklenmez", () => {
    const d = driver();
    d.feed(1400, 500);
    expect(d.feedWindows(2500, 4)).toBe(0); // 4 yüksek < 6
    expect(d.feed(1400, 10 * W)).toBe(0);
    expect(d.feedWindows(2500, 3)).toBe(0); // 3 yüksek < 6
    expect(d.feed(1400, 10 * W)).toBe(0);
  });

  test("aralıklı yüksek pencereler: 10 pencerede 6 üstü olunca tetiklenir", () => {
    const d = driver();
    d.feed(1400, 500); // taban 1400, eşik 1820
    // yüksek, yüksek, düşük, ... → 10 pencerede en az 6 yüksek
    expect(d.feedList([2500, 2500, 1400, 2500, 2500, 1400, 2500, 2500, 1400, 2500])).toBe(1);
  });

  test("kilitleme süresi içinde yüksek ses (ilk 500 ms): tetiklenmez", () => {
    const d = driver();
    expect(d.feed(2500, 500)).toBe(0);
    expect(d.feed(1400, 40 * W)).toBe(0); // taban 2500 → eşik 4000
  });

  test("ilk 500 ms sessizlik, sonra yankı 1400: tetiklenmez, taban yankıdan ölçülür", () => {
    const d = driver();
    expect(d.feed(100, 500)).toBe(0); // sessizlik: RMS <= 400, taban örneği sayılmaz
    expect(d.feed(1400, 50 * W)).toBe(0); // taban 1400, eşik 1820
    // Taban gerçekten 1400 ise 2500 tetikler (sessizlikten 500 ölçülse eşik 800 olurdu ve 1400 de tetiklerdi).
    expect(d.feed(2500, 20 * W)).toBe(1);
  });

  test("TTS kapalıyken yüksek ses: tetiklenmez", () => {
    const det = new BargeDetector();
    for (let i = 0; i < 100; i++) expect(det.pushWindow(3000, i * W)).toBe(false);
  });

  test("TTS bitince taban sıfırlanır; yeni TTS yeni taban ölçer", () => {
    const d = driver();
    d.feed(2500, 500); // yeni taban 2500
    d.feed(1400, 30 * W);
    d.setTts(false);
    d.feed(3000, 5 * W); // TTS yok: yok sayılır
    d.setTts(true);
    expect(d.feed(1400, 500)).toBe(0); // yeni taban 1400
    expect(d.feed(2500, 20 * W)).toBe(1);
  });

  test("YAREN_BARGE_RATIO eşiği değiştirir", () => {
    setEnv("YAREN_BARGE_RATIO", "2.5"); // eşik 3500
    const d = driver();
    d.feed(1400, 500);
    expect(d.feed(3000, 30 * W)).toBe(0);
  });

  test("YAREN_BARGE_WINDOWS ve YAREN_BARGE_MIN_ABOVE oy eşiklerini değiştirir", () => {
    setEnv("YAREN_BARGE_WINDOWS", "3");
    setEnv("YAREN_BARGE_MIN_ABOVE", "2");
    const d = driver();
    d.feed(1400, 500);
    expect(d.feedList([2500, 1400])).toBe(0); // 2 pencerede 1 yüksek < 2
    expect(d.feedList([2500])).toBe(1); // son 3 pencerede 2 yüksek → tetik
  });
});

describe("barge-in — debug logu", () => {
  function captureLogs() {
    const spy = spyOn(console, "log").mockImplementation(() => {});
    return {
      lines: () => spy.mock.calls.map((c) => String(c[0])).filter((s) => s.startsWith("[barge]")),
      restore: () => spy.mockRestore(),
    };
  }

  test("YAREN_BARGE_DEBUG kapalıyken log yazılmaz", () => {
    const cap = captureLogs();
    try {
      const d = driver();
      d.feed(1400, 500);
      d.feed(2500, 30 * W);
      d.setTts(false);
      expect(cap.lines()).toEqual([]);
    } finally {
      cap.restore();
    }
  });

  test("YAREN_BARGE_DEBUG=1: taban, 500ms, tetik ve bitiş logları yazılır", () => {
    setEnv("YAREN_BARGE_DEBUG", "1");
    const cap = captureLogs();
    try {
      const d = driver();
      d.feed(1400, 500);
      d.feed(1400, 2 * W); // taban hazır (1400, eşik 1820)
      d.feed(2500, 20 * W); // tetik
      d.setTts(false);
      const logs = cap.lines();
      const find = (s: string) => logs.find((l) => l.includes(s));
      expect(find("taban hazır")).toContain("taban=1400");
      expect(find("taban hazır")).toContain("eşik=1820");
      expect(find("taban hazır")).toContain("oran=1.3");
      expect(find("taban hazır")).toContain("pencere=10");
      expect(find("taban hazır")).toContain("min=6");
      expect(find("500ms: en yüksek RMS=")).toBeDefined();
      expect(find("tetiklendi")).toContain("RMS=2500");
      expect(find("tetiklendi")).toContain("eşik=1820");
      expect(find("tetiklendi")).toContain("oy=");
      expect(find("TTS bitti")).toContain("tetik=evet");
      expect(find("TTS bitti")).toContain("en yüksek RMS=2500");
    } finally {
      cap.restore();
    }
  });
});
