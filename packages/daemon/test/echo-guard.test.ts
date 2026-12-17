import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shouldDropTranscript, type EchoGuardInput } from "../src/echo-guard";
import { PiperTts } from "../src/tts";

const NOW = 1_000_000;

function input(overrides: Partial<EchoGuardInput> = {}): EchoGuardInput {
  return {
    now: NOW,
    transcript: "bugün hava nasıl",
    ttsSpeaking: false,
    ttsStartedAt: null,
    ttsEndedAt: null,
    bargeAt: null,
    lastTtsText: "Yarın toplantı var",
    ...overrides,
  };
}

describe("echo-guard — shouldDropTranscript", () => {
  test("TTS konuşurken gelen transcript düşer", () => {
    const r = shouldDropTranscript(
      input({
        ttsSpeaking: true,
        ttsStartedAt: NOW - 1000,
        lastTtsText: "Tamam, hemen bakıyorum",
      }),
    );
    expect(r).toEqual({ drop: true, reason: "tts-speaking" });
  });

  test("TTS konuşurken barge-in sonrası gelen transcript geçer", () => {
    const r = shouldDropTranscript(
      input({
        transcript: "bunu durdur",
        ttsSpeaking: true,
        ttsStartedAt: NOW - 2000,
        bargeAt: NOW - 500,
        lastTtsText: "Uzun bir açıklama yapıyorum",
      }),
    );
    expect(r.drop).toBe(false);
  });

  test("grace içinde gelen düşer, grace sonrası geçer", () => {
    const inGrace = shouldDropTranscript(
      input({
        ttsSpeaking: false,
        ttsStartedAt: NOW - 5000,
        ttsEndedAt: NOW - 400,
      }),
    );
    expect(inGrace).toEqual({ drop: true, reason: "grace" });

    const afterGrace = shouldDropTranscript(
      input({
        ttsSpeaking: false,
        ttsStartedAt: NOW - 5000,
        ttsEndedAt: NOW - 900,
      }),
    );
    expect(afterGrace.drop).toBe(false);
  });

  test("barge-in sonrası grace içinde gelen geçer (kullanıcı söz kesti, konuşuyor)", () => {
    const r = shouldDropTranscript(
      input({
        transcript: "hayır onu değil",
        ttsSpeaking: false,
        ttsStartedAt: NOW - 5000,
        ttsEndedAt: NOW - 200,
        bargeAt: NOW - 500,
      }),
    );
    expect(r.drop).toBe(false);
  });

  test("TTS metnine benzeyen transcript 3sn içinde düşer, barge olsa bile", () => {
    const r = shouldDropTranscript(
      input({
        transcript: "merhaba abi nasılsın",
        ttsSpeaking: false,
        ttsStartedAt: NOW - 5000,
        ttsEndedAt: NOW - 1000,
        bargeAt: NOW - 500,
        lastTtsText: "Merhaba abi, nasılsın?",
      }),
    );
    expect(r).toEqual({ drop: true, reason: "similar" });
  });

  test("alakasız transcript her durumda geçer", () => {
    const r = shouldDropTranscript(
      input({
        transcript: "bugün hava çok güzel",
        ttsSpeaking: false,
        ttsStartedAt: NOW - 10000,
        ttsEndedAt: NOW - 10000,
        bargeAt: null,
        lastTtsText: "Merhaba abi nasılsın",
      }),
    );
    expect(r.drop).toBe(false);
  });

  test("uzun TTS metninin 3 kelimelik parçası transcript olarak gelirse düşer", () => {
    const r = shouldDropTranscript(
      input({
        transcript: "onsekiz ondokuz yirmi",
        ttsSpeaking: false,
        ttsStartedAt: NOW - 5000,
        ttsEndedAt: NOW - 1000,
        bargeAt: null,
        lastTtsText:
          "bir iki üç dört beş altı yedi sekiz dokuz on onbir oniki onüç ondört onbeş onaltı onyedi onsekiz ondokuz yirmi",
      }),
    );
    expect(r).toEqual({ drop: true, reason: "similar" });
  });

  test("tek kelimelik transcript, TTS metninde geçse bile benzerlikten düşmez", () => {
    const r = shouldDropTranscript(
      input({
        transcript: "tamam",
        ttsSpeaking: false,
        ttsStartedAt: NOW - 5000,
        ttsEndedAt: NOW - 1000,
        bargeAt: null,
        lastTtsText: "Tamam, anladım",
      }),
    );
    expect(r.drop).toBe(false);
  });

  test("Türkçe metinle benzerlik testi", () => {
    const r = shouldDropTranscript(
      input({
        transcript: "merhaba abi nasılsın",
        ttsSpeaking: false,
        ttsStartedAt: NOW - 5000,
        ttsEndedAt: NOW - 1000,
        bargeAt: null,
        lastTtsText: "Merhaba abi, nasılsın?",
      }),
    );
    expect(r).toEqual({ drop: true, reason: "similar" });
  });
});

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
{ printf '%s\\n' "$line"; head -c 200 /dev/zero | tr '\\0' 'x'; } > "$OUT"
`;

const FAKE_PLAYER = `#!/bin/sh
sleep "\${FAKE_PLAY_SLEEP:-0.02}"
`;

describe("echo-guard — TTS echo state", () => {
  let dir: string;
  let piper: string;
  let player: string;
  let model: string;

  const makeTts = () =>
    new PiperTts({
      model,
      outFile: join(dir, "yaren.wav"),
      piperBin: piper,
      player,
      pauseMs: 10,
      env: { ...process.env, FAKE_PLAY_SLEEP: "0.02" },
    });

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "yaren-echo-guard-"));
    piper = join(dir, "fake-piper");
    player = join(dir, "fake-player");
    model = join(dir, "model.onnx");
    writeFileSync(piper, FAKE_PIPER);
    writeFileSync(player, FAKE_PLAYER);
    writeFileSync(model, "dummy");
    chmodSync(piper, 0o755);
    chmodSync(player, 0o755);
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("speak başlangıcında lastText/startedAt, bitişte endedAt güncellenir", async () => {
    const t = makeTts();
    expect(t.getEchoState()).toEqual({ speaking: false, startedAt: null, endedAt: null, lastText: null });
    const before = Date.now();
    const r = t.speak("Merhaba abi");
    expect(r.ok).toBe(true);
    const speaking = t.getEchoState();
    expect(speaking.speaking).toBe(true);
    expect(speaking.lastText).toBe("Merhaba abi");
    expect(speaking.startedAt).toBeGreaterThanOrEqual(before);
    expect(speaking.endedAt).toBeNull();
    const end = Date.now() + 4000;
    while (Date.now() < end && t.isSpeaking()) await Bun.sleep(15);
    expect(t.isSpeaking()).toBe(false);
    const done = t.getEchoState();
    expect(done.speaking).toBe(false);
    expect(done.endedAt).not.toBeNull();
    expect(done.lastText).toBe("Merhaba abi");
  });

  test("cancel endedAt'i günceller", async () => {
    const t = makeTts();
    t.speak("Uzun cümle");
    await Bun.sleep(5);
    t.cancel("test");
    const st = t.getEchoState();
    expect(st.speaking).toBe(false);
    expect(st.endedAt).not.toBeNull();
  });
});
