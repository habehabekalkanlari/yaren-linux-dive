import { describe, expect, test } from "bun:test";
import { bad, body, json } from "../src/http";
import { registerVoiceRoutes, type OnRoute, type Route } from "../src/routes/voice";

/** server.ts'teki on() ile aynı regex üretimi; yakalanan route'ları sırayla gezmek için. */
function makeRouter() {
  const routes: [string, RegExp, Route, string][] = [];
  const on: OnRoute = (method, path, h) => {
    routes.push([method, new RegExp("^" + path.replace(/:[a-z]+/g, "([^/]+)") + "$"), h, path]);
    return routes.length;
  };
  async function call(method: string, path: string, init: { payload?: unknown; raw?: Uint8Array; headers?: Record<string, string> } = {}) {
    const url = new URL("http://127.0.0.1:4096" + path);
    const headers = init.headers ?? (init.payload !== undefined ? { "content-type": "application/json" } : undefined);
    const reqBody = init.raw ?? (init.payload !== undefined ? JSON.stringify(init.payload) : undefined);
    const req = new Request(url, { method, headers, body: reqBody as any });
    for (const [m, re, h] of routes) {
      if (m !== method) continue;
      const match = url.pathname.match(re);
      if (!match) continue;
      return h(req, url, match.slice(1).map(decodeURIComponent));
    }
    return new Response("bulunamadı", { status: 404 });
  }
  return { routes, on, call };
}

const tick = () => new Promise((r) => setTimeout(r, 5));

function setup() {
  const { routes, on, call } = makeRouter();
  const c = {
    transcribeArgs: [] as { audio: Uint8Array; mime: string }[],
    prewarm: 0,
    loggedUnavailable: [] as any[],
    cancelledTts: [] as string[],
    presence: [] as string[],
    voiceSkills: [] as string[],
    saidOut: [] as string[],
    stopWake: 0,
    startWake: [] as (() => void)[],
    emitted: [] as { ev: string; data: any }[],
    sseCalls: 0,
    sseOpts: null as any,
    loggedOpts: null as any,
    loggedOnEvent: null as ((e: any) => void) | null,
    created: [] as any[],
  };
  let earStatusVal: any = { ok: true, engine: "earlybird", model: "m" };
  let transcribeResult: any = { ok: true, text: "hey yaren merhaba" };
  let ttsSpeaking = false;
  let startResult: any = { ok: true };
  let finishCalls = 0;
  let cancelCalls = 0;
  let doneResolve: (() => void) | null = null;

  const fakeSess: any = {
    active: true,
    start: () => startResult,
    finish: async () => {
      finishCalls++;
    },
    cancel: () => {
      cancelCalls++;
      fakeSess.active = false;
    },
    done: new Promise<void>((r) => (doneResolve = r)),
  };

  const ear: { current: any } = { current: null };

  registerVoiceRoutes(on, {
    voiceStatus: (() => ({ ok: true, engine: "whisper" })) as any,
    earStatus: (() => earStatusVal) as any,
    transcribe: (async (audio: Uint8Array, mime: string) => {
      c.transcribeArgs.push({ audio, mime });
      return transcribeResult;
    }) as any,
    stripWakeWord: ((t: string) => t.replace(/^hey yaren\s*/i, "")) as any,
    prewarmEar: (() => {
      c.prewarm++;
      return true;
    }) as any,
    logEarUnavailable: ((st: any) => void c.loggedUnavailable.push(st)) as any,
    createEarSession: ((onEvent: any, opts: any) => {
      c.loggedOnEvent = onEvent;
      c.loggedOpts = opts;
      c.created.push({ onEvent, opts });
      return fakeSess;
    }) as any,
    ear,
    tts: { isSpeaking: () => ttsSpeaking },
    cancelTts: ((reason: string) => void c.cancelledTts.push(reason)) as any,
    setPresence: (m: string) => void c.presence.push(m),
    handleVoiceSkill: (t: string) => void c.voiceSkills.push(t),
    sayOut: (t: string) => void c.saidOut.push(t),
    stopWake: () => void c.stopWake++,
    startWake: (cb: () => void) => void c.startWake.push(cb),
    onWake: () => {},
    sse: ((run: any, opts: any) => {
      c.sseCalls++;
      c.sseOpts = opts;
      const emit = (ev: string, data: unknown) => void c.emitted.push({ ev, data });
      void run(emit);
      return new Response("sse", { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as any,
    json,
    bad,
    body,
  });

  return {
    routes,
    call,
    c,
    ear,
    fakeSess,
    setEarStatus: (v: any) => void (earStatusVal = v),
    setTranscribe: (v: any) => void (transcribeResult = v),
    setTtsSpeaking: (v: boolean) => void (ttsSpeaking = v),
    setStartResult: (v: any) => void (startResult = v),
    resolveDone: () => doneResolve?.(),
    finishCalls: () => finishCalls,
    cancelCalls: () => cancelCalls,
  };
}

describe("voice route modülü — kayıt ve akış regresyonu", () => {
  test("6 route birebir method/path ve aynı sırayla kaydedilir", () => {
    const { routes } = setup();
    expect(routes.map(([m, , , p]) => `${m} ${p}`)).toEqual([
      "GET /voice/status",
      "POST /voice/transcribe",
      "GET /voice/ear/status",
      "POST /voice/ear/prewarm",
      "POST /voice/ear/stop",
      "POST /voice/ear/stream",
    ]);
  });

  test("/voice/status, /voice/ear/status, prewarm ve transcribe başarı/hata yolları", async () => {
    const { call, c, setEarStatus, setTranscribe } = setup();

    expect(await (await call("GET", "/voice/status")).json()).toEqual({ ok: true, engine: "whisper", ear: { ok: true, engine: "earlybird", model: "m" } });
    expect(await (await call("GET", "/voice/ear/status")).json()).toEqual({ ok: true, engine: "earlybird", model: "m" });
    expect(await (await call("POST", "/voice/ear/prewarm")).json()).toEqual({ ok: true });
    expect(c.prewarm).toBe(1);

    // transcribe başarı: mime başlıktan, wake word strip edilir
    const audio = new Uint8Array([1, 2, 3, 4]);
    const ok = await call("POST", "/voice/transcribe", { raw: audio, headers: { "x-audio-type": "audio/ogg", "content-type": "application/octet-stream" } });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, raw: "hey yaren merhaba", text: "merhaba" });
    expect(c.transcribeArgs[0].mime).toBe("audio/ogg");
    expect(Array.from(c.transcribeArgs[0].audio)).toEqual([1, 2, 3, 4]);

    // başlık yoksa audio/webm
    await call("POST", "/voice/transcribe", { raw: audio });
    expect(c.transcribeArgs[1].mime).toBe("audio/webm");

    // hata → 422 + r gövdesi
    setTranscribe({ ok: false, error: "çözülemedi" });
    const fail = await call("POST", "/voice/transcribe", { raw: audio });
    expect(fail.status).toBe(422);
    expect(await fail.json()).toEqual({ ok: false, error: "çözülemedi" });

    // ear hata durumu
    setEarStatus({ ok: false, engine: "earlybird", model: "m", reason: "model yok", hint: "kur" });
    expect(await (await call("GET", "/voice/ear/status")).json()).toMatchObject({ ok: false, reason: "model yok" });
  });

  test("/voice/ear/stop: oturum yokken stopping:false, varken finish çağrılır", async () => {
    const { call, ear, fakeSess, finishCalls } = setup();
    expect(await (await call("POST", "/voice/ear/stop")).json()).toEqual({ ok: true, stopping: false });

    ear.current = fakeSess;
    const stop = await call("POST", "/voice/ear/stop");
    expect(stop.status).toBe(200);
    expect(await stop.json()).toEqual({ ok: true, stopping: true });
    await tick();
    expect(finishCalls()).toBe(1);
  });

  test("/voice/ear/stream hata yolları: aktifken 409, kulak hazır değilse 503 + logEarUnavailable", async () => {
    const { call, ear, fakeSess, c, setEarStatus } = setup();

    ear.current = fakeSess;
    const busy = await call("POST", "/voice/ear/stream");
    expect(busy.status).toBe(409);
    expect((await busy.json()).error).toBe("Zaten dinliyorum — önce bitir");
    expect(c.sseCalls).toBe(0);

    ear.current = null;
    setEarStatus({ ok: false, reason: "model yok", hint: "kurulum gerek" });
    const unavailable = await call("POST", "/voice/ear/stream");
    expect(unavailable.status).toBe(503);
    expect((await unavailable.json()).error).toBe("model yok — kurulum gerek");
    expect(c.loggedUnavailable.length).toBe(1);
    expect(c.sseCalls).toBe(0);
  });

  test("/voice/ear/stream start başarısız: ear.current temizlenir, wake geri açılır", async () => {
    const { call, ear, c, setStartResult } = setup();
    setStartResult({ ok: false, reason: "açılamadı" });
    const res = await call("POST", "/voice/ear/stream");
    expect(res.status).toBe(200); // SSE yanıtı başladı
    expect(c.sseCalls).toBe(1);
    expect(c.stopWake).toBe(1);
    expect(ear.current).toBeNull(); // start başarısız → null
    expect(c.startWake.length).toBe(1); // wake geri açıldı
  });

  test("/voice/ear/stream akışı: barge/update/final/error/ready, barge-in, echo guard bypass, kopmada cancel", async () => {
    const { call, ear, fakeSess, c, setTtsSpeaking, resolveDone, cancelCalls } = setup();
    const prevEcho = process.env.YAREN_ECHO_GUARD;
    process.env.YAREN_ECHO_GUARD = "0";
    try {
      const res = await call("POST", "/voice/ear/stream");
      expect(res.status).toBe(200);
      expect(c.sseCalls).toBe(1);
      expect(c.sseOpts?.persistent).toBeUndefined(); // /voice/ear/stream persistent değil
      expect(ear.current).toBe(fakeSess);
      expect(c.stopWake).toBe(1);
      expect(c.created.length).toBe(1);

      // isTtsSpeaking tts.isSpeaking'e bağlı
      setTtsSpeaking(true);
      expect(c.loggedOpts.isTtsSpeaking()).toBe(true);
      setTtsSpeaking(false);
      expect(c.loggedOpts.isTtsSpeaking()).toBe(false);

      const onEvent = c.loggedOnEvent!;
      // barge → tts konuşurken cancelTts("barge-in")
      setTtsSpeaking(true);
      onEvent({ ev: "barge" });
      expect(c.cancelledTts).toEqual(["barge-in"]);
      setTtsSpeaking(false);

      // update → wake word strip + emit + presence voice
      onEvent({ ev: "update", t: 1, text: "hey yaren aç", words: [], guess: [] });
      expect(c.emitted.at(-1)).toEqual({ ev: "update", data: { t: 1, text: "aç", raw: "hey yaren aç", words: [], guess: [] } });
      expect(c.presence.at(-1)).toBe("voice");

      // final → emit + presence idle + handleVoiceSkill
      onEvent({ ev: "final", t: 2, text: "hey yaren kapat", words: [], guess: [] });
      expect(c.emitted.at(-1)).toEqual({ ev: "final", data: { t: 2, text: "kapat", raw: "hey yaren kapat", words: [], guess: [] } });
      expect(c.presence.at(-1)).toBe("idle");
      expect(c.voiceSkills).toEqual(["kapat"]);

      // error → emit error + presence idle + sayOut
      onEvent({ ev: "error", message: "worker hatası" });
      expect(c.emitted.at(-1)).toEqual({ ev: "error", data: { message: "worker hatası" } });
      expect(c.saidOut).toEqual(["worker hatası"]);

      // ready → emit ready + presence listen
      onEvent({ ev: "ready", loadMs: 5, sr: 16000, step: 10 });
      expect(c.emitted.at(-1)).toMatchObject({ ev: "ready" });
      expect(c.presence.at(-1)).toBe("listen");

      // istemci koptu → aktifse sess.cancel()
      c.sseOpts.onClose();
      expect(cancelCalls()).toBe(1);

      // akış bitti → ear.current null, wake geri açılır
      resolveDone();
      await tick();
      expect(ear.current).toBeNull();
      expect(c.startWake.length).toBe(1);
    } finally {
      if (prevEcho === undefined) delete process.env.YAREN_ECHO_GUARD;
      else process.env.YAREN_ECHO_GUARD = prevEcho;
    }
  });
});
