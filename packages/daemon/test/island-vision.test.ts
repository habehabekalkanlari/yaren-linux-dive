import { describe, expect, test } from "bun:test";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("Ada maskot — 'ekran:' composer komutu ve görsel koşu durumu", () => {
  test("'ekran:' önekli mesaj görsel hedefe, diğerleri sohbete ayrılır", async () => {
    const { parseIslandComposerMessage } = await import("../../ui/src/islandVisionLogic.ts");

    expect(parseIslandComposerMessage("ekran: hesap makinesini aç")).toEqual({
      kind: "vision",
      goal: "hesap makinesini aç",
    });
    expect(parseIslandComposerMessage("  ekran:aç  ")).toEqual({ kind: "vision", goal: "aç" });
    expect(parseIslandComposerMessage("ekran:")).toEqual({ kind: "vision", goal: "" });
    expect(parseIslandComposerMessage("merhaba")).toEqual({ kind: "chat", text: "merhaba" });
    expect(parseIslandComposerMessage(" ekrana bak ")).toEqual({ kind: "chat", text: "ekrana bak" });
    expect(parseIslandComposerMessage("Ekran: aç")).toEqual({ kind: "chat", text: "Ekran: aç" });
  });

  test("koşu POST /vision/run'a sadece hedefi yollar; uzun koşu zaman aşımına takılmaz", async () => {
    const { runIslandVision } = await import("../../ui/src/islandVisionLogic.ts");
    const calls: any[] = [];
    const statuses: string[] = [];
    let release!: (v: any) => void;
    const pending = new Promise((r) => (release = r));
    const fetcher = async (path: string, opts?: any) => {
      calls.push({ path, opts });
      return pending;
    };

    const done = runIslandVision("hesap makinesini aç", fetcher as any, (s) => statuses.push(s));
    expect(statuses).toEqual(["ekrana bakıyorum"]);
    expect(calls).toEqual([{ path: "/vision/run", opts: { body: { goal: "hesap makinesini aç" }, timeoutMs: 0 } }]);

    release({ ok: true, reason: "done", answer: "hesap makinesi açıldı", applied: 2 });
    expect(await done).toContain("2 adım");
    expect(statuses).toHaveLength(2);
    expect(statuses[1]).toContain("2 adım");
    expect(statuses[1]).toContain("hesap makinesi açıldı");
  });

  test("sonuç özeti uygulanan adım sayısı + cevap veya hata nedenini taşır", async () => {
    const { visionStatusSummary } = await import("../../ui/src/islandVisionLogic.ts");

    expect(visionStatusSummary({ ok: true, reason: "done", answer: "iş bitti", applied: 3 })).toBe(
      "3 adım · iş bitti",
    );
    expect(visionStatusSummary({ ok: false, error: "API anahtarı yok", applied: 0 })).toBe(
      "0 adım · hata: API anahtarı yok",
    );
    expect(
      visionStatusSummary({ ok: false, reason: "screen_changed", message: "Ekran değişti", applied: 1 }),
    ).toBe("1 adım · hata: Ekran değişti (screen_changed)");
    expect(visionStatusSummary({ ok: false, error: "goal: metin gerekli" })).toBe(
      "0 adım · hata: goal: metin gerekli",
    );
  });

  test("daemon/ağ hatası maskotta hata özetine dönüşür; durum takılı kalmaz", async () => {
    const { runIslandVision } = await import("../../ui/src/islandVisionLogic.ts");
    const statuses: string[] = [];
    const summary = await runIslandVision(
      "bir şey aç",
      (async () => {
        throw new Error("daemon kapalı");
      }) as any,
      (s) => statuses.push(s),
    );
    expect(statuses[0]).toBe("ekrana bakıyorum");
    expect(statuses[1]).toBe("0 adım · hata: daemon kapalı");
    expect(summary).toBe("0 adım · hata: daemon kapalı");
  });

  test("farklı durumlar sırayla maskot durumunu günceller", async () => {
    const { createIslandVisionStatus } = await import("../../ui/src/islandVisionLogic.ts");
    const seen: string[] = [];
    const status = createIslandVisionStatus((s) => seen.push(s));
    const done = status.run("x", (async () => {
      await sleep(15);
      return { ok: true, reason: "done", answer: "tamam", applied: 1 };
    }) as any);
    expect(seen).toEqual(["ekrana bakıyorum"]);
    await done;
    expect(seen).toEqual(["ekrana bakıyorum", "1 adım · tamam"]);
  });

  test("Ada mevcut görünümü ve izin kartı akışı korunur; görsel durum yokken satır görünmez", async () => {
    (globalThis as any).location ??= { protocol: "http:", host: "127.0.0.1:4096" };
    (globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
    const renderToStaticMarkup = (await import("../../ui/node_modules/react-dom/server.bun.js")).renderToStaticMarkup;
    const { createElement } = await import("../../ui/node_modules/react/index.js");
    const { Island } = await import("../../ui/src/components/Island.tsx");
    const html = renderToStaticMarkup(createElement(Island));
    expect(html).toContain('aria-label="Yaren Ada"');
    expect(html).toContain("island-pill");
    expect(html).not.toContain("ekrana bakıyorum");
  });
});
