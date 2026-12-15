import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { FALLBACK_SCREEN, parseKscreenGeometry } from "../src/desktop";
import { hasExplicitCoords, needsScreenFor } from "../src/intent";
import { fakeYdotool, waitPending } from "./fake-ydotool";
import { fakeOllama, post, readSse, startDaemon } from "./helpers";

const ydo = fakeYdotool();
const OFF = { ...ydo.env, YAREN_SCHEDULER: "0" };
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

  test("geometri okununca center:true → merkez (W/2, H/2); plan 20 adım", async () => {
    const d = await startDaemon({ port: 14261, providerPorts: PORTS(14271), env: { ...OFF, YAREN_SCREEN_GEOMETRY: "1600x900" } });
    try {
      const info = await (await fetch(`${d.base}/screen/info`)).json();
      expect(info.geometry).toMatchObject({ ok: true, width: 1600, height: 900, centerX: 800, centerY: 450, source: "kscreen-doctor" });
      const r = await (await post(d.base, "/input/mouse_move", { center: true })).json();
      expect(r.status).toBe("dry_run");
      expect(r.plan[0]).toContain("(800, 450)");
      expect(r.plan[0]).toContain("20 adım");
    } finally {
      await d.stop();
    }
  });

  test("okunamazsa fallback: 2304x1296 / merkez (1152, 648) — asla 1920x1080 değil", async () => {
    const d = await startDaemon({ port: 14262, providerPorts: PORTS(14271), env: { ...OFF, YAREN_SCREEN_GEOMETRY: "off" } });
    try {
      const info = await (await fetch(`${d.base}/screen/info`)).json();
      expect(info.geometry).toEqual({ ok: false, width: 2304, height: 1296, centerX: 1152, centerY: 648, source: "fallback" });
      const r = await (await post(d.base, "/input/mouse_move", { center: true })).json();
      expect(r.status).toBe("dry_run");
      expect(r.plan[0]).toContain("(1152, 648)");
      expect(JSON.stringify(r)).not.toContain("1920");
    } finally {
      await d.stop();
    }
  });

  test("gerçek kscreen-doctor -o çalıştırılır (override boş)", async () => {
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
      .filter((c) => c.startsWith("mousemove --absolute"));
  const xy = (c: string) => {
    const m = /-x (-?\d+) -y (-?\d+)/.exec(c)!;
    return [Number(m[1]), Number(m[2])] as const;
  };

  test("ilk hareket ekran merkezinden (500,400) hedefe 20 adımda gider; son adım tam hedef", async () => {
    const before = ydo.realInput().length;
    const t0 = Date.now();
    // mouse_move zararsız konumlandırma sayılır → izin kartı istemez (click/type ister)
    const r = await (await post(d.base, "/input/mouse_move", { x: 100, y: 200 })).json();
    const elapsed = Date.now() - t0;
    expect(r.status).toBe("executed");
    const ms = moves(before);
    expect(ms).toHaveLength(20);
    expect(ms[0]).toBe("mousemove --absolute -x 480 -y 390"); // merkez (500,400) → hedef (100,200), ilk adım
    expect(ms[19]).toBe("mousemove --absolute -x 100 -y 200"); // son adım tam hedef
    const xs = ms.map((c) => xy(c)[0]);
    expect(xs.every((v, i) => i === 0 || v < xs[i - 1])).toBe(true); // düzenli azalan, ışınlanma yok
    expect(elapsed).toBeGreaterThanOrEqual(250); // 19 aralık × 15 ms
  });

  test("ikinci hareket son konumdan (100,200) başlar", async () => {
    const before = ydo.realInput().length;
    await post(d.base, "/input/mouse_move", { x: 200, y: 200 });
    const ms = moves(before);
    expect(ms).toHaveLength(20);
    expect(xy(ms[0])[0]).toBe(105); // 100 + 100/20
    expect(xy(ms[0])[1]).toBe(200);
    expect(ms[19]).toBe("mousemove --absolute -x 200 -y 200");
  });

  test("click: önce 20 adımlı yumuşak hareket, sonra tıklama", async () => {
    const before = ydo.realInput().length;
    const p = post(d.base, "/input/click", { x: 300, y: 300 });
    await post(d.base, `/permissions/${await waitPending(d.base)}`, { decision: "allow" });
    await p;
    const batch = ydo.realInput().slice(before);
    expect(batch.filter((c) => c.startsWith("mousemove --absolute"))).toHaveLength(20);
    expect(batch.at(-2)).toBe("mousemove --absolute -x 300 -y 300");
    expect(batch.at(-1)).toBe("click 0xC0");
    const st = await (await fetch(`${d.base}/input/status`)).json();
    expect(st.pointer).toEqual({ x: 300, y: 300 });
    await post(d.base, "/live", { on: false });
  });
});

describe("3) Butonu kendi bulur — 'Kapat'a bas' → ekranı al, bul, 1+2 ile tıkla; bulamazsa 'bulamadım'", () => {
  const stepsOf = (events: { ev: string; data: any }[]) => events.filter((e) => e.ev === "step").map((e) => e.data.text);
  const textOf = (events: { ev: string; data: any }[]) => events.filter((e) => e.ev === "token").map((e) => e.data.text).join("");

  test("ekran otomatik alınır, görüntü modele gider, düğme merkezi hesaplanır, plan 20 adımlı harekettir", async () => {
    const fake = fakeOllama(14277, {
      reply: 'Kapat düğmesini buldum.\n```action\n{"action":"click","x":640,"y":360,"target":"Kapat"}\n```',
    });
    const d = await startDaemon({ port: 14265, providerPorts: PORTS(14277), env: OFF });
    try {
      const { session } = await (await post(d.base, "/sessions", { title: "kapat" })).json();
      const before = ydo.realInput().length;
      const events = await readSse(await post(d.base, "/chat/stream", { session: session.id, text: "Kapat'a bas" }));
      const userMsg = fake.bodies.at(-1)!.messages.at(-1);
      expect(userMsg.images?.length).toBe(1); // ekran görüntüsü modele eklendi
      const steps = stepsOf(events);
      expect(steps.some((t) => t.startsWith("Ekran görüldü (otomatik"))).toBe(true);
      expect(steps.some((t) => t === "Hedef bulundu: Kapat (1152, 648)")).toBe(true);
      const act = events.find((e) => e.ev === "action")!.data.result;
      expect(act.status).toBe("dry_run");
      expect(act.plan[0]).toContain("(1152, 648)"); // görüntü pikseli (640,360) → mantıksal ekran (×1.8)
      expect(act.plan[0]).toContain("20 adım");
      expect(ydo.realInput().length).toBe(before); // dry-run: fare oynamadı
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
      const events = await readSse(await post(d.base, "/chat/stream", { session: session.id, text: "Kapat'a bas" }));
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
      const events = await readSse(await post(d.base, "/chat/stream", { session: session.id, text: "Kapat'a bas" }));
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
      expect(act.plan[0]).toContain("(180, 180)"); // 100×1.8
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
      expect(act.plan[0]).toContain("(100, 200)");
      expect(fake.bodies[0].messages.some((m: any) => m.images?.length)).toBe(false);
    } finally {
      await d.stop();
      fake.stop();
    }
  });
});
