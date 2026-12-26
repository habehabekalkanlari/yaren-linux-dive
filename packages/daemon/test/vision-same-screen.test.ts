import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sameScreen } from "../src/desktop";

/**
 * `sameScreen` — onay beklerken ekranın değişip değişmediğini söyler (güvenli taraf: false → adım uygulanmaz).
 * Gerçek PNG üretmek için ffmpeg kullanılır; ffmpeg yoksa bu test atlanır (uydurma veri yok).
 */

const hasFfmpeg = Bun.spawnSync(["sh", "-c", "command -v ffmpeg"]).exitCode === 0;
const dir = mkdtempSync(join(tmpdir(), "yaren-same-"));

/** Katı renkli PNG üretir; base64 döner. */
function png(w: number, h: number, color: string): string {
  const out = join(dir, `${color}-${w}x${h}-${Math.random().toString(36).slice(2)}.png`);
  const r = Bun.spawnSync([
    "ffmpeg", "-v", "error", "-y",
    "-f", "lavfi", "-i", `color=c=${color}:s=${w}x${h}:d=1`,
    "-frames:v", "1", out,
  ]);
  if (r.exitCode !== 0) throw new Error(`ffmpeg PNG üretemedi: ${r.stderr.toString().slice(0, 200)}`);
  const b64 = readFileSync(out).toString("base64");
  try { unlinkSync(out); } catch { /* zaten silinmiş */ }
  return b64;
}

const frameOf = (base64: string, width = 64, height = 48) => ({ base64, mime: "image/png", width, height });

/* ------------------------------ PNG'ye tEXt chunk ekleme ------------------------------ */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * PNG'ye tEXt chunk'ı ekler: pikseller AYNI kalır, baytlar değişir.
 * Gerçek hayattaki "yeniden kodlanmış kare" durumunu taklit eder (hızlı yol devre dışı).
 */
function withTextChunk(pngB64: string, keyword: string, text: string): string {
  const buf = Buffer.from(pngB64, "base64");
  const data = Buffer.concat([Buffer.from(keyword, "latin1"), Buffer.from([0]), Buffer.from(text, "latin1")]);
  const type = Buffer.from("tEXt", "latin1");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([type, data])), 0);
  const chunk = Buffer.concat([len, type, data, crc]);
  // Rengi/çözünürlüğü belirleyen IHDR chunk'ından hemen sonra ekle (PNG şartnamesine uygun sıra).
  const ihdrLen = buf.readUInt32BE(8);
  const insertAt = 8 + 4 + 4 + ihdrLen + 4; // uzunluk + tip + veri + crc
  return Buffer.concat([buf.subarray(0, insertAt), chunk, buf.subarray(insertAt)]).toString("base64");
}

describe("sameScreen: onay sonrası kare karşılaştırması", () => {
  test.skipIf(!hasFfmpeg)("aynı kare → true (adım uygulanabilir)", async () => {
    const a = png(64, 48, "navy");
    expect(await sameScreen(frameOf(a), frameOf(a))).toBe(true);
  });

  test.skipIf(!hasFfmpeg)("baytları farklı ama görüntüsü aynı → yine true (piksel karşılaştırması)", async () => {
    const a = png(64, 48, "navy");
    // Görüntü pikselleri birebir aynı; yalnızca tEXt üstverisi farklı (yeniden kodlanmış kare gibi).
    const b = withTextChunk(a, "Comment", "yeniden kodlandi");
    expect(a === b).toBe(false); // hızlı yol devreye girmesin
    expect(await sameScreen(frameOf(a), frameOf(b))).toBe(true);
  });

  test.skipIf(!hasFfmpeg)("farklı kare → false (adım uygulanmaz)", async () => {
    const a = png(64, 48, "navy");
    const b = png(64, 48, "orange");
    expect(await sameScreen(frameOf(a), frameOf(b))).toBe(false);
  });

  test.skipIf(!hasFfmpeg)("bozuk base64 → false (güvenli taraf)", async () => {
    const a = png(64, 48, "navy");
    expect(await sameScreen(frameOf(a), frameOf("bu-gecerli-bir-png-degil"))).toBe(false);
    expect(await sameScreen(frameOf("###bozuk###"), frameOf(a))).toBe(false);
  });

  test("boş base64 → false (çağrı bile yapılmaz)", async () => {
    expect(await sameScreen(frameOf(""), frameOf("x"))).toBe(false);
    expect(await sameScreen(frameOf("x"), frameOf(""))).toBe(false);
  });

  test.skipIf(!hasFfmpeg)("tEXt eklenmiş kare de pikselleri aynıysa true (üstveri farkı ekran değişikliği değildir)", async () => {
    const a = png(64, 48, "navy");
    const b = withTextChunk(a, "Comment", "baska bir not");
    expect(await sameScreen(frameOf(b), frameOf(a))).toBe(true);
  });

  test("boyut uyuşmazsa → false (yanlış kare karşılaştırılmaz)", async () => {
    // Hızlı yol: base64 aynı olsa da boyutlar farklıysa eşit sayılmaz; çözme de başarısız olur.
    expect(await sameScreen(frameOf("AYNI", 64, 48), frameOf("AYNI", 128, 96))).toBe(false);
  });
});
