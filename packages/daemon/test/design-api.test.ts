import { describe, expect, test } from "bun:test";
import { startDaemon, type Daemon } from "./helpers";

const PORTS: [number, number, number] = [14470, 14471, 14472];
const OFF = { YAREN_PROVIDER_PORTS: "1,1,1", YAREN_SCHEDULER: "0", YAREN_MASCOT_CURSOR: "0", YAREN_VOICE_PREWARM: "0" };
const postJson = (base: string, path: string, body: unknown) =>
  fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("Tasarım — daemon API: ayarlar, yetenekler, onboarding", () => {
  let d: Daemon;

  test("ada varsayılan bottomCenter/Graphite, agentMode fast; ayar yaması alanları korur; onboarding 3 adım", async () => {
    d = await startDaemon({ port: PORTS[0], providerPorts: PORTS, env: { ...OFF } });
    try {
      const s = await (await fetch(`${d.base}/settings`)).json();
      expect(s.island).toMatchObject({ preset: "bottomCenter", palette: "Graphite", reduceMotion: false, reduceTransparency: false, launchAtStartup: false, trayVisible: true });
      expect(s.agentMode).toBe("fast");
      const patched = await (await postJson(d.base, "/settings", { island: { preset: "topCenter", reduceMotion: true }, agentMode: "plan" })).json();
      expect(patched.island).toMatchObject({ preset: "topCenter", reduceMotion: true });
      expect(patched.island.palette).toBe("Graphite");
      expect(patched.agentMode).toBe("plan");

      const caps = await (await fetch(`${d.base}/capabilities`)).json();
      expect(caps).toMatchObject({ brain: { address: "127.0.0.1:8080" }, sttAvailable: false });
      for (const k of ["screen", "accessibility", "microphone"]) expect(caps).toHaveProperty(`${k}.ok`);

      const onb = await (await fetch(`${d.base}/onboarding`)).json();
      expect(onb.steps).toEqual(["Agent", "Permissions", "Voice"]);
      expect(onb.stepOnOpen).toBe("permissions");
      expect(onb.flow).toBe("B"); // brain + kulak yok → manuel
      expect(onb.completed).toBe(false);
      expect(onb.canComplete).toBe(false);
      expect(onb.status).not.toMatch(/sk-[A-Za-z0-9]/);
      expect((await postJson(d.base, "/onboarding", { completed: true })).status).toBe(409); // STT yok
      const step = await (await postJson(d.base, "/onboarding", { step: "voice" })).json();
      expect(step.step).toBe("voice");
    } finally {
      await d.stop();
    }
  }, 30_000);
});

describe("Tasarım — daemon API: onay yanıtı, speculation, çizim süresi", () => {
  let d: Daemon;

  test("onay sınıflandırıcı; speculation yalnız hazırlık; çizim SpatialInk süresiyle gelir", async () => {
    d = await startDaemon({ port: PORTS[2], providerPorts: PORTS, env: { ...OFF } });
    try {
      expect(await (await postJson(d.base, "/confirm/reply", { text: "evet" })).json()).toEqual({ intent: "approve" });
      expect(await (await postJson(d.base, "/confirm/reply", { text: "hayır" })).json()).toEqual({ intent: "deny" });
      expect(await (await postJson(d.base, "/confirm/reply", { text: "ekranı temizle ve yeniden başlat" })).json()).toEqual({ intent: "newInstruction" });

      const st = await (await fetch(`${d.base}/speculation/status`)).json();
      expect(st.timing).toMatchObject({ pcmChunkMs: 10, sampleRate: 16000, speechStartMs: 120, preRollMs: 300, shortUtteranceMs: 420, longUtteranceMs: 560, maxClipMs: 25000, partialEveryMs: 950, endpointCandidateMs: 200, appIndexTtlMs: 60000 });
      expect(st.prewarm).toBe(true);
      const pred = await (await postJson(d.base, "/speculation/predict", { text: "open spotify" })).json();
      expect(pred.intent).toMatchObject({ intent: "openApp", target: "spotify", prepareOnly: true });
      expect(pred.prepare).toEqual({ kind: "warmAppIndex", target: "spotify" });
      const q = await (await postJson(d.base, "/speculation/predict", { text: "what time is it?" })).json();
      expect(q.intent).toMatchObject({ intent: "none", reason: "question" });
      expect(q.prepare).toEqual({ kind: "none" });

      const draw = await (await postJson(d.base, "/mascot/draw", { kind: "ring", x: 100, y: 120 })).json();
      expect(draw.ok).toBe(true);
      const draws = await (await fetch(`${d.base}/mascot/draws`)).json();
      const got = draws.draws.find((x: any) => x.id === draw.id);
      expect(got.durationMs).toBe(Math.round((0.34 + 104 / 950) * 1000)); // 2r=52 → (52+52)/950
    } finally {
      await d.stop();
    }
  }, 30_000);
});
