import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db";
import { Security } from "../src/security";
import { captureForVision, frameRegion, productionVisionDeps, resetVisionLock, runVision, stepRegion, visionRunning, type CapturedFrame, type RunVisionDeps } from "../src/vision-run";
import { SAME_SCREEN_REGION_SIZE } from "../src/desktop";
import { parseHyprClients, windowAtPoint, windowIdentity } from "../src/hypr-input";

/**
 * vision-run: `/vision/run`ın HTTP'siz üretim bağlaması.
 * Sahte capture/ask/apply ve gerçek `Security` (otomatik onay/ret) ile sürülür.
 */

const BOUNDS = { x: 0, y: 0, width: 1920, height: 1080 };
const frame = (tag = "A"): CapturedFrame => ({ base64: `RlJBTUUt${tag}`, mime: "image/png", width: 1280, height: 720 });

/** Kart geldiğinde otomatik karar veren Security. */
function autoSec(decision: "allow" | "deny" | "none") {
  const db = openDb(join(mkdtempSync(join(tmpdir(), "yaren-vrun-")), "t.db"));
  const cards: any[] = [];
  const sec: Security = new Security(
    db,
    (ev, data) => {
      if (ev !== "permission") return;
      cards.push(data);
      if (decision === "none") return;
      setTimeout(() => sec.decide((data as any).id, decision), 5);
    },
    5_000,
  );
  return { sec, cards };
}

const okProvider = () => ({ ok: true as const, provider: { base: "http://127.0.0.1:1", model: "m", fetch: (() => Promise.reject(new Error("çağrılmamalı"))) as any, headers: () => ({}) } });

function deps(over: Partial<RunVisionDeps> & { sec: Security }): RunVisionDeps {
  return {
    provider: okProvider,
    capture: async () => frame(),
    sameScreen: async () => true,
    windowAt: async () => "0xabc@0,0 1280x720",
    bounds: async () => BOUNDS,
    scale: async () => 1,
    ...over,
  } as RunVisionDeps;
}

beforeEach(() => resetVisionLock());

describe("runVision: kapılar (döngü başlamadan)", () => {
  test("hedef boşsa 400", async () => {
    const { sec } = autoSec("allow");
    const r = await runVision(deps({ sec }), { goal: "   " });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.status).toBe(400);
    expect(visionRunning()).toBe(false);
  });

  test("anahtar yoksa 400 ve HİÇBİR ŞEY yapılmaz (ne kare ne model)", async () => {
    const { sec } = autoSec("allow");
    let captured = 0;
    let asked = 0;
    const r = await runVision(
      deps({
        sec,
        provider: () => ({ ok: false, error: "Vision için Google API anahtarı yok. GOOGLE_API_KEY veya GEMINI_API_KEY ortam değişkenini ayarla." }),
        capture: async () => {
          captured++;
          return frame();
        },
        ask: (async () => {
          asked++;
          return '{"action":"done"}';
        }) as any,
      }),
      { goal: "bir şey yap" },
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.status).toBe(400);
    expect(r.error).toContain("GOOGLE_API_KEY");
    expect(captured).toBe(0);
    expect(asked).toBe(0);
    expect(visionRunning()).toBe(false);
  });

  test("eşzamanlı ikinci koşu 409 alır (tek döngü)", async () => {
    const { sec } = autoSec("allow");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = deps({
      sec,
      capture: async () => {
        await gate;
        return frame();
      },
      ask: (async () => '{"action":"done"}') as any,
    });
    const first = runVision(slow, { goal: "ilk" });
    await Bun.sleep(10);
    expect(visionRunning()).toBe(true);
    const second = await runVision(deps({ sec }), { goal: "ikinci" });
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.status).toBe(409);
    release();
    expect((await first).ok).toBe(true);
    expect(visionRunning()).toBe(false); // kilit bırakıldı
  });
});

describe("runVision: onay katmanı her adımda devrede", () => {
  test("onaylanan adım uygulanır (apply çağrılır, kart açılır)", async () => {
    const { sec, cards } = autoSec("allow");
    const applied: any[] = [];
    const r = await runVision(
      deps({
        sec,
        apply: (async (plans: any[]) => {
          applied.push(plans);
        }) as any,
        ask: (async () => (applied.length === 0 ? '{"action":"click","x":500,"y":250}' : '{"action":"done","answer":"bitti"}')) as any,
      }),
      { goal: "tıkla ve bitir" },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.result.reason).toBe("done");
    expect(r.result.answer).toBe("bitti");
    expect(r.applied).toBe(1);
    expect(r.cards).toBe(1);
    expect(applied).toHaveLength(1);
    expect(cards[0].summary).toContain("Tıkla");
  });

  test("reddedilen adım UYGULANMAZ ve otomatik tekrar denenmez", async () => {
    const { sec } = autoSec("deny");
    const applied: any[] = [];
    let asked = 0;
    const r = await runVision(
      deps({
        sec,
        apply: (async (plans: any[]) => {
          applied.push(plans);
        }) as any,
        ask: (async () => {
          asked++;
          return '{"action":"click","x":10,"y":10}';
        }) as any,
      }),
      { goal: "tıkla" },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.result.reason).toBe("denied");
    expect(applied).toHaveLength(0);
    expect(asked).toBe(1); // ikinci kez sormadı
  });

  test("ekran hiç değişmese bile ikinci tur planlanır ve type adımı uygulanır", async () => {
    const { sec } = autoSec("allow");
    const applied: any[] = [];
    let asked = 0;
    const full = {
      ok: true as const,
      backend: "portal" as const,
      mime: "image/jpeg" as const,
      base64: "RlJBTUUtQQ==",
      width: 1280,
      height: 720,
      out_width: 1280,
      out_height: 720,
      scale: 1,
      tried: [] as string[],
    };
    const unchanged = {
      ok: true as const,
      unchanged: true as const,
      backend: "portal" as const,
      width: 1280,
      height: 720,
      out_width: 1280,
      out_height: 720,
      scale: 1,
      tried: [] as string[],
    };
    const r = await runVision(
      deps({
        sec,
        // Üretim yakalaması: fresh istenmezse ekran "değişmedi" der (hep aynı ekran).
        capture: async () => captureForVision(async (o) => (o?.fresh ? full : unchanged)),
        target: async () => "42:0xabc",
        windowAt: async () => "0xabc@0,0 1280x720",
        apply: (async (plans: any[]) => {
          applied.push(plans);
        }) as any,
        ask: (async () => {
          asked++;
          if (asked === 1) return '{"action":"click","x":100,"y":100}';
          if (asked === 2) return '{"action":"type","text":"selam"}';
          return '{"action":"done","answer":"tamam"}';
        }) as any,
        maxRounds: 4,
      }),
      { goal: "tıkla ve yaz" },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.result.reason).toBe("done");
    expect(applied.map((p) => p.map((x: any) => x.kind).join("+"))).toEqual(["move+click", "type"]);
  });

  test("captureForVision: ekran değişmese bile taze kare ister (capture_failed yok)", async () => {
    const full = {
      ok: true as const,
      backend: "portal" as const,
      mime: "image/jpeg" as const,
      base64: "RlJBTUUtQQ==",
      width: 1280,
      height: 720,
      out_width: 1280,
      out_height: 720,
      scale: 1,
      tried: [] as string[],
    };
    const unchanged = {
      ok: true as const,
      unchanged: true as const,
      backend: "portal" as const,
      width: 1280,
      height: 720,
      out_width: 1280,
      out_height: 720,
      scale: 1,
      tried: [] as string[],
    };
    const seen: any[] = [];
    const f = await captureForVision(
      async (o) => {
        seen.push(o);
        return o?.fresh ? full : unchanged;
      },
    );
    expect(f.base64).toBe("RlJBTUUtQQ==");
    expect(seen.some((o) => o?.fresh === true)).toBe(true);
  });

  test("onaydan sonra ekran değiştiyse adım uygulanmaz, döngü yeni kareyle sürer", async () => {
    const { sec } = autoSec("allow");
    const applied: any[] = [];
    let asked = 0;
    let reads = 0;
    const r = await runVision(
      deps({
        sec,
        // click koruması: kart öncesi ve sonrası hedef pencere kimliği + geometrisi
        windowAt: async () => (++reads === 1 ? "0xabc@100,100 800x600" : "0xabc@120,100 800x600"),
        apply: (async (plans: any[]) => {
          applied.push(plans);
        }) as any,
        ask: (async () => {
          asked++;
          return asked === 1 ? '{"action":"click","x":500,"y":500}' : '{"action":"done","answer":"tamam"}';
        }) as any,
        maxRounds: 3,
      }),
      { goal: "git" },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(applied).toHaveLength(0); // bayat adım uygulanmadı
    expect(r.result.trail.some((t) => t.includes("ekran değişti"))).toBe(true);
    expect(r.result.reason).toBe("done");
  });
});

describe("runVision: kilit her yolda bırakılır", () => {
  test("yakalama hatası → capture_failed ve kilit serbest", async () => {
    const { sec } = autoSec("allow");
    const r = await runVision(
      deps({
        sec,
        capture: async () => {
          throw new Error("portal yok");
        },
      }),
      { goal: "x" },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.result.reason).toBe("capture_failed");
    expect(visionRunning()).toBe(false);
  });

  test("model hatası → model_error", async () => {
    const { sec } = autoSec("allow");
    const r = await runVision(
      deps({
        sec,
        ask: (async () => {
          throw new Error("429");
        }) as any,
      }),
      { goal: "x" },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.result.reason).toBe("model_error");
    expect(visionRunning()).toBe(false);
  });
});

/* ------------------------------ üretim fabrikası (smoke) ------------------------------ */

describe("productionVisionDeps: üretim bağımlılıkları", () => {
  test("tüm alanlar dolu ve apply bir fonksiyon", async () => {
    const { sec } = autoSec("none");
    const applier = (async () => {}) as any;
    const eps = productionVisionDeps({ sec, apply: applier });
    expect(typeof eps.provider).toBe("function");
    expect(typeof eps.capture).toBe("function");
    expect(typeof eps.sameScreen).toBe("function");
    expect(typeof eps.bounds).toBe("function");
    expect(typeof eps.scale).toBe("function");
    expect(typeof eps.apply).toBe("function");
    expect(eps.apply).toBe(applier);
    const p = eps.provider();
    expect(typeof p.ok).toBe("boolean"); // anahtar yoksa ok:false — yine de nesne döner
  });

  test("KDE oturumunda target TANIMSIZ (ydotool yolu expectTarget almaz)", async () => {
    const { sec } = autoSec("none");
    const eps = productionVisionDeps({ sec, hyprland: () => false });
    expect(eps.target).toBeUndefined();
  });

  test("Hyprland oturumunda target bağlanır", async () => {
    const { sec } = autoSec("none");
    const eps = productionVisionDeps({ sec, hyprland: () => true });
    expect(typeof eps.target).toBe("function");
  });

  test("resolveTarget verilirse target ona bağlanır", async () => {
    const { sec } = autoSec("none");
    const eps = productionVisionDeps({ sec, resolveTarget: async () => "42:0xabc" });
    expect(await eps.target?.()).toBe("42:0xabc");
  });
});

/* ------------------------------ hedef bölge seçimi ------------------------------ */

describe("stepRegion: hedef noktası olan adım bölge alır", () => {
  test("click → hedef noktası çevresinde 320x320 fiziksel bölge", () => {
    const r = stepRegion({ action: "click", x: 500, y: 500 }, { bounds: BOUNDS, scale: 1 });
    expect(r).not.toBeNull();
    // 1920x1080, grid 500/1000 → x=960, y=540
    expect(r!.point).toEqual({ x: 960, y: 540 });
    expect(r!.region.w).toBe(SAME_SCREEN_REGION_SIZE);
    expect(r!.region.h).toBe(SAME_SCREEN_REGION_SIZE);
    expect(r!.region.x).toBe(960 - 160);
    expect(r!.region.y).toBe(540 - 160);
  });

  test("ölçek uygulanır (scale=2 → fiziksel koordinat)", () => {
    const r = stepRegion({ action: "click", x: 500, y: 500 }, { bounds: BOUNDS, scale: 2 });
    expect(r!.point).toEqual({ x: 1920, y: 1080 });
  });

  test("type → hedef noktası YOK (bütün ekran koruması)", () => {
    expect(stepRegion({ action: "type", text: "merhaba" }, { bounds: BOUNDS, scale: 1 })).toBeNull();
  });

  test("scroll/done → hedef noktası YOK", () => {
    expect(stepRegion({ action: "scroll", dy: -300 }, { bounds: BOUNDS, scale: 1 })).toBeNull();
    expect(stepRegion({ action: "done" }, { bounds: BOUNDS, scale: 1 })).toBeNull();
  });
});

/* ------------------------------ bölge: fiziksel → kare pikseli ------------------------------ */

const BIG = { x: 0, y: 0, width: 2048, height: 1152 };
const SHOT = { width: 1280, height: 720 };

describe("frameRegion: fiziksel bölge kare pikseline çevrilir", () => {
  test("fiziksel x=2380, 1280x720 kare → bölge kare İÇİNDE (merkez ~740)", () => {
    // click plan koordinatı fiziksel: 2x ölçekli 2048 genişlikte x≈2380 üretilir.
    const grid = Math.round((1190 * 1000) / 2048); // mantıksal 1190 → fiziksel 2380
    const sr = stepRegion({ action: "click", x: grid, y: 500 }, { bounds: BIG, scale: 2 });
    expect(sr).not.toBeNull();
    expect(Math.abs(sr!.point.x - 2380)).toBeLessThanOrEqual(2); // fiziksel koordinat

    const fr = frameRegion(sr!.region, { bounds: BIG, scale: 2, frame: SHOT });
    expect(fr).not.toBeNull();
    // 2380 * (1280/4096) ≈ 743.75 → ~740
    expect(Math.abs(fr!.x + fr!.w / 2 - 740)).toBeLessThanOrEqual(10);
    // Bölge kare sınırları içinde kalmalı (taşma yok).
    expect(fr!.x).toBeGreaterThanOrEqual(0);
    expect(fr!.y).toBeGreaterThanOrEqual(0);
    expect(fr!.x + fr!.w).toBeLessThanOrEqual(SHOT.width);
    expect(fr!.y + fr!.h).toBeLessThanOrEqual(SHOT.height);
  });

  test("sağ-alt köşedeki hedef kareye kırpılır (taşma yok)", () => {
    const sr = stepRegion({ action: "click", x: 1000, y: 1000 }, { bounds: BIG, scale: 2 });
    const fr = frameRegion(sr!.region, { bounds: BIG, scale: 2, frame: SHOT });
    expect(fr).not.toBeNull();
    expect(fr!.x + fr!.w).toBeLessThanOrEqual(SHOT.width);
    expect(fr!.y + fr!.h).toBeLessThanOrEqual(SHOT.height);
    expect(fr!.w).toBeGreaterThan(0);
    expect(fr!.h).toBeGreaterThan(0);
  });

  test("kare boyutu yoksa null (uydurma bölge yok)", () => {
    const sr = stepRegion({ action: "click", x: 500, y: 500 }, { bounds: BIG, scale: 2 });
    expect(frameRegion(sr!.region, { bounds: BIG, scale: 2, frame: { width: 0, height: 0 } })).toBeNull();
  });
});

/* ------------------------------ click: hedef pencere kimliği + geometrisi ------------------------------ */

describe("runVision: click adımında piksel bölge koruması yerine hedef pencere kimliği + geometrisi", () => {
  test("aynı pencere ve geometri → click uygulanır (piksel karşılaştırması yapılmaz)", async () => {
    const { sec, cards } = autoSec("allow");
    const applied: any[] = [];
    const points: { x: number; y: number }[] = [];
    let sameCalls = 0;
    let asked = 0;
    const r = await runVision(
      deps({
        sec,
        // grid 500,250 → mantıksal (960, 270): iki okumada da aynı nokta
        windowAt: async (p) => {
          points.push(p);
          return "0xabc@100,100 800x600";
        },
        sameScreen: async () => {
          sameCalls++;
          return true;
        },
        apply: (async (plans: any[]) => {
          applied.push(plans);
        }) as any,
        ask: (async () => (++asked === 1 ? '{"action":"click","x":500,"y":250}' : '{"action":"done","answer":"ok"}')) as any,
        maxRounds: 3,
      }),
      { goal: "tıkla" },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(applied).toHaveLength(1);
    expect(cards).toHaveLength(1);
    expect(sameCalls).toBe(0); // piksel bölge koruması yok
    expect(points).toEqual([{ x: 960, y: 270 }, { x: 960, y: 270 }]); // kart öncesi + onay sonrası aynı nokta
  });

  test("geometri değişince click uygulanmaz", async () => {
    const { sec } = autoSec("allow");
    const applied: any[] = [];
    let asked = 0;
    let reads = 0;
    const r = await runVision(
      deps({
        sec,
        windowAt: async () => (++reads === 1 ? "0xabc@100,100 800x600" : "0xabc@140,100 800x600"),
        apply: (async (plans: any[]) => {
          applied.push(plans);
        }) as any,
        ask: (async () => (++asked === 1 ? '{"action":"click","x":500,"y":500}' : '{"action":"done","answer":"ok"}')) as any,
        maxRounds: 3,
      }),
      { goal: "tıkla" },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(applied).toHaveLength(0);
    expect(r.result.trail.some((t) => t.includes("ekran değişti"))).toBe(true);
  });

  test("kart sırasında pencere adresi değişirse click uygulanmaz", async () => {
    const { sec } = autoSec("allow");
    const applied: any[] = [];
    let asked = 0;
    let reads = 0;
    const r = await runVision(
      deps({
        sec,
        windowAt: async () => (++reads === 1 ? "0xabc@100,100 800x600" : "0xdef@100,100 800x600"),
        apply: (async (plans: any[]) => {
          applied.push(plans);
        }) as any,
        ask: (async () => (++asked === 1 ? '{"action":"click","x":500,"y":500}' : '{"action":"done","answer":"ok"}')) as any,
        maxRounds: 3,
      }),
      { goal: "tıkla" },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(applied).toHaveLength(0);
  });

  test("pencere bulunamazsa click uygulanmaz (kart açılmaz)", async () => {
    const { sec, cards } = autoSec("allow");
    const applied: any[] = [];
    let asked = 0;
    const r = await runVision(
      deps({
        sec,
        windowAt: async () => null,
        apply: (async (plans: any[]) => {
          applied.push(plans);
        }) as any,
        ask: (async () => '{"action":"click","x":500,"y":500}') as any,
      }),
      { goal: "tıkla" },
    );
    expect(r.ok).toBe(true);
    expect(applied).toHaveLength(0);
    expect(cards).toHaveLength(0);
  });
});

describe("hyprctl clients: tıklama noktasını içeren pencere (adres, at, size)", () => {
  test("ayrıştırma, nokta seçimi ve kimlik", () => {
    const clients = parseHyprClients(
      JSON.stringify([
        { address: "0x111", at: [0, 0], size: [800, 600] },
        { address: "0x222", at: [100, 100], size: [400, 300] },
        { address: "bozuk", at: [0, 0], size: [10, 10] },
      ]),
    )!;
    expect(clients).toHaveLength(2);
    // Noktayı içeren ilk pencere; üst üste binmişse listedeki son (üstteki) pencere.
    expect(windowAtPoint(clients, { x: 50, y: 50 })!.address).toBe("0x111");
    expect(windowAtPoint(clients, { x: 200, y: 150 })!.address).toBe("0x222");
    expect(windowAtPoint(clients, { x: 900, y: 900 })).toBeNull();
    expect(windowAtPoint(clients, { x: 500, y: 500 })!.address).toBe("0x111"); // 0x222 dışında
    expect(windowIdentity(clients[1])).toBe("0x222@100,100 400x300");
    expect(parseHyprClients("hyprctl: error")).toBeNull();
  });
});

/* ------------------------------ type/scroll: aktif pencere kimliği ------------------------------ */

describe("runVision: type/scroll adımında tam ekran piksel koruması yerine aktif pencere kimliği", () => {
  test("aynı pencereyse type uygulanır (piksel karşılaştırması yapılmaz)", async () => {
    const { sec } = autoSec("allow");
    const applied: any[] = [];
    let sameCalls = 0;
    let asked = 0;
    const r = await runVision(
      deps({
        sec,
        target: async () => "42:0xabc",
        sameScreen: async () => {
          sameCalls++;
          return true;
        },
        apply: (async (plans: any[]) => {
          applied.push(plans);
        }) as any,
        ask: (async () => (++asked === 1 ? '{"action":"type","text":"selam"}' : '{"action":"done","answer":"ok"}')) as any,
        maxRounds: 3,
      }),
      { goal: "yaz" },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(applied).toHaveLength(1);
    expect(sameCalls).toBe(0); // tam ekran piksel koruması yok
  });

  test("kart sırasında pencere değişirse type uygulanmaz", async () => {
    const { sec } = autoSec("allow");
    const applied: any[] = [];
    let asked = 0;
    let reads = 0;
    const r = await runVision(
      deps({
        sec,
        target: async () => (++reads === 1 ? "42:0xabc" : "42:0xdef"),
        apply: (async (plans: any[]) => {
          applied.push(plans);
        }) as any,
        ask: (async () => (++asked === 1 ? '{"action":"type","text":"selam"}' : '{"action":"done","answer":"ok"}')) as any,
        maxRounds: 3,
      }),
      { goal: "yaz" },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(applied).toHaveLength(0);
    expect(r.result.trail.some((t) => t.includes("ekran değişti"))).toBe(true);
  });

  test("scroll: aynı pencere uygulanır, pencere değişince uygulanmaz", async () => {
    for (const sameWindow of [true, false]) {
      const { sec } = autoSec("allow");
      const applied: any[] = [];
      let asked = 0;
      let reads = 0;
      const r = await runVision(
        deps({
          sec,
          target: async () => (sameWindow || ++reads === 1 ? "42:0xabc" : "42:0xdef"),
          apply: (async (plans: any[]) => {
            applied.push(plans);
          }) as any,
          ask: (async () => (++asked === 1 ? '{"action":"scroll","dy":-300}' : '{"action":"done","answer":"ok"}')) as any,
          maxRounds: 3,
        }),
        { goal: "kaydır" },
      );
      expect(r.ok).toBe(true);
      expect(applied).toHaveLength(sameWindow ? 1 : 0);
    }
  });

  test("aktif pencere alınamazsa type uygulanmaz", async () => {
    const { sec } = autoSec("allow");
    const applied: any[] = [];
    let asked = 0;
    const r = await runVision(
      deps({
        sec,
        target: async () => null,
        apply: (async (plans: any[]) => {
          applied.push(plans);
        }) as any,
        ask: (async () => '{"action":"type","text":"selam"}') as any,
      }),
      { goal: "yaz" },
    );
    expect(r.ok).toBe(true);
    expect(applied).toHaveLength(0);
  });
});
