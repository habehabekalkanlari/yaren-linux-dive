import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  normalizeGuideText,
  isPasswordRole,
  findGuideTarget,
  lookupGuide,
  guideSpeechText,
  guideRolePriority,
  isGuideTargetTooBroad,
  isActionableGuideRole,
  type GuideNode,
} from "../src/guide";
import { ROOT, startDaemon, post, readSse } from "./helpers";
import {
  GUIDE_OVERLAY_TITLE,
  GUIDE_OVERLAY_TTL_MS,
  guideOverlayLocalRect,
  guideCalloutPlacement,
  shouldShowGuideOverlay,
  buildGuideOverlayHtml,
} from "../../desktop/guide-overlay-policy.mjs";

async function freePort(): Promise<number> {
  const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("x") });
  const port = s.port;
  s.stop(true);
  return port;
}

const TREE: GuideNode[] = [
  { name: "Şifre", description: "Parola alanı", role: "password text", x: 100, y: 100, width: 200, height: 32 },
  { name: "Ayarlar", description: "", role: "push button", x: 420, y: 180, width: 96, height: 34 },
  { name: "Güç Çıkışı", description: "Oturumu kapat", role: "menu item", x: 800, y: 600, width: 160, height: 28 },
  { name: "Şifre Değiştir", description: "", role: "push button", x: 300, y: 400, width: 140, height: 30 },
  { name: "Yardım", description: "Çevrimiçi yardım", role: "link", x: 10, y: 10, width: 60, height: 20 },
];

describe("Guide — Türkçe duyarsız eşleşme", () => {
  test("normalizeGuideText Türkçe karakter ve büyük/küçük harfi eşitler", () => {
    expect(normalizeGuideText("İÇERİK ŞİFRE ĞÜÖÇ")).toBe("icerik sifre guoc");
    expect(normalizeGuideText("Ayarlar")).toBe(normalizeGuideText("AYARLAR"));
    expect(normalizeGuideText("Çıkış")).toBe("cikis");
    expect(normalizeGuideText("  Şifre   Değiştir  ")).toBe("sifre degistir");
  });

  test("Türkçe karakterli isim ve sorgu eşleşir: Ayarlar, Çıkış, Yardım", () => {
    expect(findGuideTarget(TREE, "ayarlar")).toMatchObject({ found: true, name: "Ayarlar", x: 420, y: 180, width: 96, height: 34 });
    expect(findGuideTarget(TREE, "ÇIKIŞ")).toMatchObject({ found: true, name: "Güç Çıkışı" });
    expect(findGuideTarget(TREE, "yardim")).toMatchObject({ found: true, name: "Yardım" });
    expect(findGuideTarget(TREE, "şifre değiştir")).toMatchObject({ found: true, name: "Şifre Değiştir" });
  });

  test("açıklama eşleşmesi ve bulunamama", () => {
    expect(findGuideTarget(TREE, "oturumu")).toMatchObject({ found: true, name: "Güç Çıkışı" });
    expect(findGuideTarget(TREE, "olmayan düğme")).toEqual({ found: false });
    expect(findGuideTarget(TREE, "   ")).toEqual({ found: false });
  });
});

describe("Guide — şifre alanları asla listelenmez/işaretlenmez", () => {
  test("password rolü tespit edilir", () => {
    expect(isPasswordRole("password text")).toBe(true);
    expect(isPasswordRole("password")).toBe(true);
    expect(isPasswordRole("Parola")).toBe(true);
    expect(isPasswordRole("push button")).toBe(false);
  });

  test("şifre alanı adı eşleşse bile seçilmez", () => {
    const nodes: GuideNode[] = [
      { name: "Ayarlar", role: "password text", x: 1, y: 2, width: 30, height: 30 },
      { name: "Ayarlar", role: "entry", x: 50, y: 60, width: 80, height: 24 },
    ];
    expect(findGuideTarget(nodes, "ayarlar")).toMatchObject({ found: true, role: "entry", x: 50, y: 60 });
    expect(findGuideTarget([nodes[0]], "ayarlar")).toEqual({ found: false });
  });
});

describe("Guide — konuşma metni", () => {
  test("bulundu: 'Ayarlar burada.' / bulunamadı: 'Bulamadım.'", () => {
    expect(guideSpeechText({ found: true, name: "Ayarlar", role: "push button", x: 0, y: 0, width: 10, height: 10 })).toBe("Ayarlar burada.");
    expect(guideSpeechText({ found: false })).toBe("Bulamadım.");
  });
});

describe("Guide — mock ağaçla lookup ve /guide endpoint", () => {
  test("lookupGuide mock JSON'dan bulur", async () => {
    const r = await lookupGuide("ayarlar", { env: { YAREN_GUIDE_MOCK_JSON: JSON.stringify(TREE) } });
    expect(r).toMatchObject({ found: true, name: "Ayarlar", role: "push button", x: 420, y: 180, width: 96, height: 34 });
  });

  test("lookupGuide mock dosyasından bulur, bozuk dosyada çökmez", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-guide-"));
    const good = join(dir, "tree.json");
    const bad = join(dir, "bad.json");
    writeFileSync(good, JSON.stringify({ nodes: TREE }));
    writeFileSync(bad, "{bozuk");
    try {
      expect(await lookupGuide("cikis", { env: { YAREN_GUIDE_MOCK_FILE: good } })).toMatchObject({ found: true, name: "Güç Çıkışı" });
      expect(await lookupGuide("ayarlar", { env: { YAREN_GUIDE_MOCK_FILE: bad } })).toEqual({ found: false });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("POST /guide bulunan öğeyi döndürür, SSE 'guide' olayı yayınlar; bulunamayınca found:false", async () => {
    const port = await freePort();
    const d = await startDaemon({
      port,
      providerPorts: [await freePort(), await freePort(), await freePort()],
      env: { YAREN_GUIDE_MOCK_JSON: JSON.stringify(TREE) },
    });
    try {
      const sse = await fetch(`${d.base}/events`);
      const foundRes = await post(d.base, "/guide", { query: "AYARLAR" });
      expect(foundRes.status).toBe(200);
      expect(await foundRes.json()).toMatchObject({ found: true, name: "Ayarlar", x: 420, y: 180 });
      const events = await readSse(sse, undefined, (ev) => ev === "guide");
      const guideEv = events.find((e) => e.ev === "guide");
      expect(guideEv?.data).toMatchObject({ found: true, name: "Ayarlar", query: "AYARLAR" });

      const missRes = await post(d.base, "/guide", { query: "yok böyle bir şey" });
      expect(missRes.status).toBe(200);
      expect(await missRes.json()).toEqual({ found: false });

      const emptyRes = await post(d.base, "/guide", { query: "   " });
      expect(emptyRes.status).toBe(400);
    } finally {
      await d.stop();
    }
  }, 20000);
});

describe("Guide — sıralama: eşleşme, rol önceliği, küçük alan", () => {
  test("window + button aynı isimdeyken button seçilir", () => {
    const nodes: GuideNode[] = [
      { name: "Yeni sohbet", role: "window", x: 0, y: 0, width: 2304, height: 1200 },
      { name: "Yeni sohbet", role: "push button", x: 40, y: 70, width: 140, height: 34 },
    ];
    expect(findGuideTarget(nodes, "Yeni sohbet")).toMatchObject({ found: true, role: "push button", x: 40, y: 70 });
  });

  test("tam eşleşme kısmi eşleşmeyi yener (daha büyük alanlı olsa bile)", () => {
    const nodes: GuideNode[] = [
      { name: "Yeni sohbet", role: "push button", x: 10, y: 10, width: 100, height: 30 },
      { name: "Yeni", role: "push button", x: 300, y: 300, width: 400, height: 120 },
    ];
    expect(findGuideTarget(nodes, "yeni")).toMatchObject({ found: true, name: "Yeni", width: 400 });
  });

  test("rol önceliği: push button > menu item > link > check box > text/entry > list item > panel/tab panel > window/frame", () => {
    const order = ["push button", "menu item", "link", "check box", "entry", "list item", "tab panel", "window"];
    const prios = order.map(guideRolePriority);
    for (let i = 1; i < prios.length; i++) expect(prios[i]).toBeGreaterThan(prios[i - 1]);
    expect(guideRolePriority("button")).toBe(guideRolePriority("push button"));
    expect(guideRolePriority("text")).toBeLessThan(guideRolePriority("list item"));
    expect(guideRolePriority("frame")).toBeGreaterThanOrEqual(guideRolePriority("window"));
    const nodes: GuideNode[] = [
      { name: "Ayarlar", role: "link", x: 0, y: 0, width: 30, height: 16 },
      { name: "Ayarlar", role: "push button", x: 100, y: 100, width: 220, height: 50 },
    ];
    expect(findGuideTarget(nodes, "ayarlar")).toMatchObject({ found: true, role: "push button" });
  });

  test("aynı eşleşme + aynı rolde küçük alan kazanır", () => {
    const nodes: GuideNode[] = [
      { name: "Kaydet", role: "button", x: 0, y: 0, width: 400, height: 100 },
      { name: "Kaydet", role: "button", x: 50, y: 50, width: 80, height: 30 },
    ];
    expect(findGuideTarget(nodes, "kaydet")).toMatchObject({ found: true, width: 80, height: 30 });
  });
});

describe("Guide — kendine gönderme ve zayıf eşleşme filtresi", () => {
  test("curl içeren tab adı eşleşme sayılmaz, found:false", () => {
    const name = 'curl -s -X POST http://127.0.0.1:4096/guide -H \'content-type: application/json\' -d \'{"query":"Yeni sohbet"}\'';
    const nodes: GuideNode[] = [{ name, role: "tab", x: 0, y: 0, width: 700, height: 30 }];
    expect(findGuideTarget(nodes, "Yeni sohbet")).toEqual({ found: false });
    const slashNodes: GuideNode[] = [{ name: 'POST /guide {"query":"Yeni sohbet"}', role: "tab", x: 5, y: 5, width: 200, height: 30 }];
    expect(findGuideTarget(slashNodes, "Yeni sohbet")).toEqual({ found: false });
  });

  test("ad aranan metnin 4 katından uzunsa zayıf eşleşme: found:false", async () => {
    const longName = `${"x".repeat(40)} Yeni sohbet ${"y".repeat(170)}`;
    const nodes: GuideNode[] = [{ name: longName, role: "button", x: 10, y: 10, width: 100, height: 30 }];
    expect(longName.length).toBeGreaterThan("Yeni sohbet".length * 4);
    expect(findGuideTarget(nodes, "Yeni sohbet")).toEqual({ found: false });
    const r = await lookupGuide("Yeni sohbet", { env: { YAREN_GUIDE_MOCK_JSON: JSON.stringify(nodes) } });
    expect(r).toEqual({ found: false });
    expect(guideSpeechText(r)).toBe("Bulamadım.");
  });

  test("tam ve başlangıç eşleşmeleri eşikten etkilenmez; normal 'Yeni sohbet' button bulunur", () => {
    const prefixName = `Yeni sohbet ${"a".repeat(120)}`;
    const prefixNodes: GuideNode[] = [{ name: prefixName, role: "button", x: 30, y: 40, width: 120, height: 30 }];
    expect(findGuideTarget(prefixNodes, "Yeni sohbet")).toMatchObject({ found: true, role: "button" });
    const nodes: GuideNode[] = [{ name: "Yeni sohbet", role: "button", x: 150, y: 60, width: 120, height: 32 }];
    expect(findGuideTarget(nodes, "Yeni sohbet")).toMatchObject({ found: true, name: "Yeni sohbet", role: "button", x: 150, y: 60 });
  });

  test("genel kural: komut/JSON görünümlü ad aranan metni içeriyorsa atlanır", () => {
    const nodes: GuideNode[] = [{ name: 'bun run x -> {"query":"Yeni sohbet"}', role: "tab", x: 5, y: 5, width: 300, height: 30 }];
    expect(findGuideTarget(nodes, "Yeni sohbet")).toEqual({ found: false });
  });
});

describe("Guide — yalnızca eyleme dönük roller", () => {
  test("label/static text/paragraph/heading eşleşmesi sayılmaz, found:false ve 'Bulamadım.'", async () => {
    for (const role of ["label", "static text", "paragraph", "heading"]) {
      expect(isActionableGuideRole(role)).toBe(false);
      const nodes: GuideNode[] = [{ name: "Yeni sohbet", role, x: 120, y: 40, width: 80, height: 24 }];
      expect(findGuideTarget(nodes, "Yeni sohbet")).toEqual({ found: false });
    }
    const r = await lookupGuide("Yeni sohbet", {
      env: { YAREN_GUIDE_MOCK_JSON: JSON.stringify([{ name: "Yeni sohbet", role: "label", x: 120, y: 40, width: 80, height: 24 }]) },
    });
    expect(r).toEqual({ found: false });
    expect(guideSpeechText(r)).toBe("Bulamadım.");
  });

  test("button + label aynı metinde button seçilir", () => {
    for (const role of ["push button", "button", "menu item", "link", "check box", "radio", "text", "entry", "list item", "tab", "combo box"]) {
      expect(isActionableGuideRole(role)).toBe(true);
    }
    const nodes: GuideNode[] = [
      { name: "Yeni sohbet", role: "label", x: 10, y: 10, width: 40, height: 16 },
      { name: "Yeni sohbet", role: "push button", x: 520, y: 90, width: 120, height: 32 },
    ];
    expect(findGuideTarget(nodes, "Yeni sohbet")).toMatchObject({ found: true, role: "push button", x: 520, y: 90 });
  });
});

describe("Guide — noCoords koruması", () => {
  test("0,0 koordinatlı button noCoords:true, overlay çizilmez", async () => {
    const nodes: GuideNode[] = [{ name: "Close Tab", role: "button", x: 0, y: 0, width: 24, height: 24 }];
    const r = await lookupGuide("Close Tab", { env: { YAREN_GUIDE_MOCK_JSON: JSON.stringify(nodes) } });
    expect(r).toMatchObject({ found: true, name: "Close Tab", role: "button", noCoords: true });
    expect(shouldShowGuideOverlay(r)).toBe(false);
    expect(guideSpeechText(r)).toBe("Bulamadım.");
  });

  test("0,0'dan farklı gerçek koordinatta noCoords yok ve overlay gösterilir", async () => {
    const nodes: GuideNode[] = [{ name: "Close Tab", role: "button", x: 735, y: 1, width: 24, height: 24 }];
    const r = await lookupGuide("Close Tab", { env: { YAREN_GUIDE_MOCK_JSON: JSON.stringify(nodes) } });
    expect(r).toMatchObject({ found: true, x: 735, y: 1 });
    expect((r as any).noCoords).toBeUndefined();
    expect(shouldShowGuideOverlay(r)).toBe(true);
  });
});

describe("Guide — çok geniş öğe (tooBroad) koruması", () => {
  test("ekranın %40'ından büyük pencere tooBroad:true; overlay çizilmez, sesli metin özel", async () => {
    const nodes: GuideNode[] = [
      { name: "Yeni sohbet", role: "window", x: 0, y: 0, width: 2304, height: 1200 },
    ];
    const r = await lookupGuide("Yeni sohbet", {
      env: { YAREN_GUIDE_MOCK_JSON: JSON.stringify(nodes), YAREN_SCREEN_GEOMETRY: "2304x1296" },
    });
    expect(r).toMatchObject({ found: true, role: "window", tooBroad: true });
    expect(shouldShowGuideOverlay(r)).toBe(false);
    expect(guideSpeechText(r)).toBe("Yeni sohbet penceresini buldum ama düğmeyi göremiyorum.");
    expect(isGuideTargetTooBroad({ width: 400, height: 1000 }, { width: 1000, height: 1000 })).toBe(false);
    expect(isGuideTargetTooBroad({ width: 401, height: 1000 }, { width: 1000, height: 1000 })).toBe(true);
  });

  test("aynı isimde küçük button varsa button seçilir ve tooBroad olmaz", async () => {
    const nodes: GuideNode[] = [
      { name: "Yeni sohbet", role: "window", x: 0, y: 0, width: 2304, height: 1200 },
      { name: "Yeni sohbet", role: "button", x: 50, y: 80, width: 120, height: 32 },
    ];
    const r = await lookupGuide("Yeni sohbet", {
      env: { YAREN_GUIDE_MOCK_JSON: JSON.stringify(nodes), YAREN_SCREEN_GEOMETRY: "2304x1296" },
    });
    expect(r).toMatchObject({ found: true, role: "button", width: 120 });
    expect((r as any).tooBroad).toBeUndefined();
    expect(shouldShowGuideOverlay(r)).toBe(true);
  });

  test("POST /guide ve SSE tooBroad:true döner", async () => {
    const port = await freePort();
    const nodes: GuideNode[] = [{ name: "Yeni sohbet", role: "window", x: 0, y: 0, width: 2304, height: 1200 }];
    const d = await startDaemon({
      port,
      providerPorts: [await freePort(), await freePort(), await freePort()],
      env: { YAREN_GUIDE_MOCK_JSON: JSON.stringify(nodes), YAREN_SCREEN_GEOMETRY: "2304x1296" },
    });
    try {
      const sse = await fetch(`${d.base}/events`);
      const res = await post(d.base, "/guide", { query: "Yeni sohbet" });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toMatchObject({ found: true, tooBroad: true });
      expect(shouldShowGuideOverlay(body)).toBe(false);
      const events = await readSse(sse, undefined, (ev) => ev === "guide");
      expect(events.find((e) => e.ev === "guide")?.data).toMatchObject({ found: true, tooBroad: true });
    } finally {
      await d.stop();
    }
  }, 20000);
});

describe("Guide — overlay politikası", () => {
  test("şeffaf click-through overlay 5 sn, çerçeve öğe boyutunda, etiket yanda ve sınırlı", () => {
    expect(GUIDE_OVERLAY_TTL_MS).toBe(5000);
    expect(GUIDE_OVERLAY_TITLE).toContain("Guide");
    const local = guideOverlayLocalRect({ x: 420, y: 180, width: 96, height: 34 }, { x: 0, y: 0, width: 1920, height: 1080 });
    expect(local).toEqual({ x: 420, y: 180, width: 96, height: 34 });
    const callout = guideCalloutPlacement(local, { width: 1920, height: 1080 });
    expect(callout).toMatchObject({ side: "right", left: 528, top: 181, maxWidth: 240 });
    const html = buildGuideOverlayHtml({ name: "<script>alert(1)</script> Ayarlar", role: "push button" }, local, { width: 1920, height: 1080 });
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; Ayarlar");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("pointer-events:none");
    expect(html).toContain("Escape");
    expect(html).toContain("data-guide-box");
    expect(html).toContain("data-guide-side=\"right\"");
    expect(html).toContain("max-width:240px");
  });

  test("tooBroad veya geçersiz hedefte overlay gösterilmez", () => {
    const base = { found: true, name: "X", role: "window", x: 0, y: 0, width: 2304, height: 1200 };
    expect(shouldShowGuideOverlay({ ...base, tooBroad: true })).toBe(false);
    expect(shouldShowGuideOverlay({ ...base, noCoords: true })).toBe(false);
    expect(shouldShowGuideOverlay({ found: false })).toBe(false);
    expect(shouldShowGuideOverlay({ ...base, width: 0 })).toBe(false);
    expect(shouldShowGuideOverlay({ ...base, width: 218, height: 50 })).toBe(true);
  });
});

describe("Guide — doctor AT-SPI kontrolü", () => {
  test("doctor çıktısı AT-SPI satırı içerir", async () => {
    const port = await freePort();
    const ugly = await freePort();
    const dataDir = mkdtempSync(join(tmpdir(), "yaren-guide-doc-"));
    try {
      const proc = Bun.spawn(["bun", join(ROOT, "packages/daemon/src/doctor.ts")], {
        cwd: ROOT,
        stdout: "pipe",
        stderr: "pipe",
        env: {
          ...process.env,
          YAREN_PORT: String(port),
          YAREN_DATA_DIR: dataDir,
          YAREN_PROVIDER_PORTS: `${ugly},${ugly + 1 > 65535 ? 1 : ugly + 1},${ugly + 2 > 65535 ? 2 : ugly + 2}`,
        },
      });
      const out = await new Response(proc.stdout as ReadableStream).text();
      await proc.exited;
      expect(out).toContain("Yaren Linux Dive — doctor");
      expect(out).toMatch(/AT-SPI:/);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  }, 15000);
});
