import { describe, expect, test } from "bun:test";
import { createWakeEar } from "../src/wake-ear";

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

type SetupOpts = {
  earStatus?: any;
  startResult?: any;
  listenMs?: number;
  ttsWaitMaxMs?: number;
  ttsPollMs?: number;
  ttsSpeakingInitially?: boolean;
  echoState?: any;
  runChatImpl?: (sessionId: string, text: string, origin: "voice" | "schedule") => Promise<void>;
  echoGuard?: string;
};

function setup(opts: SetupOpts = {}) {
  const logs: string[] = [];
  const origLog = console.log;
  console.log = (...a: unknown[]) => void logs.push(a.map(String).join(" "));

  const state = {
    stopWake: 0,
    startWake: [] as (() => void)[],
    presence: [] as string[],
    createdSessions: [] as any[],
    chatCalls: [] as { sessionId: string; text: string; origin: string }[],
    unavailableLogged: [] as any[],
    cancelledTts: [] as string[],
    finishCalls: 0,
    cancelCalls: 0,
    ttsSpeaking: opts.ttsSpeakingInitially ?? false,
    echo: opts.echoState ?? { speaking: false, startedAt: null, endedAt: null, lastText: null },
    onEvent: null as ((e: any) => void) | null,
    sessionOpts: null as { isTtsSpeaking: () => boolean } | null,
    startCalls: 0,
    doneResolve: null as (() => void) | null,
    sess: null as any,
  };

  const ear: { current: any } = { current: null };

  const wakeEar = createWakeEar({
    earStatus: () => (opts.earStatus ?? { ok: true, engine: "seda", model: "Seda v0.2" }) as any,
    logEarUnavailable: (st: any) => void state.unavailableLogged.push(st),
    createEarSession: ((onEvent: any, sOpts: any) => {
      state.onEvent = onEvent;
      state.sessionOpts = sOpts;
      const sess: any = {
        active: true,
        start: () => {
          state.startCalls++;
          const r = opts.startResult ?? { ok: true };
          if (!r.ok) sess.active = false;
          return r;
        },
        finish: async () => {
          state.finishCalls++;
        },
        cancel: () => {
          state.cancelCalls++;
          sess.active = false;
          state.doneResolve?.();
        },
        done: new Promise<void>((r) => {
          state.doneResolve = r;
        }),
      };
      state.sess = sess;
      return sess;
    }) as any,
    ear,
    stripWakeWord: (t: string) => t.replace(/^\s*(hey\s+)?(?:yaren|yaran)[\s,.:!-]*/i, "").trim(),
    tts: { isSpeaking: () => state.ttsSpeaking },
    cancelTts: (reason?: string) => void state.cancelledTts.push(reason ?? ""),
    getEchoState: () => state.echo,
    setPresence: (m) => void state.presence.push(m),
    sessions: {
      create: async (o) => {
        state.createdSessions.push(o);
        return { id: "voice-s1" };
      },
    },
    runInBackground: async (sessionId, text, origin) => {
      state.chatCalls.push({ sessionId, text, origin });
      if (opts.runChatImpl) await opts.runChatImpl(sessionId, text, origin);
    },
    stopWake: () => void state.stopWake++,
    startWake: (cb) => void state.startWake.push(cb),
    onWake: () => {},
    listenMs: opts.listenMs ?? 200,
    ttsWaitMaxMs: opts.ttsWaitMaxMs ?? 300,
    ttsPollMs: opts.ttsPollMs ?? 5,
  });

  const emitAndFinish = (e: any) => {
    state.onEvent?.(e);
    if (e.ev === "final" || e.ev === "error") {
      if (state.sess) state.sess.active = false;
      state.doneResolve?.();
    }
  };

  return {
    wakeEar,
    state,
    ear,
    logs,
    emitAndFinish,
    restore: () => void (console.log = origLog),
  };
}

describe("wake-ear — wake sonrası kulak/STT → sohbet → cevap → wake dönüşü", () => {
  test("ready → final → mevcut sohbet akışı + tek satır loglar + wake durdur/geri aç", async () => {
    const s = setup();
    try {
      const done = s.wakeEar.trigger();
      await tick();

      // Dinleme sırasında wake durdurulmuş ve ear oturumu açılmış olmalı
      expect(s.state.stopWake).toBe(1);
      expect(s.state.startCalls).toBe(1);
      expect(s.ear.current).toBe(s.state.sess);
      expect(s.state.startWake.length).toBe(0);

      // ready → [ear] dinliyor + presence listen
      s.state.onEvent?.({ ev: "ready", loadMs: 10, sr: 16000, step: 1280 });
      expect(s.logs).toContain("[ear] dinliyor");
      expect(s.state.presence).toContain("listen");

      // Dinleme sırasında tekrar trigger() ikinci oturum açmamalı
      await s.wakeEar.trigger();
      expect(s.state.startCalls).toBe(1);

      // final → [ear] metin="..." → sohbet akışı → [ear] cevap
      s.emitAndFinish({ ev: "final", t: 2.1, text: "hey yaren saat\nkaç", words: [], guess: [] });
      await done;

      expect(s.logs).toContain('[ear] metin="saat kaç"');
      expect(s.logs).toContain("[ear] cevap");
      expect(s.logs.every((l) => !l.includes("\n"))).toBe(true);
      expect(s.state.createdSessions).toEqual([{ title: "🎙 saat kaç" }]);
      expect(s.state.chatCalls).toEqual([{ sessionId: "voice-s1", text: "saat kaç", origin: "voice" }]);

      // Sıralama: dinliyor → metin → cevap
      const iListen = s.logs.indexOf("[ear] dinliyor");
      const iText = s.logs.indexOf('[ear] metin="saat kaç"');
      const iReply = s.logs.indexOf("[ear] cevap");
      expect(iListen).toBeGreaterThanOrEqual(0);
      expect(iText).toBeGreaterThan(iListen);
      expect(iReply).toBeGreaterThan(iText);

      // Bitince ear temizlenir ve wake dinlemeye döner
      expect(s.ear.current).toBeNull();
      expect(s.state.startWake.length).toBe(1);
    } finally {
      s.restore();
    }
  });

  test("kısa dinleme penceresi dolunca session.finish() çağrılır", async () => {
    const s = setup({ listenMs: 40 });
    try {
      const done = s.wakeEar.trigger();
      await tick();
      s.state.onEvent?.({ ev: "ready", loadMs: 5, sr: 16000, step: 1280 });
      expect(s.logs).toContain("[ear] dinliyor");

      await tick(70);
      expect(s.state.finishCalls).toBe(1);

      // Boş final gelirse sohbete gönderilmez ve wake geri açılır
      s.emitAndFinish({ ev: "final", t: 1, text: "   ", words: [], guess: [] });
      await done;
      expect(s.state.chatCalls).toEqual([]);
      expect(s.logs).toContain('[ear] metin=""');
      expect(s.logs).not.toContain("[ear] cevap");
      expect(s.state.startWake.length).toBe(1);
    } finally {
      s.restore();
    }
  });

  test("selamlama TTS konuşurken bekler, bitince ear açar", async () => {
    const s = setup({ ttsSpeakingInitially: true, ttsWaitMaxMs: 300, ttsPollMs: 10 });
    try {
      const done = s.wakeEar.trigger();
      await tick(25);
      expect(s.state.stopWake).toBe(1);
      expect(s.state.startCalls).toBe(0); // TTS bitmeden açılmaz

      s.state.ttsSpeaking = false;
      await tick(30);
      expect(s.state.startCalls).toBe(1);

      s.state.onEvent?.({ ev: "ready", loadMs: 5, sr: 16000, step: 1280 });
      s.emitAndFinish({ ev: "final", t: 1.5, text: "merhaba", words: [], guess: [] });
      await done;
      expect(s.state.chatCalls).toEqual([{ sessionId: "voice-s1", text: "merhaba", origin: "voice" }]);
      expect(s.state.startWake.length).toBe(1);
    } finally {
      s.restore();
    }
  });

  test("echo-guard kendi 'efendim abi' sesini düşürür ve sohbete göndermez", async () => {
    const prev = process.env.YAREN_ECHO_GUARD;
    delete process.env.YAREN_ECHO_GUARD;
    const s = setup({
      echoState: {
        speaking: false,
        startedAt: Date.now() - 1000,
        endedAt: Date.now() - 200,
        lastText: "efendim abi",
      },
    });
    try {
      const done = s.wakeEar.trigger();
      await tick();
      s.state.onEvent?.({ ev: "ready", loadMs: 5, sr: 16000, step: 1280 });
      s.emitAndFinish({ ev: "final", t: 1, text: "efendim abi", words: [], guess: [] });
      await done;

      expect(s.state.chatCalls).toEqual([]);
      expect(s.logs).not.toContain("[ear] cevap");
      expect(s.state.startWake.length).toBe(1);
    } finally {
      if (prev === undefined) delete process.env.YAREN_ECHO_GUARD;
      else process.env.YAREN_ECHO_GUARD = prev;
      s.restore();
    }
  });

  test("ear hazır değilse veya start başarısızsa wake dinlemeye geri döner", async () => {
    const unavail = setup({ earStatus: { ok: false, engine: "seda", reason: "model yok" } });
    try {
      await unavail.wakeEar.trigger();
      expect(unavail.state.stopWake).toBe(1);
      expect(unavail.state.unavailableLogged.length).toBe(1);
      expect(unavail.state.startCalls).toBe(0);
      expect(unavail.state.startWake.length).toBe(1);
    } finally {
      unavail.restore();
    }

    const startFail = setup({ startResult: { ok: false, error: "mikrofon yok" } });
    try {
      await startFail.wakeEar.trigger();
      expect(startFail.state.stopWake).toBe(1);
      expect(startFail.ear.current).toBeNull();
      expect(startFail.state.startWake.length).toBe(1);
      expect(startFail.logs.some((l) => l.includes("[ear] hata"))).toBe(true);
    } finally {
      startFail.restore();
    }
  });

  test("sohbet akışı hata verse bile wake dinlemeye döner", async () => {
    const s = setup({
      runChatImpl: async () => {
        throw new Error("model kapalı");
      },
    });
    try {
      const done = s.wakeEar.trigger();
      await tick();
      s.state.onEvent?.({ ev: "ready", loadMs: 5, sr: 16000, step: 1280 });
      s.emitAndFinish({ ev: "final", t: 1, text: "test soru", words: [], guess: [] });
      await done;

      expect(s.logs).toContain('[ear] metin="test soru"');
      expect(s.logs.some((l) => l.includes("[ear] hata"))).toBe(true);
      expect(s.state.startWake.length).toBe(1);
    } finally {
      s.restore();
    }
  });

  test("stop() çağrılınca aktif oturum iptal edilir ve wake yeniden başlatılmaz", async () => {
    const s = setup();
    try {
      const done = s.wakeEar.trigger();
      await tick();
      s.state.onEvent?.({ ev: "ready", loadMs: 5, sr: 16000, step: 1280 });
      s.wakeEar.stop();
      await done;

      expect(s.state.cancelCalls).toBe(1);
      expect(s.ear.current).toBeNull();
      expect(s.state.startWake.length).toBe(0);
    } finally {
      s.restore();
    }
  });
});
