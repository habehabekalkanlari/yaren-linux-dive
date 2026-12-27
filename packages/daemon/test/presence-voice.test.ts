import { describe, expect, test } from "bun:test";
import { createPresenceVoice } from "../src/presence-voice";

function setup() {
  const broadcasts: { ev: string; data: any }[] = [];
  const spoken: string[] = [];
  const state = {
    speaking: false,
    muted: false,
    statusOk: true,
    echo: { endedAt: 0, speaking: false, startedAt: 0, lastText: "" } as any,
    throwOnSpeak: false,
    logs: [] as string[],
  };
  const pv = createPresenceVoice({
    broadcast: (ev, data) => void broadcasts.push({ ev, data }),
    tts: { isSpeaking: () => state.speaking, isMuted: () => state.muted } as any,
    ttsStatus: (() => ({ ok: state.statusOk })) as any,
    speakTts: ((text: string) => {
      if (state.throwOnSpeak) throw new Error("ses motoru yok");
      spoken.push(text);
    }) as any,
    getEchoState: () => state.echo,
  });
  return { pv, broadcasts, spoken, state };
}

const tick = () => new Promise((r) => setTimeout(r, 2));

describe("presence-voice — presence yayını, wake throttle, sayGuide/sayOut", () => {
  test("setPresence: getter güncellenir, aynı modda tekrar yayın yok, farklı modda yayın var", () => {
    const { pv, broadcasts } = setup();
    expect(pv.getPresenceMode()).toBe("idle");
    expect(broadcasts).toEqual([]);

    pv.setPresence("listen");
    expect(pv.getPresenceMode()).toBe("listen");
    expect(broadcasts.length).toBe(1);
    expect(broadcasts[0].ev).toBe("presence");
    expect(broadcasts[0].data).toMatchObject({ mode: "listen" });
    expect(typeof broadcasts[0].data.at).toBe("number");

    pv.setPresence("listen"); // aynı mod → tekrar yayın yok
    expect(broadcasts.length).toBe(1);

    pv.setPresence("voice");
    expect(pv.getPresenceMode()).toBe("voice");
    expect(broadcasts.length).toBe(2);
    expect(broadcasts[1].data.mode).toBe("voice");
  });

  test("sayOut: trim eder, boş metni sessize almaz, YAREN_TTS=0 ise konuşmaz", async () => {
    const { pv, spoken } = setup();
    const prev = process.env.YAREN_TTS;
    try {
      delete process.env.YAREN_TTS;
      pv.sayOut("  merhaba  ");
      expect(spoken).toEqual(["merhaba"]);
      pv.sayOut("   ");
      pv.sayOut("");
      expect(spoken).toEqual(["merhaba"]);

      process.env.YAREN_TTS = "0";
      pv.sayOut("sessiz");
      expect(spoken).toEqual(["merhaba"]);
    } finally {
      if (prev === undefined) delete process.env.YAREN_TTS;
      else process.env.YAREN_TTS = prev;
    }
  });

  test("sayOut: speakTts hata verirse uyarı loglar, fırlatmaz", async () => {
    const { pv, state } = setup();
    state.throwOnSpeak = true;
    const warns: string[] = [];
    const orig = console.warn;
    console.warn = (...a: unknown[]) => void warns.push(a.map(String).join(" "));
    try {
      expect(() => pv.sayOut("test")).not.toThrow();
    } finally {
      console.warn = orig;
    }
    expect(warns.some((w) => w.includes("[tts] seslendirme başarısız"))).toBe(true);
  });

  test("sayGuide: YAREN_TTS=0, muted veya ttsStatus.ok=false iken sessiz; hazırsa speakTts", async () => {
    const { pv, spoken, state } = setup();
    const prev = process.env.YAREN_TTS;
    try {
      delete process.env.YAREN_TTS;
      pv.sayGuide("rehber");
      expect(spoken).toEqual(["rehber"]);

      state.muted = true;
      pv.sayGuide("sessiz");
      expect(spoken).toEqual(["rehber"]);
      state.muted = false;

      state.statusOk = false;
      pv.sayGuide("hazır değil");
      expect(spoken).toEqual(["rehber"]);
      state.statusOk = true;

      process.env.YAREN_TTS = "0";
      pv.sayGuide("kapalı");
      expect(spoken).toEqual(["rehber"]);

      // hata fırlatsa bile sessizce yutulur
      delete process.env.YAREN_TTS;
      state.throwOnSpeak = true;
      expect(() => pv.sayGuide("hata")).not.toThrow();
    } finally {
      if (prev === undefined) delete process.env.YAREN_TTS;
      else process.env.YAREN_TTS = prev;
    }
  });

  test("onWake: ilk çağrı wake+presence+selamlama yapar, ikinci çağrı throttle ile yutulur", async () => {
    const { pv, broadcasts, spoken } = setup();
    pv.onWake();
    await tick();
    expect(broadcasts.map((b) => b.ev)).toEqual(["wake", "presence"]);
    expect(broadcasts[0].data).toMatchObject({});
    expect(typeof broadcasts[0].data.at).toBe("number");
    expect(broadcasts[1].data.mode).toBe("listen");
    expect(spoken).toEqual(["efendim abi"]);
    expect(pv.getPresenceMode()).toBe("listen");

    // 20 sn içinde ikinci çağrı yutulur
    pv.onWake();
    expect(broadcasts.length).toBe(2);
    expect(spoken).toEqual(["efendim abi"]);
  });

  test("onWake: tts konuşurken veya echo yakın zamanda bittiyse tetiklenmez", async () => {
    const speaking = setup();
    speaking.state.speaking = true;
    speaking.pv.onWake();
    expect(speaking.broadcasts).toEqual([]);
    expect(speaking.spoken).toEqual([]);

    const echoRecent = setup();
    echoRecent.state.echo.endedAt = Date.now();
    echoRecent.pv.onWake();
    expect(echoRecent.broadcasts).toEqual([]);
    expect(echoRecent.spoken).toEqual([]);

    const echoOld = setup();
    echoOld.state.echo.endedAt = Date.now() - 5000; // 3 sn'den eski → tetiklenir
    echoOld.pv.onWake();
    expect(echoOld.broadcasts.map((b) => b.ev)).toEqual(["wake", "presence"]);
    expect(echoOld.spoken).toEqual(["efendim abi"]);
  });

  test("onWake: afterWake kancası selamlamadan sonra bir kez çağrılır, throttle'da çağrılmaz", () => {
    const order: string[] = [];
    const pv = createPresenceVoice({
      broadcast: (ev) => void order.push(`b:${ev}`),
      tts: { isSpeaking: () => false, isMuted: () => false } as any,
      ttsStatus: (() => ({ ok: true })) as any,
      speakTts: ((text: string) => void order.push(`tts:${text}`)) as any,
      getEchoState: () => ({ endedAt: 0, speaking: false, startedAt: 0, lastText: "" }) as any,
      afterWake: () => void order.push("afterWake"),
    });
    pv.onWake();
    pv.onWake(); // throttle
    expect(order).toEqual(["b:wake", "b:presence", "tts:efendim abi", "afterWake"]);
  });
});
