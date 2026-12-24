import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { FALLBACK_SCREEN, parseKscreenGeometry, relativeSteps } from "../src/desktop";
import { hasExplicitCoords, needsScreenFor } from "../src/intent";
import { fakeYdotool, waitPending } from "./fake-ydotool";
import { fakeOllama, post, readSse, startDaemon } from "./helpers";

const ydo = fakeYdotool();
const OFF = { ...ydo.env, YAREN_SCHEDULER: "0" };

/** Gerçek kscreen-doctor ikilisi kurulu mu? (KDE dışı ortamlarda ilgili test atlanır) */
const HAS_KSCREEN = !!Bun.which("kscreen-doctor");
const KSCREEN_SKIP = HAS_KSCREEN ? "" : " [SKIP: kscreen-doctor yok]";
const PORTS = (p: number): [number, number, number] => [p, p + 1, p + 2];

const KS_ANSI = [
  "Output: 1 eDP-1",
  "\tenabled",
  "\t\x1b[01;34mModes: \x1b[0;0m 1:3840x2160@60.00!  2:1920x1080@59.93 ",
  "\t\x1b[01;33mGeometry: \x1b[0;0m0,0 2304x1296",
  "\tScale: 1.25",
  "Output: 2 HDMI-1",
  "\tGeometry: 2304,0 1920x1080",
].join("\n");

describe("1) Otomatik ekran okuma — kscreen-doctor -o → Geometry: 0,0 WxH", () => {
  test("ANSI renkli gerçek çıktıdan parse; 0,0 olan seçilir; 1920x1080 varsayılmaz", () => {
    const g = parseKscreenGeometry(KS_ANSI);
    expect(g).toEqual({ x: 0, y: 0, width: 2304, height: 1296 });
    expect(parseKscreenGeometry("hiçbir şey yok")).toBeNull();
    expect(parseKscreenGeometry("Geometry: 0,0 0x0")).toBeNull();
    expect(FALLBACK_SCREEN).toEqual({ width: 2304, height: 1296, centerX: 1152, centerY: 648 });
  });

  test("geometri okununca center:true → mantıksal (W/2,H/2) × 1.25 = fiziksel; plan 20 adım", async () => {
    const d = await startDaemon({ port: 14261, providerPorts: PORTS(14271), env: { ...OFF, YAREN_SCREEN_GEOMETRY: "1600x900" } });
    try {
      const info = await (await fetch(`${d.base}/screen/info`)).json();
      expect(info.geometry).toMatchObject({ ok: true, width: 1600, height: 900, centerX: 800, centerY: 450, source: "kscreen-doctor" });
      const r = await (await post(d.base, "/input/mouse_move", { center: true })).json();
      expect(r.status).toBe("dry_run");
      expect(r.plan[0]).toContain("(1000, 563)"); // 800×1.25=1000, 450×1.25=562.5→563 (fiziksel)
      expect(r.plan[0]).toContain("20 adım");
    } finally {
      await d.stop();
    }
  });

  test("okunamazsa fallback: 2304x1296 / merkez (1152, 648) → fiziksel (1440, 810) — asla 1920x1080 değil", async () => {
    const d = await startDaemon({ port: 14262, providerPorts: PORTS(14271), env: { ...OFF, YAREN_SCREEN_GEOMETRY: "off" } });
    try {
      const info = await (await fetch(`${d.base}/screen/info`)).json();
      expect(info.geometry).toEqual({ ok: false, width: 2304, height: 1296, centerX: 1152, centerY: 648, source: "fallback" });
      const r = await (await post(d.base, "/input/mouse_move", { center: true })).json();
      expect(r.status).toBe("dry_run");
      expect(r.plan[0]).toContain("(1440, 810)"); // 1152×1.25=1440, 648×1.25=810
      expect(JSON.stringify(r)).not.toContain("1920");
    } finally {
      await d.stop();
    }
  });

  test("BUG regresyonu: merkez mantıksal (1152, 648) → fiziksel (1440, 810); 1.8 ile çarpıp 2074,1166 üretmez", async () => {
    const d = await startDaemon({ port: 14270, providerPorts: PORTS(14271), env: OFF }); // geometry 2304x1296, ölçek 1.25
    try {
      const r = await (await post(d.base, "/input/mouse_move", { center: true })).json();
      expect(r.status).toBe("dry_run");
      expect(r.plan[0]).toContain("(1440, 810)");
      const s = JSON.stringify(r);
      expect(s).not.toContain("2074");
      expect(s).not.toContain("1166");
      expect(s).not.toContain("1152, 648)");
    } finally {
      await d.stop();
    }
  });

  test.skipIf(!HAS_KSCREEN)("gerçek kscreen-doctor -o çalıştırılır (override boş)" + KSCREEN_SKIP, async () => {
    const d = await startDaemon({ port: 14263, providerPorts: PORTS(14271), env: { ...OFF, YAREN_SCREEN_GEOMETRY: "" } });
    try {
      const info = await (await fetch(`${d.base}/screen/info`)).json();
      expect(info.geometry.source).toBe("kscreen-doctor");
      expect(info.geometry.ok).toBe(true);
      expect(info.geometry.width).toBeGreaterThan(0);
      expect(info.geometry.centerX).toBe(Math.floor(info.geometry.width / 2));
      expect(info.geometry.centerY).toBe(Math.floor(info.geometry.height / 2));
    } finally {
      await d.stop();
    }
  });

  test("niyet sezgisi: 'Kapat'a bas' → ekran gerekir; koordinat verilmişse gerekmez", () => {
    expect(needsScreenFor("Kapat'a bas")).toBe(true);
    expect(needsScreenFor("Butonu bul ve tıkla")).toBe(true);
    expect(needsScreenFor("Pencereyi kapat")).toBe(true);
    expect(needsScreenFor("kaydet")).toBe(false);
    expect(needsScreenFor("dosyaları özetle")).toBe(false);
    expect(hasExplicitCoords("(100, 200)'e tıkla")).toBe(true);
    expect(hasExplicitCoords("Kapat'a bas")).toBe(false);
  });

  test('API koordinatı mantıksaldır: 1152,648 → (1440,810); coord:"image" API\'de reddedilir (sessiz yanlış koordinat yok)', async () => {
    const d = await startDaemon({ port: 14275, providerPorts: PORTS(14271), env: OFF });
    try {
      const ok = await post(d.base, "/input/click", { x: 1152, y: 648 });
      const r = await ok.json();
      expect(r.status).toBe("dry_run");
      expect(r.plan[0]).toContain("(1440, 810)");
      const rej = await post(d.base, "/input/click", { x: 640, y: 360, coord: "image" });
      expect(rej.status).toBe(400);
      const msg = await rej.json();
      expect(msg.error).toContain("mantıksal");
    } finally {
      await d.stop();
    }
  });
});

describe("2) Yumuşak fare hareketi — 20 adım × 15 ms, adım başı ayrı ydotool", () => {
  let d: Awaited<ReturnType<typeof startDaemon>>;
  beforeAll(async () => {
    d = await startDaemon({ port: 14264, providerPorts: PORTS(14274), env: { ...OFF, YAREN_SCREEN_GEOMETRY: "1000x800" } });
    expect((await post(d.base, "/live", { on: true, confirm: "CANLI" })).status).toBe(200);
  });
  afterAll(() => d.stop());

  const moves = (from: number) =>
    ydo
      .realInput()
      .slice(from)
      .filter((c) => /^mousemove -x -?\d+ -y -?\d+$/.test(c));
  const xy = (c: string) => {
    const m = /-x (-?\d+) -y (-?\d+)/.exec(c)!;
    return [Number(m[1]), Number(m[2])] as const;
  };
  const sum = (ms: string[]) => ms.reduce((a, c) => [a[0] + xy(c)[0], a[1] + xy(c)[1]], [0, 0]);

  test("ilk hareket: mantıksal merkezden (500,400) hedefe (100,200) GÖRELİ 20 adım; toplam delta tam hedef", async () => {
    const before = ydo.realInput().length;
    const t0 = Date.now();
    // mouse_move zararsız konumlandırma sayılır → izin kartı istemez (click/type ister)
    const r = await (await post(d.base, "/input/mouse_move", { x: 100, y: 200 })).json();
    const elapsed = Date.now() - t0;
    expect(r.status).toBe("executed");
    const ms = moves(before);
    expect(ms).toHaveLength(20);
    expect(ms[0]).toBe("mousemove -x -20 -y -10"); // Δ(-400,-200) / 20
    expect(ms[19]).toBe("mousemove -x -20 -y -10");
    expect(sum(ms)).toEqual([100 - 500, 200 - 400]); // 20 adımın toplamı tam delta; sürüklenme yok
    // --absolute ASLA kullanılmaz (KDE Wayland'de bozuk)
    expect(ydo.calls().some((c) => c.includes("--absolute"))).toBe(false);
    expect(elapsed).toBeGreaterThanOrEqual(250); // 19 aralık × 15 ms
  });

  test("ikinci hareket son bilinen konumdan (100,200) başlar; hedef (200,200)", async () => {
    const before = ydo.realInput().length;
    await post(d.base, "/input/mouse_move", { x: 200, y: 200 });
    const ms = moves(before);
    expect(ms).toHaveLength(20);
    expect(ms[0]).toBe("mousemove -x 5 -y 0"); // Δ(100,0) / 20
    expect(sum(ms)).toEqual([100, 0]);
  });

  test("click: önce 20 adımlı GÖRELİ hareket (Δ 100,100), sonra tıklama; imleç (300,300) mantıksal", async () => {
    const before = ydo.realInput().length;
    const p = post(d.base, "/input/click", { x: 300, y: 300 });
    await post(d.base, `/permissions/${await waitPending(d.base)}`, { decision: "allow" });
    await p;
    const batch = ydo.realInput().slice(before);
    expect(batch.filter((c) => /^mousemove -x -?\d+ -y -?\d+$/.test(c))).toHaveLength(20);
    expect(batch.at(-2)).toBe("mousemove -x 5 -y 5"); // son adım (5,5); toplam (100,100)
    expect(batch.at(-1)).toBe("click 0xC0");
    const st = await (await fetch(`${d.base}/input/status`)).json();
    expect(st.pointer).toEqual({ x: 300, y: 300 }); // mantıksal konum
    await post(d.base, "/live", { on: false });
  });

  test("relativeSteps: 20 adımın toplamı tam delta; hedef merkez ise delta sıfır", () => {
    const s = relativeSteps({ x: 1152, y: 648 }, { x: 100, y: 200 });
    expect(s).toHaveLength(20);
    expect(s.reduce((a, p) => [a[0] + p.dx, a[1] + p.dy], [0, 0])).toEqual([100 - 1152, 200 - 648]);
    const zero = relativeSteps({ x: 1152, y: 648 }, { x: 1152, y: 648 });
    expect(zero.every((p) => p.dx === 0 && p.dy === 0)).toBe(true);
  });

  test("merkez hedefi: bu daemonun merkezi (500,400) mantıksal = (625,500) fiziksel; göreli delta = merkez - son konum", async () => {
    expect((await post(d.base, "/live", { on: true, confirm: "CANLI" })).status).toBe(200);
    const before = ydo.realInput().length;
    // Bu daemon 1000x800 geometrisiyle çalışıyor: mantıksal merkez (500,400), plan fiziksel (625,500) gösterir
    const r = await (await post(d.base, "/input/mouse_move", { center: true })).json();
    expect(r.status).toBe("executed");
    const ms = moves(before);
    expect(ms).toHaveLength(20);
    expect(sum(ms)).toEqual([500 - 300, 400 - 300]); // önceki testten sonra imleç (300,300)'de
    // dry-run planı da merkezin fiziksel karşılığını gösterir
    await post(d.base, "/live", { on: false });
    const dry = await (await post(d.base, "/input/mouse_move", { center: true })).json();
    expect(dry.status).toBe("dry_run");
    expect(dry.plan[0]).toContain("(625, 500)"); // 500×1.25, 400×1.25
  });

  test("default kalibrasyonda (2304x1296) merkez: mantıksal 1152,648 → plan (1440,810); taze daemon merkezdeyse göreli delta 0", async () => {
    const d2 = await startDaemon({ port: 14278, providerPorts: PORTS(14279), env: OFF });
    try {
      const dr = await (await post(d2.base, "/input/mouse_move", { center: true })).json();
      expect(dr.status).toBe("dry_run");
      expect(dr.plan[0]).toContain("(1440, 810)"); // 1152×1.25, 648×1.25
      expect(dr.plan[0]).toContain("göreli");
      expect((await post(d2.base, "/live", { on: true, confirm: "CANLI" })).status).toBe(200);
      const before = ydo.realInput().length;
      const r = await (await post(d2.base, "/input/mouse_move", { center: true })).json();
      expect(r.status).toBe("executed");
      // Bu daemon taze: son konum kabulü = merkez (1152,648) → hedef de merkez → delta 0 → hiç mousemove gönderilmez
      expect(moves(before)).toHaveLength(0);
      await post(d2.base, "/live", { on: false });
    } finally {
      await d2.stop();
    }
  });
});

describe("3) Butonu kendi bulur — 'Kapat'a bas' → ekranı al, bul, 1+2 ile tıkla; bulamazsa 'bulamadım'", () => {
  const stepsOf = (events: { ev: string; data: any }[]) => events.filter((e) => e.ev === "step").map((e) => e.data.text);
  const textOf = (events: { ev: string; data: any }[]) => events.filter((e) => e.ev === "token").map((e) => e.data.text).join("");

  test("ekran otomatik alınır, görüntü modele gider, model MANTIKSAL (1152,648) verir → fiziksel (1440,810); çift çeviri yok", async () => {
    const fake = fakeOllama(14277, {
      // Varsayılan uzay MANTIKSAL: 1152,648 → yalnızca ×1.25 = 1440,810 (1.8 UYGULANMAZ; 2593,1458 olmamalı)
      reply: 'Kapat düğmesini buldum.\n```action\n{"action":"click","x":1152,"y":648,"target":"Kapat"}\n```',
    });
    const d = await startDaemon({ port: 14265, providerPorts: PORTS(14277), env: OFF });
    try {
      const { session } = await (await post(d.base, "/sessions", { title: "kapat" })).json();
      const before = ydo.realInput().length;
      const events = await readSse(await post(d.base, "/chat/stream", { session: session.id, text: "Kapat düğmesini bul ve tıkla" }));
      const userMsg = fake.bodies.at(-1)!.messages.at(-1);
      expect(userMsg.images?.length).toBe(1); // ekran görüntüsü modele eklendi
      const steps = stepsOf(events);
      expect(steps.some((t) => t.startsWith("Ekran görüldü (otomatik"))).toBe(true);
      expect(steps.some((t) => t === "Hedef bulundu: Kapat (mantıksal 1152, 648)")).toBe(true);
      const act = events.find((e) => e.ev === "action")!.data.result;
      expect(act.status).toBe("dry_run");
      expect(act.plan[0]).toContain("(1440, 810)"); // 1152×1.25=1440, 648×1.25=810
      expect(JSON.stringify(events)).not.toContain("2593"); // model mantıksal verdi; 1.8 ikinci kez uygulanmaz
      expect(JSON.stringify(events)).not.toContain("1458");
      expect(act.plan[0]).toContain("20 adım");
      expect(ydo.realInput().length).toBe(before); // dry-run: fare oynamadı
    } finally {
      await d.stop();
      fake.stop();
    }
  });

  test('model GÖRÜNTÜ pikseli verir (coord:"image" 640,360) → mantıksal (1152,648) → fiziksel (1440,810)', async () => {
    const fake = fakeOllama(14290, {
      reply: 'Kapat düğmesini buldum.\n```action\n{"action":"click","x":640,"y":360,"coord":"image","target":"Kapat"}\n```',
    });
    const d = await startDaemon({ port: 14276, providerPorts: PORTS(14290), env: OFF });
    try {
      const { session } = await (await post(d.base, "/sessions", { title: "kapat-img" })).json();
      const before = ydo.realInput().length;
      const events = await readSse(await post(d.base, "/chat/stream", { session: session.id, text: "Kapat düğmesini bul ve tıkla" }));
      const steps = stepsOf(events);
      expect(steps.some((t) => t === "Hedef bulundu: Kapat (görüntü 640, 360 → mantıksal 1152, 648)")).toBe(true);
      const act = events.find((e) => e.ev === "action")!.data.result;
      expect(act.status).toBe("dry_run");
      expect(act.plan[0]).toContain("(1440, 810)"); // 640×1.8=1152, 1152×1.25=1440 (tek zincir)
      expect(JSON.stringify(events)).not.toContain("2593");
      expect(ydo.realInput().length).toBe(before);
    } finally {
      await d.stop();
      fake.stop();
    }
  });

  test("ekran alınamazsa tahmin edip tıklamaz: canlıda bile 'bulamadım', izin kartı yok", async () => {
    const fake = fakeOllama(14280, { reply: '```action\n{"action":"click","x":100,"y":100,"target":"Kapat"}\n```' });
    const d = await startDaemon({ port: 14266, providerPorts: PORTS(14280), env: { ...OFF, YAREN_CAPTURE_MODE: "fail" } });
    try {
      await post(d.base, "/live", { on: true, confirm: "CANLI" });
      const { session } = await (await post(d.base, "/sessions", { title: "kapat-fail" })).json();
      const before = ydo.realInput().length;
      const events = await readSse(await post(d.base, "/chat/stream", { session: session.id, text: "Kapat düğmesini bul ve tıkla" }));
      const steps = stepsOf(events);
      expect(steps.some((t) => t.startsWith("Ekran alınamadı"))).toBe(true);
      expect(steps.some((t) => t.includes("Bulamadım"))).toBe(true);
      const act = events.find((e) => e.ev === "action")!.data.result;
      expect(act.status).toBe("denied");
      expect(act.message).toContain("Bulamadım");
      expect(ydo.realInput().length).toBe(before); // hiçbir fare hareketi yok
      const pend = (await (await fetch(`${d.base}/permissions`)).json()).pending.filter((p: any) => p.action === "click");
      expect(pend).toHaveLength(0);
      await post(d.base, "/live", { on: false });
    } finally {
      await d.stop();
      fake.stop();
    }
  });

  test("model görüntüde bulamazsa 'bulamadım' der; eylem yok, tıklama yok", async () => {
    const fake = fakeOllama(14283, { reply: "Ekranda 'Kapat' düğmesini bulamadım, tıklamadım." });
    const d = await startDaemon({ port: 14267, providerPorts: PORTS(14283), env: OFF });
    try {
      const { session } = await (await post(d.base, "/sessions", { title: "kapat-yok" })).json();
      const before = ydo.realInput().length;
      const events = await readSse(await post(d.base, "/chat/stream", { session: session.id, text: "Kapat düğmesini bul ve tıkla" }));
      expect(stepsOf(events).some((t) => t.startsWith("Ekran görüldü (otomatik"))).toBe(true);
      expect(textOf(events)).toContain("bulamadım");
      expect(events.some((e) => e.ev === "action")).toBe(false);
      expect(ydo.realInput().length).toBe(before);
    } finally {
      await d.stop();
      fake.stop();
    }
  });

  test('model {"action":"screen"} ile ekran ister → görüntü ekte ikinci tura gider', async () => {
    const fake = fakeOllama(14286, {
      reply: (_m: string, n: number) =>
        n === 1
          ? 'Bakmam lazım.\n```action\n{"action":"screen"}\n```'
          : '```action\n{"action":"click","x":100,"y":100,"target":"Tamam"}\n```',
    });
    const d = await startDaemon({ port: 14268, providerPorts: PORTS(14286), env: OFF });
    try {
      const { session } = await (await post(d.base, "/sessions", { title: "ekran-iste" })).json();
      const before = ydo.realInput().length;
      const events = await readSse(await post(d.base, "/chat/stream", { session: session.id, text: "şuna bir bak" }));
      expect(stepsOf(events).some((t) => t.startsWith("Ekran görüntüsü istendi"))).toBe(true);
      expect(fake.bodies.length).toBe(2);
      expect(fake.bodies[1].messages.some((m: any) => m.images?.length === 1)).toBe(true);
      const act = events.find((e) => e.ev === "action")!.data.result;
      expect(act.status).toBe("dry_run");
      expect(act.plan[0]).toContain("(125, 125)"); // mantıksal (100,100) × 1.25 (coord=image değil → 1.8 yok)
      expect(ydo.realInput().length).toBe(before);
    } finally {
      await d.stop();
      fake.stop();
    }
  });

  test("kullanıcı koordinat verdiyse ekran alınmaz: '(100, 200)'e tıkla' doğrudan planlanır", async () => {
    const fake = fakeOllama(14289, { reply: '```action\n{"action":"click","x":100,"y":200,"target":"X"}\n```' });
    const d = await startDaemon({ port: 14269, providerPorts: PORTS(14289), env: { ...OFF, YAREN_CAPTURE_MODE: "fail" } });
    try {
      const { session } = await (await post(d.base, "/sessions", { title: "koordinat" })).json();
      const events = await readSse(await post(d.base, "/chat/stream", { session: session.id, text: "(100, 200)'e tıkla" }));
      const steps = stepsOf(events);
      expect(steps.some((t) => t.includes("Ekran alınamadı") || t.includes("Bulamadım"))).toBe(false);
      const act = events.find((e) => e.ev === "action")!.data.result;
      expect(act.status).toBe("dry_run");
      expect(act.plan[0]).toContain("(125, 250)"); // mantıksal (100,200) × 1.25 = fiziksel
      expect(fake.bodies[0].messages.some((m: any) => m.images?.length)).toBe(false);
    } finally {
      await d.stop();
      fake.stop();
    }
  });
});
