import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PiperTts, splitSentences, stripForSpeech } from "../src/tts";
import { startDaemon } from "./helpers";

const sleep = (ms: number) => Bun.sleep(ms);

async function waitFor(fn: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await sleep(15);
  }
  throw new Error("beklenen koşul zaman aşımına uğradı");
}

type Line = { kind: string; ts: number; text: string };

const FAKE_PIPER = `#!/bin/sh
OUT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --output_file) OUT="$2"; shift 2 ;;
    --model) shift 2 ;;
    *) shift ;;
  esac
done
IFS= read -r line
printf 'synth:%s:%s\\n' "$(date +%s%3N)" "$line" >> "$FAKE_LOG"
{ printf '%s\\n' "$line"; head -c 200 /dev/zero | tr '\\0' 'x'; } > "$OUT"
`;

const FAKE_PLAYER = `#!/bin/sh
S=$(head -n 1 "$1")
printf 'play:%s:%s\\n' "$(date +%s%3N)" "$S" >> "$FAKE_LOG"
sleep "\${FAKE_PLAY_SLEEP:-0.02}"
printf 'end:%s:%s\\n' "$(date +%s%3N)" "$S" >> "$FAKE_LOG"
`;

describe("Piper TTS — cümle bölme ve temizleme", () => {
  test("'Merhaba abi' tek cümle; noktalama ve satır sonu cümle sınırıdır", () => {
    expect(splitSentences("Merhaba abi")).toEqual(["Merhaba abi"]);
    expect(splitSentences("Bir cümle. İki cümle! Üç?").length).toBe(3);
    expect(splitSentences("Satır bir\nSatır iki")).toEqual(["Satır bir", "Satır iki"]);
    expect(splitSentences("   ...  ")).toEqual([]);
    const long = splitSentences("a".repeat(50) + ", " + "b".repeat(50), 30);
    expect(long.length).toBeGreaterThan(1);
    expect(long.every((s) => s.length <= 30)).toBe(true);
  });

  test("kod blokları ve markdown konuşmaya girmez", () => {
    const s = stripForSpeech("Merhaba **abi**\n```js\nconst x = 1;\n```\n[link](http://x) son.");
    expect(s).toContain("Merhaba abi");
    expect(s).not.toContain("const x");
    expect(s).not.toContain("http://x");
    expect(splitSentences(stripForSpeech("İlk.\n```\nblok\n```\nİkinci."))).toEqual(["İlk.", "İkinci."]);
  });
});

describe("Piper TTS — kuyruk, iptal, model yokluğu", () => {
  let dir: string;
  let piper: string;
  let player: string;
  let log: string;
  let model: string;

  const makeTts = (opts: {
    model?: string;
    piperBin?: string | null;
    player?: string | null;
    pauseMs?: number;
    playSleep?: string;
    emit?: (ev: string, d: unknown) => void;
  }) =>
    new PiperTts({
      model: opts.model ?? model,
      outFile: join(dir, "yaren.wav"),
      piperBin: opts.piperBin === undefined ? piper : opts.piperBin,
      player: opts.player === undefined ? player : opts.player,
      pauseMs: opts.pauseMs ?? 30,
      emit: opts.emit ?? null,
      env: { ...process.env, FAKE_LOG: log, FAKE_PLAY_SLEEP: opts.playSleep ?? "0.02" },
    });

  const readLines = (): Line[] =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => {
            const [kind, ts, ...rest] = l.split(":");
            return { kind, ts: Number(ts), text: rest.join(":") };
          })
      : [];

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "yaren-tts-test-"));
    piper = join(dir, "fake-piper-tts");
    player = join(dir, "fake-player");
    log = join(dir, "calls.log");
    model = join(dir, "tr_TR-dfki-medium.onnx");
    writeFileSync(piper, FAKE_PIPER);
    writeFileSync(player, FAKE_PLAYER);
    writeFileSync(model, "dummy-model");
    chmodSync(piper, 0o755);
    chmodSync(player, 0o755);
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("model yoksa açık hata; eSpeak'e düşmez, hiçbir süreç çalışmaz", async () => {
    const t = makeTts({ model: join(dir, "yok.onnx") });
    const st = t.status();
    expect(st.ok).toBe(false);
    expect(st.engine).toBe("piper-tts");
    expect(st.modelExists).toBe(false);
    expect(st.error).toContain("bulunamadı");
    expect(st.error).toContain("eSpeak'e düşülmez");
    const errors: any[] = [];
    t.setEmitter((ev, d) => errors.push({ ev, d }));
    const r = t.speak("Merhaba abi");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("eSpeak'e düşülmez");
    await sleep(50);
    expect(readLines().length).toBe(0);
    expect(errors.some((e) => e.ev === "tts:error")).toBe(true);
  });

  test("piper-tts komutu yoksa hata (model var olsa bile fallback yok)", () => {
    const t = makeTts({ piperBin: join(dir, "olmayan-piper") });
    const st = t.status();
    expect(st.ok).toBe(false);
    expect(st.error).toContain("piper-tts komutu bulunamadı");
  });

  test("cümleler tek kuyruktan sırayla okunur; aralarında ayarlanan duraklama vardır", async () => {
    const events: { ev: string; data: any }[] = [];
    const t = makeTts({ pauseMs: 80, emit: (ev, data) => events.push({ ev, data }) });
    const r = t.speak("Birinci cümle. İkinci cümle.");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.sentences).toBe(2);
    await waitFor(() => events.some((e) => e.ev === "tts:done"));
    const lines = readLines();
    expect(lines.map((l) => `${l.kind}:${l.text}`)).toEqual([
      "synth:Birinci cümle.",
      "play:Birinci cümle.",
      "end:Birinci cümle.",
      "synth:İkinci cümle.",
      "play:İkinci cümle.",
      "end:İkinci cümle.",
    ]);
    const end1 = lines.find((l) => l.kind === "end" && l.text === "Birinci cümle.")!;
    const synth2 = lines.find((l) => l.kind === "synth" && l.text === "İkinci cümle.")!;
    expect(synth2.ts - end1.ts).toBeGreaterThanOrEqual(50); // 80ms duraklama (ölçüm payı)
    const sentences = events.filter((e) => e.ev === "tts:sentence").map((e) => e.data.index);
    expect(sentences).toEqual([0, 1]);
    expect(t.isSpeaking()).toBe(false);
  });
});


describe("Piper TTS — iptal, sessizlik ve daemon API", () => {
  let dir: string;
  let piper: string;
  let player: string;
  let log: string;
  let model: string;

  const makeTts = (playSleep: string, emit?: (ev: string, d: unknown) => void) =>
    new PiperTts({
      model,
      outFile: join(dir, "yaren.wav"),
      piperBin: piper,
      player,
      pauseMs: 20,
      emit: emit ?? null,
      env: { ...process.env, FAKE_LOG: log, FAKE_PLAY_SLEEP: playSleep },
    });

  const lines = (): Line[] =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => {
            const [kind, ts, ...rest] = l.split(":");
            return { kind, ts: Number(ts), text: rest.join(":") };
          })
      : [];

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "yaren-tts-cancel-"));
    piper = join(dir, "fake-piper-tts");
    player = join(dir, "fake-player");
    log = join(dir, "calls.log");
    model = join(dir, "tr_TR-dfki-medium.onnx");
    writeFileSync(piper, FAKE_PIPER);
    writeFileSync(player, FAKE_PLAYER);
    writeFileSync(model, "dummy-model");
    chmodSync(piper, 0o755);
    chmodSync(player, 0o755);
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("yeni cevap gelince eski ses iptal edilir; üst üste bindirme yok; 'Merhaba abi' tek cümle", async () => {
    const events: { ev: string; data: any }[] = [];
    const t = makeTts("0.5", (ev, data) => events.push({ ev, data }));
    const first = t.speak("Uzun cümle. İkinci cümle.");
    expect(first.ok).toBe(true);
    await waitFor(() => lines().some((l) => l.kind === "play" && l.text === "Uzun cümle."));
    const second = t.speak("Merhaba abi");
    expect(second.ok).toBe(true);
    if (second.ok) expect(second.sentences).toBe(1);
    await waitFor(() => events.some((e) => e.ev === "tts:done" && e.data?.id === (second as any).id));
    await sleep(600); // eski kuyruk devam etseydi burada ikinci cümle çıkardı
    const ls = lines();
    expect(ls.some((l) => l.text === "İkinci cümle.")).toBe(false);
    expect(ls.filter((l) => l.kind === "play" && l.text === "Merhaba abi").length).toBe(1);
    expect(ls.filter((l) => l.kind === "synth" && l.text === "Merhaba abi").length).toBe(1);
    expect(events.some((e) => e.ev === "tts:cancel")).toBe(true);
    expect(t.isSpeaking()).toBe(false);
  });

  test("sessiz ayarında hiç ses çıkmaz (eSpeak yedeği de yok)", async () => {
    const before = lines().length;
    const t = makeTts("0.02");
    t.setMuted(true);
    const r = t.speak("Merhaba abi");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.muted).toBe(true);
    await sleep(80);
    expect(lines().length).toBe(before);
  });

  test("daemon /tts/status ve /tts/say: model/komut yoksa açık hata, eSpeak yok", async () => {
    const port = 20000 + Math.floor(Math.random() * 8000);
    const d = await startDaemon({
      port,
      providerPorts: [1, 1, 1],
      env: {
        YAREN_PROVIDER_PORTS: "1,1,1",
        YAREN_SCHEDULER: "0",
        YAREN_VOICE_PREWARM: "0",
        YAREN_TTS: "0",
        YAREN_PIPER_BIN: "/yok/piper-tts",
        YAREN_PIPER_MODEL: "/yok/model.onnx",
      },
    });
    try {
      const st = await (await fetch(`${d.base}/tts/status`)).json();
      expect(st.engine).toBe("piper-tts");
      expect(st.ok).toBe(false);
      expect(String(st.error)).toContain("eSpeak'e düşülmez");
      const say = await fetch(`${d.base}/tts/say`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "Merhaba abi" }),
      });
      expect(say.status).toBe(503);
      const j = await say.json();
      expect(j.ok).toBe(false);
      expect(String(j.error)).toContain("eSpeak'e düşülmez");
      const empty = await fetch(`${d.base}/tts/say`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "   " }),
      });
      expect(empty.status).toBe(400);
    } finally {
      await d.stop();
    }
  }, 30_000);
});

describe("Piper TTS — bilingual yönlendirme (TR Piper / EN Chotu)", () => {
  let dir: string;
  let piper: string;
  let player: string;
  let log: string;
  let model: string;

  const makeTts = (opts: {
    model?: string;
    englishSynth?: (text: string) => Promise<Buffer>;
    emit?: (ev: string, d: unknown) => void;
  }) =>
    new PiperTts({
      model: opts.model ?? model,
      outFile: join(dir, "yaren.wav"),
      piperBin: piper,
      player,
      pauseMs: 10,
      emit: opts.emit ?? null,
      env: { ...process.env, FAKE_LOG: log, FAKE_PLAY_SLEEP: "0.02" },
      ...(opts.englishSynth ? { englishSynth: opts.englishSynth } : {}),
    });

  const readLines = (): Line[] =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => {
            const [kind, ts, ...rest] = l.split(":");
            return { kind, ts: Number(ts), text: rest.join(":") };
          })
      : [];

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "yaren-tts-bilingual-"));
    piper = join(dir, "fake-piper-tts");
    player = join(dir, "fake-player");
    log = join(dir, "calls.log");
    model = join(dir, "tr_TR-dfki-medium.onnx");
    writeFileSync(piper, FAKE_PIPER);
    writeFileSync(player, FAKE_PLAYER);
    writeFileSync(model, "dummy-model");
    chmodSync(piper, 0o755);
    chmodSync(player, 0o755);
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("İngilizce cümle Chotu yolunu seçer, piper çağrılmaz", async () => {
    writeFileSync(log, "");
    const synthCalls: string[] = [];
    const events: { ev: string; data: any }[] = [];
    const t = makeTts({
      englishSynth: async (text) => {
        synthCalls.push(text);
        return Buffer.from(`EN:${text}\n`);
      },
      emit: (ev, data) => events.push({ ev, data }),
    });
    const r = t.speak("Hello world");
    expect(r.ok).toBe(true);
    await waitFor(() => events.some((e) => e.ev === "tts:done"));
    expect(synthCalls).toEqual(["Hello world"]);
    const ls = readLines();
    expect(ls.some((l) => l.kind === "synth")).toBe(false);
    expect(ls.some((l) => l.kind === "play" && l.text === "EN:Hello world")).toBe(true);
  });

  test("Karışık metin her cümleyi doğru yola gönderir", async () => {
    writeFileSync(log, "");
    const synthCalls: string[] = [];
    const events: { ev: string; data: any }[] = [];
    const t = makeTts({
      englishSynth: async (text) => {
        synthCalls.push(text);
        return Buffer.from(`EN:${text}\n`);
      },
      emit: (ev, data) => events.push({ ev, data }),
    });
    const r = t.speak("Merhaba abi. Hello world.");
    expect(r.ok).toBe(true);
    await waitFor(() => events.some((e) => e.ev === "tts:done"));
    expect(synthCalls).toEqual(["Hello world."]);
    const ls = readLines();
    expect(ls.some((l) => l.kind === "synth" && l.text === "Merhaba abi.")).toBe(true);
    expect(ls.some((l) => l.kind === "synth" && l.text === "Hello world.")).toBe(false);
    expect(ls.some((l) => l.kind === "play" && l.text === "EN:Hello world.")).toBe(true);
    const trPlay = ls.findIndex((l) => l.kind === "play" && l.text === "Merhaba abi.");
    const enPlay = ls.findIndex((l) => l.kind === "play" && l.text === "EN:Hello world.");
    expect(trPlay).toBeGreaterThanOrEqual(0);
    expect(enPlay).toBeGreaterThan(trPlay);
  });

  test("Piper modeli yokken İngilizce metin yine okunur", async () => {
    writeFileSync(log, "");
    const synthCalls: string[] = [];
    const events: { ev: string; data: any }[] = [];
    const t = makeTts({
      model: join(dir, "yok.onnx"),
      englishSynth: async (text) => {
        synthCalls.push(text);
        return Buffer.from(`EN:${text}\n`);
      },
      emit: (ev, data) => events.push({ ev, data }),
    });
    const r = t.speak("Hello world");
    expect(r.ok).toBe(true);
    await waitFor(() => events.some((e) => e.ev === "tts:done"));
    expect(synthCalls).toEqual(["Hello world"]);
    expect(events.some((e) => e.ev === "tts:error")).toBe(false);
    const ls = readLines();
    expect(ls.some((l) => l.kind === "synth")).toBe(false);
    expect(ls.some((l) => l.kind === "play" && l.text === "EN:Hello world")).toBe(true);
  });
});
