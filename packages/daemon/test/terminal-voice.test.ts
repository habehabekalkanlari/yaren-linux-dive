import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripWakeWord } from "../src/voice";
import { fakeYdotool } from "./fake-ydotool";
import { post, startDaemon, type Daemon } from "./helpers";

const ydo = fakeYdotool();

/** WS terminale bağlan, çıktıyı biriktir. */
async function openTerm(base: string) {
  const { id } = await (await post(base, "/terminal/create", { cols: 80, rows: 24 })).json();
  const { ticket } = await (await post(base, "/events/ticket", {})).json();
  const ws = new WebSocket(`${base.replace("http", "ws")}/terminal/${id}?ticket=${encodeURIComponent(ticket)}`);
  ws.binaryType = "arraybuffer";
  let out = "";
  ws.onmessage = (e) => (out += typeof e.data === "string" ? e.data : new TextDecoder().decode(e.data));
  await new Promise((r) => (ws.onopen = r));
  const waitFor = async (s: string, ms = 8000) => {
    const t0 = Date.now();
    while (!out.includes(s)) {
      if (Date.now() - t0 > ms) throw new Error(`terminalde görünmedi: ${s}\n--- son çıktı ---\n${out.slice(-400)}`);
      await Bun.sleep(50);
    }
  };
  return { ws, id, waitFor, get out() { return out; } };
}

describe("Kabul: Zsh terminal — WebSocket + Ctrl+C", () => {
  let d: Daemon;
  beforeAll(async () => {
    // kullanıcının .zshrc'si yavaş olabilir; testte temiz zsh (-f) ve sabit istem
    d = await startDaemon({ port: 14251, providerPorts: [14258, 14259, 14260], env: { ...ydo.env, YAREN_SCHEDULER: "0", YAREN_SHELL_ARGS: "-f", PS1: "$ " } });
  });
  afterAll(() => d.stop());

  test("Ctrl+C (\\x03) çalışan komutu keser, kabuk yaşamaya devam eder", async () => {
    const t = await openTerm(d.base);
    t.ws.send("echo HAZIR_$((1+1))\r");
    await t.waitFor("HAZIR_2");
    t.ws.send("sleep 30; echo UYKU_BITTI_$((2+2))\r");
    await Bun.sleep(400);
    const t0 = Date.now();
    t.ws.send("\x03"); // Ctrl+C
    t.ws.send("echo SONRA_$((3+3))\r");
    await t.waitFor("SONRA_6", 12000);
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(t.out).not.toContain("UYKU_BITTI_4");
    t.ws.close();
  });

  test("Ctrl+L (\\x0c) kabuğa ulaşır (ekran temizleme dizisi döner)", async () => {
    const t = await openTerm(d.base);
    t.ws.send("echo X\r");
    await t.waitFor("X");
    const len = t.out.length;
    t.ws.send("\x0c");
    await Bun.sleep(400);
    expect(t.out.slice(len)).toMatch(/\x1b\[(H|2J|J)/);
    t.ws.close();
  });

  test("yabancı Origin'den WS bağlantısı reddedilir", async () => {
    const { id } = await (await post(d.base, "/terminal/create", {})).json();
    const r = await fetch(`${d.base}/terminal/${id}`, { headers: { upgrade: "websocket", origin: "https://evil.example", connection: "upgrade" } });
    expect(r.status).toBe(403);
  });
});

describe("Sesli komut — yerel, uydurma yok", () => {
  test("uyandırma kelimesi atılır", () => {
    expect(stripWakeWord("Yaren, Firefox'u aç")).toBe("Firefox'u aç");
    expect(stripWakeWord("hey yaren terminali aç")).toBe("terminali aç");
    expect(stripWakeWord("dosyayı kaydet")).toBe("dosyayı kaydet");
    expect(stripWakeWord("yaran terminali aç")).toBe("terminali aç");
    expect(stripWakeWord("merhaba yaran terminali aç")).toBe("merhaba yaran terminali aç");
  });

  test("whisper yoksa açıkça söyler, metin üretmez", async () => {
    const d = await startDaemon({ port: 14252, providerPorts: [14258, 14259, 14260], env: { ...ydo.env, YAREN_SCHEDULER: "0", YAREN_WHISPER_BIN: "/yok/whisper-cli" } });
    try {
      const st = await (await fetch(`${d.base}/voice/status`)).json();
      // YAREN_WHISPER_BIN verilmiş ama yok: findWhisper onu kullanır → çalışmaz; ok olabilir ama transcribe hata vermeli
      const r = await fetch(`${d.base}/voice/transcribe`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: new Uint8Array(4000) });
      const j = await r.json();
      expect(j.ok).toBe(false);
      expect(j.text).toBeUndefined();
      expect(typeof (st.ok ? j.error : st.reason)).toBe("string");
    } finally {
      await d.stop();
    }
  });

  test("sahte whisper ile: ses → metin, uyandırma kelimesi atılır", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-wh-"));
    const bin = join(dir, "whisper-cli");
    writeFileSync(bin, "#!/bin/sh\necho '[00:00:00.000 --> 00:00:02.000]  Yaren, terminali aç'\n", { mode: 0o755 });
    const model = join(dir, "ggml-base.bin");
    writeFileSync(model, "x");
    const d = await startDaemon({
      port: 14253,
      providerPorts: [14258, 14259, 14260],
      env: { ...ydo.env, YAREN_SCHEDULER: "0", YAREN_WHISPER_BIN: bin, YAREN_WHISPER_MODEL: model },
    });
    try {
      // 1 sn sessiz WAV (ffmpeg ile üret)
      const wav = join(dir, "s.wav");
      Bun.spawnSync(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono", "-t", "1", wav]);
      const audio = await Bun.file(wav).arrayBuffer();
      const r = await fetch(`${d.base}/voice/transcribe`, { method: "POST", headers: { "content-type": "application/octet-stream", "x-audio-type": "audio/wav" }, body: audio });
      const j = await r.json();
      expect(j.ok).toBe(true);
      expect(j.text).toBe("terminali aç");
    } finally {
      await d.stop();
    }
  });
});
