import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MASCOT_STATES,
  MASCOT_STATE,
  DRAW_MS,
  SUBTITLE_MS,
  arrowHead,
  drawForAction,
  earEventToMascot,
  headPose,
  isDoubleEsc,
  normalizeDraw,
  pausedByPointer,
  shortenSubtitle,
  clampToWorkArea,
} from "../../ui/src/mascotLogic";
import {
  MASCOT_SIZES,
  initialPosition,
  nextSize,
  normalizeMascotSettings,
  resolvePosition,
  trayMascotLabel,
  windowSizeFor,
} from "../../desktop/mascot-policy.mjs";
import {
  DRAW_RULE_ID,
  MASCOT_RULE_ID,
  applyKwinRule,
  drawRuleKeys,
  joinKconfigList,
  kwinRulesActive,
  kwinRulesPath,
  mascotRuleKeys,
  parseKconfigList,
  upsertKwinRule,
} from "../../desktop/kwin-rules.mjs";
import { mascotActionDraw, mascotDrawRaw, setMascotEmitter } from "../src/mascot";
import { readSse, startDaemon, type Daemon } from "./helpers";

const postJson = (base: string, path: string, body: unknown) =>
  fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("FAZ 3 — maskot saf mantık (3.1–3.4, 3.6, 3.8)", () => {
  test("durumlar: etiket + LED rengi + LED modu (Listening yeşil, Working turuncu, Completed yeşil, Error kırmızı, Sleep sönük)", () => {
    expect(MASCOT_STATES).toEqual(["idle", "listening", "working", "completed", "error", "sleep"]);
    expect(MASCOT_STATE.listening).toMatchObject({ label: "dinliyorum", led: "#39ff88", mode: "blink" });
    expect(MASCOT_STATE.working).toMatchObject({ label: "bakıyorum abi", led: "#ff7b00", mode: "spin" });
    expect(MASCOT_STATE.completed).toMatchObject({ label: "bitti abi", led: "#39ff88", mode: "solid" });
    expect(MASCOT_STATE.error).toMatchObject({ label: "olmadı abi, bak", mode: "solid" });
    expect(MASCOT_STATE.error.led).not.toContain("39ff88");
    expect(MASCOT_STATE.sleep).toMatchObject({ label: "", mode: "off", led: "#000000" });
    expect(MASCOT_STATE.idle.mode).toBe("scan"); // Knight Rider taraması
    expect(SUBTITLE_MS).toBe(3000);
    expect(DRAW_MS).toBe(1000);
  });

  test("altyazı: uzun cevap kısaltılır (…), boşluklar sadeleşir, kod bloğu atılır", () => {
    expect(shortenSubtitle("  kısa   cevap ")).toBe("kısa cevap");
    const long = "bir ".repeat(80);
    const s = shortenSubtitle(long);
    expect(s.length).toBeLessThanOrEqual(121);
    expect(s.endsWith("…")).toBe(true);
    expect(shortenSubtitle("```js\nconsole.log(1)\n``` sonuç")).toBe("sonuç");
  });

  test("kafa fareye döner: sağdaki fare sağa yatırır, soldaki sola; fare yoksa nötr", () => {
    const center = { x: 500, y: 500 };
    expect(headPose(null, center)).toEqual({ tilt: 0, eyeX: 0, eyeY: 0 });
    const right = headPose({ x: 800, y: 500 }, center);
    expect(right.tilt).toBeGreaterThan(0);
    expect(right.eyeX).toBe(1);
    const left = headPose({ x: 200, y: 900 }, center);
    expect(left.tilt).toBeLessThan(0);
    expect(left.eyeX).toBe(-1);
    expect(left.eyeY).toBe(1);
    expect(Math.abs(headPose({ x: 99999, y: 0 }, center).tilt)).toBeLessThanOrEqual(18);
  });

  test("fare hareket ederken maskot durur; iki Esc 1 sn içinde Sleep", () => {
    expect(pausedByPointer(1000, 1200)).toBe(true);
    expect(pausedByPointer(1000, 1600)).toBe(false);
    expect(pausedByPointer(null, 1600)).toBe(false);
    expect(isDoubleEsc(1000, 1600)).toBe(true);
    expect(isDoubleEsc(1000, 2200)).toBe(false);
    expect(isDoubleEsc(null, 2200)).toBe(false);
  });

  test("kulak olayı → maskot durumu: ready listening, metin working, final completed, error error", () => {
    expect(earEventToMascot("ready")).toBe("listening");
    expect(earEventToMascot("update", "merhaba")).toBe("working");
    expect(earEventToMascot("update", "  ")).toBeNull();
    expect(earEventToMascot("final", "aç")).toBe("completed");
    expect(earEventToMascot("error", "bozuk")).toBe("error");
    expect(earEventToMascot("bilinmeyen")).toBeNull();
  });

  test("çizim: halka / kutu / ok doğrulama + hedefli tıklama kutu, hedefsiz halka", () => {
    expect(normalizeDraw({ kind: "ring", x: 1152, y: 648 })).toEqual({ kind: "ring", x: 1152, y: 648, r: 26 });
    expect(normalizeDraw({ kind: "box", x: 100, y: 120, w: 200, h: 60 })).toEqual({ kind: "box", x: 100, y: 120, w: 200, h: 60 });
    expect(normalizeDraw({ kind: "arrow", from: { x: 1, y: 2 }, to: { x: 30, y: 40 } })).toEqual({ kind: "arrow", from: { x: 1, y: 2 }, to: { x: 30, y: 40 } });
    expect(normalizeDraw({ kind: "ring", x: -5, y: 10 })).toBeNull();
    expect(normalizeDraw({ kind: "box", x: 10 })).toBeNull();
    expect(normalizeDraw({ kind: "arrow", from: { x: 1, y: 2 } })).toBeNull();
    expect(normalizeDraw(null)).toBeNull();
    expect(drawForAction({ action: "click", x: 300, y: 400 })).toEqual({ kind: "ring", x: 300, y: 400, r: 26 });
    const box = drawForAction({ action: "click", x: 300, y: 400, target: "Kaydet düğmesi" });
    expect(box.kind).toBe("box");
    expect(box).toMatchObject({ x: 300, y: 400, h: 52 });
    expect(drawForAction({ action: "mouse_move", x: 500, y: 600, from: { x: 100, y: 200 } })).toEqual({
      kind: "arrow",
      from: { x: 100, y: 200 },
      to: { x: 500, y: 600 },
    });
    const head = arrowHead({ x: 0, y: 0 }, { x: 100, y: 0 });
    expect(head[0]).toEqual([100, 0]);
    expect(head[1][0]).toBeLessThan(100);
    expect(head[2][0]).toBeLessThan(100);
  });

  test("pencere politikası: varsayılan 96x96, sağ-alt köşe, çalışma alanına sığdırma, boyut dizisi", () => {
    const area = { x: 0, y: 0, width: 2304, height: 1296 };
    const d = windowSizeFor(96);
    expect(d).toEqual({ width: 240, height: 180 });
    const pos = initialPosition(area, d);
    expect(pos).toEqual({ x: 2304 - 240 - 24, y: 1296 - 180 - 24 });
    expect(resolvePosition({ x: 50, y: 60 }, area, d)).toEqual({ x: 50, y: 60 });
    expect(resolvePosition({ x: -999, y: 99999 }, area, d)).toEqual({ x: 0, y: 1296 - 180 });
    expect(resolvePosition(null, area, d)).toEqual(pos);
    expect(clampToWorkArea({ x: 5000, y: -10 }, d, area)).toEqual({ x: 2304 - 240, y: 0 });
    expect(normalizeMascotSettings({ size: 999, sound: false, hidden: true, x: "a" })).toEqual({
      enabled: true,
      hidden: true,
      size: 192,
      sound: false,
      x: null,
      y: null,
    });
    expect(nextSize(96)).toBe(MASCOT_SIZES[2]);
    expect(nextSize(160)).toBe(MASCOT_SIZES[0]);
    expect(trayMascotLabel(true)).toBe("Maskotu Göster");
    expect(trayMascotLabel(false)).toBe("Maskotu Gizle");
  });
});

describe("FAZ 3 — maskot konumu (KDE Wayland, KWin kuralı)", () => {
  test("kural yalnızca KDE Wayland'da etkin; YAREN_MASCOT_KWIN_RULE=0 kapatır, =1 zorlar", () => {
    expect(kwinRulesActive({ XDG_SESSION_TYPE: "wayland", XDG_CURRENT_DESKTOP: "KDE" })).toBe(true);
    expect(kwinRulesActive({ WAYLAND_DISPLAY: "wayland-0", XDG_CURRENT_DESKTOP: "KDE" })).toBe(true);
    expect(kwinRulesActive({ XDG_SESSION_TYPE: "x11", XDG_CURRENT_DESKTOP: "KDE" })).toBe(false);
    expect(kwinRulesActive({ XDG_SESSION_TYPE: "wayland", XDG_CURRENT_DESKTOP: "GNOME" })).toBe(false);
    expect(kwinRulesActive({ XDG_SESSION_TYPE: "wayland", XDG_CURRENT_DESKTOP: "KDE", YAREN_MASCOT_KWIN_RULE: "0" })).toBe(false);
    expect(kwinRulesActive({ XDG_SESSION_TYPE: "x11", XDG_CURRENT_DESKTOP: "GNOME", YAREN_MASCOT_KWIN_RULE: "1" })).toBe(true);
    expect(kwinRulesPath({ XDG_CONFIG_HOME: "/tmp/cfg" })).toBe("/tmp/cfg/kwinrulesrc");
    expect(kwinRulesPath({ YAREN_KWINRULES_PATH: "/tmp/x.rc" })).toBe("/tmp/x.rc");
  });

  test("kural anahtarları: başlık alt-dize, konum zorla (positionrule=2 Force), ölçülen değerler", () => {
    expect(mascotRuleKeys({ x: 2040.4, y: 1091.6 })).toMatchObject({
      title: "Yaren Maskot",
      titlematch: "2",
      position: "2040,1092",
      positionrule: "2", // Unused=0, DontAffect=1, Force=2
    });
    expect(drawRuleKeys({ x: 0, y: 0 })).toMatchObject({ title: "Yaren Çizim", position: "0,0", positionrule: "2" });
    expect(MASCOT_RULE_ID).toBe("yaren-mascot");
    expect(DRAW_RULE_ID).toBe("yaren-draw");
  });

  test("KConfig liste kaçışı: virgüllü öğe gidiş-dönüş korunur", () => {
    expect(joinKconfigList(["a", "b,c"])).toBe("a,b\\,c");
    expect(parseKconfigList("a,b\\,c")).toEqual(["a", "b,c"]);
    expect(parseKconfigList("")).toEqual([]);
  });

  test("kural ekleme: General Order korunur, eski rules/count Order'a taşınır, diğer kurallar/yorumlar değişmez", () => {
    const existing = [
      "[General]",
      "count=2",
      "rules=abc,def",
      "",
      "[abc]",
      "Description=Başka kural",
      "position=1,2",
      "positionrule=2",
      "",
      "[def]",
      "Description=İkinci",
      "",
    ].join("\n");
    const out = upsertKwinRule(existing, MASCOT_RULE_ID, mascotRuleKeys({ x: 2040, y: 1092 }));
    expect(out).toContain("Order=abc,def,yaren-mascot");
    expect(out).not.toMatch(/^rules=/m);
    expect(out).not.toMatch(/^count=/m);
    expect(out).toContain("[abc]\nDescription=Başka kural\nposition=1,2\npositionrule=2");
    expect(out).toContain("[yaren-mascot]\n");
    expect(out).toContain("position=2040,1092");
    expect(out).toContain("positionrule=2");
    expect(out).toContain("titlematch=2");
    // tekrar yazmak aynı metni verir (idempotent)
    expect(upsertKwinRule(out, MASCOT_RULE_ID, mascotRuleKeys({ x: 2040, y: 1092 }))).toBe(out);
    // konum değişince yalnız bizim grubumuz güncellenir
    const moved = upsertKwinRule(out, MASCOT_RULE_ID, mascotRuleKeys({ x: 100, y: 200 }));
    expect(moved).toContain("position=100,200");
    expect(moved).not.toContain("position=2040,1092");
    expect(moved).toContain("Order=abc,def,yaren-mascot");
  });

  test("kural yazımı: dosya yoksa oluşturulur, değişmediyse yeniden yazılmaz (yeniden yapılandırma da yok)", () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-kwinrules-"));
    const env = { XDG_CONFIG_HOME: dir, YAREN_KWIN_RECONFIGURE: "0" };
    const file = kwinRulesPath(env);
    const keys = mascotRuleKeys({ x: 2040, y: 1092 });
    const r1 = applyKwinRule({ id: MASCOT_RULE_ID, keys, env });
    expect(r1).toEqual({ ok: true, changed: true });
    const text = readFileSync(file, "utf8");
    expect(text).toContain("[General]\nOrder=yaren-mascot");
    expect(text).toContain("[yaren-mascot]");
    const r2 = applyKwinRule({ id: MASCOT_RULE_ID, keys, env });
    expect(r2).toEqual({ ok: true, changed: false });
    const r3 = applyKwinRule({ id: MASCOT_RULE_ID, keys: mascotRuleKeys({ x: 10, y: 20 }), env });
    expect(r3).toEqual({ ok: true, changed: true });
    expect(readFileSync(file, "utf8")).toContain("position=10,20");
  });
});

const PORTS: [number, number, number] = [14461, 14462, 14463];
const OFF = { YAREN_PROVIDER_PORTS: "1,1,1", YAREN_SCHEDULER: "0", YAREN_MASCOT_CURSOR: "0", YAREN_VOICE_PREWARM: "0" };

describe("FAZ 3 — daemon maskot API (3.3, 3.4, 3.6, 3.7, 3.8)", () => {
  let d: Daemon;

  test("durum + ayarlar: kulak yoksa Sleep; durum değişir; ayar sınırlanır", async () => {
    d = await startDaemon({ port: PORTS[0], providerPorts: PORTS, env: { ...OFF } });
    try {
      const st = await (await fetch(`${d.base}/mascot/status`)).json();
      expect(st.state).toBe("sleep"); // kulak yok → Sleep, hata uydurma yok
      expect(st.ear.ok).toBe(false);
      expect(st.cursor.ok).toBe(false);
      expect(st.settings).toMatchObject({ enabled: true, hidden: false, size: 96, sound: true });

      expect((await postJson(d.base, "/mascot/state", { state: "saçma" })).status).toBe(400);
      const r = await (await postJson(d.base, "/mascot/state", { state: "working" })).json();
      expect(r).toEqual({ ok: true, state: "working" });
      expect((await (await fetch(`${d.base}/mascot/status`)).json()).state).toBe("working");

      const set = await (await postJson(d.base, "/settings", { mascot: { size: 500, sound: false, x: 100, y: 200 } })).json();
      expect(set.mascot).toMatchObject({ size: 192, sound: false, x: 100, y: 200 });
      const st2 = await (await fetch(`${d.base}/mascot/status`)).json();
      expect(st2.settings).toMatchObject({ size: 192, sound: false, x: 100, y: 200 });
    } finally {
      await d.stop();
    }
  }, 30_000);

  test("SSE: mascot:state / mascot:say (kısaltılmış, tam metin logda) / mascot:draw; /mascot/draws; durdur → Sleep", async () => {
    const data = mkdtempSync(join(tmpdir(), "yaren-mascot-"));
    d = await startDaemon({ port: PORTS[1], providerPorts: PORTS, env: { ...OFF, YAREN_DATA_DIR: data } });
    try {
      const evRes = await fetch(`${d.base}/events`);
      const evP = readSse(evRes, undefined, (ev) => ev === "mascot:draw");
      await Bun.sleep(200);
      const long = "Bu cevap çok uzun bir cevaptır ve maskotun altyazısında kısaltılmalıdır. " + "detay ".repeat(40);
      expect((await postJson(d.base, "/mascot/state", { state: "listening" })).status).toBe(200);
      const say = await (await postJson(d.base, "/mascot/say", { text: long })).json();
      expect(say.ok).toBe(true);
      expect(say.text.length).toBeLessThanOrEqual(121);
      expect(say.text.endsWith("…")).toBe(true);
      expect((await postJson(d.base, "/mascot/say", { text: "  " })).status).toBe(400);

      const bad = await postJson(d.base, "/mascot/draw", { kind: "ring", x: -1, y: 5 });
      expect(bad.status).toBe(400);
      const draw = await (await postJson(d.base, "/mascot/draw", { kind: "ring", x: 1152, y: 648 })).json();
      expect(draw.ok).toBe(true);
      expect(draw.spec).toEqual({ kind: "ring", x: 1152, y: 648, r: 26 });

      const events = await evP;
      expect(events.some((e) => e.ev === "mascot:state" && e.data.state === "listening")).toBe(true);
      const said = events.find((e) => e.ev === "mascot:say");
      expect(said?.data.text).toBe(say.text);
      const drawn = events.find((e) => e.ev === "mascot:draw");
      expect(drawn?.data).toMatchObject({ kind: "ring", x: 1152, y: 648, r: 26 });

      const active = await (await fetch(`${d.base}/mascot/draws`)).json();
      expect(active.draws.some((x: any) => x.id === draw.id)).toBe(true);

      // Tam metin loga yazılır (kısaltma sadece altyazıda)
      await Bun.sleep(150);
      const log = readFileSync(join(data, "logs", "yaren.log"), "utf8");
      expect(log).toContain("Bu cevap çok uzun bir cevaptır");

      const stop = await (await postJson(d.base, "/mascot/stop", {})).json();
      expect(stop).toEqual({ ok: true, state: "sleep" });
      expect((await (await fetch(`${d.base}/mascot/status`)).json()).state).toBe("sleep");
    } finally {
      await d.stop();
    }
  }, 30_000);
});

function fakeWorker(dir: string) {
  const p = join(dir, "fake-worker.py");
  writeFileSync(
    p,
    `#!/bin/sh
echo '{"ev":"ready","loadMs":1,"threads":1,"sr":16000,"step":1280}'
head -c 2560 >/dev/null
echo '{"ev":"update","t":0.08,"text":"Yaren, ter","words":[["Yaren,",0.9],["ter",0.8]],"guess":[]}'
cat >/dev/null
echo '{"ev":"final","t":0.4,"text":"Yaren, terminali aç","words":[["Yaren,",0.9],["terminali",0.95],["aç",0.99]],"guess":[]}'
`,
    { mode: 0o755 },
  );
  return p;
}

function fakeMic(dir: string) {
  const p = join(dir, "fake-mic.py");
  writeFileSync(
    p,
    `#!/usr/bin/python3
import sys, time
chunk = b"\\x00\\x01" * 1280
for _ in range(4):
    sys.stdout.buffer.write(chunk)
    sys.stdout.buffer.flush()
    time.sleep(0.03)
`,
    { mode: 0o755 },
  );
  return p;
}

function dummyModel(dir: string) {
  const m = join(dir, "model");
  mkdirSync(m, { recursive: true });
  for (const f of ["config.json", "tokenizer.json", "earlybird.safetensors"]) writeFileSync(join(m, f), "x");
  return m;
}

describe("FAZ 3 — kulak → maskot (3.7) + aksiyon → çizim (3.6)", () => {
  test("kulak akışı maskotu sürer: listening → working → completed + altyazı", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-mascot-ear-"));
    const env = {
      ...OFF,
      YAREN_VOICE_PYTHON: fakeWorker(dir),
      YAREN_VOICE_MIC_CMD: fakeMic(dir),
      YAREN_VOICE_MODEL_DIR: dummyModel(dir),
    };
    const P: [number, number, number] = [14464, 14465, 14466];
    const d = await startDaemon({ port: P[0], providerPorts: P, env });
    try {
      const evRes = await fetch(`${d.base}/events`);
      const evP = readSse(evRes, undefined, (ev) => ev === "mascot:say");
      await Bun.sleep(150);
      const earRes = await postJson(d.base, "/voice/ear/stream", {});
      expect(earRes.status).toBe(200);
      const earEvents = await readSse(earRes, undefined, (ev) => ev === "final");
      expect(earEvents.some((e) => e.ev === "final")).toBe(true);
      const evs = await evP;
      const states = evs.filter((e) => e.ev === "mascot:state").map((e) => e.data.state);
      expect(states).toContain("listening");
      expect(states).toContain("working");
      expect(states).toContain("completed");
      const said = evs.find((e) => e.ev === "mascot:say");
      expect(said?.data.text).toBe("terminali aç"); // uyandırma kelimesi atılmış metin altyazıda
    } finally {
      await d.stop();
    }
  }, 30_000);

  test("aksiyon hedefi çizimi: click → halka, hedefli click → kutu, mouse_move → ok", () => {
    const seen: Array<{ ev: string; data: any }> = [];
    setMascotEmitter((ev, data) => seen.push({ ev, data }));
    try {
      mascotActionDraw({ action: "click", x: 300, y: 400 });
      mascotActionDraw({ action: "click", x: 300, y: 400, target: "Kapat düğmesi" });
      mascotActionDraw({ action: "mouse_move", x: 500, y: 600, from: { x: 100, y: 200 } });
      mascotActionDraw({ action: "type", text: "x" }); // çizim yok
      const draws = seen.filter((e) => e.ev === "mascot:draw").map((e) => e.data);
      expect(draws).toHaveLength(3);
      expect(draws[0]).toMatchObject({ kind: "ring", x: 300, y: 400, r: 26 });
      expect(draws[1]).toMatchObject({ kind: "box", x: 300, y: 400, h: 52 });
      expect(draws[2]).toMatchObject({ kind: "arrow", from: { x: 100, y: 200 }, to: { x: 500, y: 600 } });
      expect(mascotDrawRaw({ kind: "ring", x: 1, y: 2 })).not.toBeNull();
      expect(mascotDrawRaw({ kind: "yok", x: 1 })).toBeNull();
    } finally {
      setMascotEmitter(null);
    }
  });

  test("YAREN_MASCOT_DRAW=0 otomatik çizimi kapatır", () => {
    const seen: unknown[] = [];
    const prev = process.env.YAREN_MASCOT_DRAW;
    setMascotEmitter((ev) => seen.push(ev));
    try {
      process.env.YAREN_MASCOT_DRAW = "0";
      mascotActionDraw({ action: "click", x: 10, y: 20 });
      expect(seen).toHaveLength(0);
    } finally {
      if (prev === undefined) delete process.env.YAREN_MASCOT_DRAW;
      else process.env.YAREN_MASCOT_DRAW = prev;
      setMascotEmitter(null);
    }
  });
});


