import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SAME_SCREEN_MAX_CHANGED_RATIO,
  SAME_SCREEN_REGION_MAX_CHANGED_RATIO,
  SAME_SCREEN_REGION_SIZE,
  cropRawRegion,
  sameScreen,
  sameScreenRegion,
} from "../src/desktop";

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

/** Zemin rengi + verilen dikdörtgen kutular ("bölgesel değişim" taklidi). */
function pngBoxes(
  w: number,
  h: number,
  bg: string,
  boxes: { x: number; y: number; w: number; h: number; color: string }[],
): string {
  const out = join(dir, `box-${w}x${h}-${Math.random().toString(36).slice(2)}.png`);
  const filter = boxes
    .map((b) => `drawbox=x=${b.x}:y=${b.y}:w=${b.w}:h=${b.h}:color=${b.color}:t=fill`)
    .join(",");
  const r = Bun.spawnSync([
    "ffmpeg", "-v", "error", "-y",
    "-f", "lavfi", "-i", `color=c=${bg}:s=${w}x${h}:d=1`,
    "-vf", filter,
    "-frames:v", "1", out,
  ]);
  if (r.exitCode !== 0) throw new Error(`ffmpeg PNG üretemedi: ${r.stderr.toString().slice(0, 200)}`);
  const b64 = readFileSync(out).toString("base64");
  try { unlinkSync(out); } catch { /* zaten silinmiş */ }
  return b64;
}

/** Zemin rengi + tek kutu (kısayol). */
function pngBox(w: number, h: number, bg: string, box: { x: number; y: number; w: number; h: number; color: string }): string {
  return pngBoxes(w, h, bg, [box]);
}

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

  test.skipIf(!hasFfmpeg)("tam renk değişimi → false (adım uygulanmaz)", async () => {
    const a = png(64, 48, "navy");
    const b = png(64, 48, "orange");
    expect(await sameScreen(frameOf(a), frameOf(b))).toBe(false);
  });

  test("eşik %5 (SAME_SCREEN_MAX_CHANGED_RATIO)", () => {
    expect(SAME_SCREEN_MAX_CHANGED_RATIO).toBe(0.05);
  });

  test.skipIf(!hasFfmpeg)("küçük bölgesel değişim (birkaç blok) → true (imleç/ipucu gibi)", async () => {
    // 640x480, 64px blok → 10x8 = 80 blok. Tek 64x64 kutu = 1 blok (%1.25 ≤ %5).
    const a = png(640, 480, "navy");
    const b = pngBox(640, 480, "navy", { x: 0, y: 0, w: 64, h: 64, color: "orange" });
    expect(await sameScreen(frameOf(a, 640, 480), frameOf(b, 640, 480))).toBe(true);
  });

  test.skipIf(!hasFfmpeg)("eşiğin hemen altındaki bölgesel değişim → true", async () => {
    // 3 blok değişir: 3/80 = %3.75 ≤ %5.
    const a = png(640, 480, "navy");
    const b = pngBox(640, 480, "navy", { x: 0, y: 0, w: 192, h: 64, color: "orange" });
    expect(await sameScreen(frameOf(a, 640, 480), frameOf(b, 640, 480))).toBe(true);
  });

  test.skipIf(!hasFfmpeg)("geniş değişim → false (eşiği aşar)", async () => {
    // 320x240 = 5x4 = 20 blok: 20/80 = %25 > %5.
    const a = png(640, 480, "navy");
    const b = pngBox(640, 480, "navy", { x: 0, y: 0, w: 320, h: 240, color: "orange" });
    expect(await sameScreen(frameOf(a, 640, 480), frameOf(b, 640, 480))).toBe(false);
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

/* ------------------------------ hedef bölge koruması ------------------------------ */

describe("sameScreenRegion: yalnız hedef bölge karşılaştırılır", () => {
  const W = 640, H = 480;
  const region = { x: 0, y: 0, w: SAME_SCREEN_REGION_SIZE, h: SAME_SCREEN_REGION_SIZE };

  test("bölge boyutu 320 fiziksel piksel", () => {
    expect(SAME_SCREEN_REGION_SIZE).toBe(320);
  });

  test("bölge eşiği bütün ekrandan AYRI ve %30", () => {
    expect(SAME_SCREEN_REGION_MAX_CHANGED_RATIO).toBe(0.3);
    // Bütün ekran eşiği %5 olarak kalmalı: iki eşik ayrı kararlar.
    expect(SAME_SCREEN_MAX_CHANGED_RATIO).toBe(0.05);
  });

  test.skipIf(!hasFfmpeg)("hedef bölge DIŞINDAKİ büyük değişim aynı sayılır (adım bloklanmaz)", async () => {
    const a = png(W, H, "navy");
    // Bölge (0,0)-(320,320); değişim (400,340) civarında, tamamen dışında.
    const b = pngBox(W, H, "navy", { x: 400, y: 340, w: 200, h: 120, color: "orange" });
    expect(await sameScreenRegion(frameOf(a, W, H), frameOf(b, W, H), region)).toBe(true);
  });

  test.skipIf(!hasFfmpeg)("hedef bölge İÇİNDEKİ büyük değişim değişmiş sayılır (adım bloklanır)", async () => {
    const a = png(W, H, "navy");
    // 256x256 kutu bölgenin neredeyse tamamı: 16/25 blok = %64 > %30.
    const b = pngBox(W, H, "navy", { x: 0, y: 0, w: 256, h: 256, color: "orange" });
    expect(await sameScreenRegion(frameOf(a, W, H), frameOf(b, W, H), region)).toBe(false);
  });

  test.skipIf(!hasFfmpeg)("bölge içindeki küçük değişim aynı sayılır", async () => {
    const a = png(W, H, "navy");
    const b = pngBox(W, H, "navy", { x: 0, y: 0, w: 64, h: 64, color: "orange" });
    expect(await sameScreenRegion(frameOf(a, W, H), frameOf(b, W, H), region)).toBe(true);
  });

  test.skipIf(!hasFfmpeg)("bölge içinde tek satır metin değişimi → true (ince taneli blok)", async () => {
    const a = png(W, H, "navy");
    // Tek satır metin: 16 px yüksekliğinde, bölge içinde yatay bir şerit (x 40..280, y 100..116).
    const b = pngBox(W, H, "navy", { x: 40, y: 100, w: 240, h: 16, color: "orange" });
    expect(await sameScreenRegion(frameOf(a, W, H), frameOf(b, W, H), region)).toBe(true);
  });

  test.skipIf(!hasFfmpeg)("blockSize 16: iki ince satır (16px) bölgeyi bloklamaz", async () => {
    const a = png(W, H, "navy");
    // 64px blokta iki ayrı blok satırı (%40) eşiği aşardı; 16px blokta 2×20 = 40/400 = %10 ≤ %30.
    const b = pngBoxes(W, H, "navy", [
      { x: 0, y: 0, w: 320, h: 16, color: "orange" },
      { x: 0, y: 64, w: 320, h: 16, color: "orange" },
    ]);
    expect(await sameScreenRegion(frameOf(a, W, H), frameOf(b, W, H), region)).toBe(true);
  });

  test.skipIf(!hasFfmpeg)("bölgenin yarısı değişince → false (eşiği aşar)", async () => {
    const a = png(W, H, "navy");
    // 320x160 = bölgenin tam yarısı: 200/400 blok = %50 > %30.
    const b = pngBox(W, H, "navy", { x: 0, y: 0, w: 320, h: 160, color: "orange" });
    expect(await sameScreenRegion(frameOf(a, W, H), frameOf(b, W, H), region)).toBe(false);
  });

  // 320x320 bölge, 64px blok → 5x5 = 25 blok. Bir blok = %4.
  test.skipIf(!hasFfmpeg)("bölge içinde %20 değişim → aynı (eşik %30)", async () => {
    const a = png(W, H, "navy");
    // Tek blok satırı: 5 blok / 25 = %20.
    const b = pngBox(W, H, "navy", { x: 0, y: 0, w: 320, h: 64, color: "orange" });
    expect(await sameScreenRegion(frameOf(a, W, H), frameOf(b, W, H), region)).toBe(true);
  });

  test.skipIf(!hasFfmpeg)("bölge içinde %52 değişim → değişmiş (eşiği aşar)", async () => {
    const a = png(W, H, "navy");
    // İki tam satır (10 blok) + üçüncü satırda 3 blok = 13 blok / 25 = %52.
    const b = pngBoxes(W, H, "navy", [
      { x: 0, y: 0, w: 320, h: 128, color: "orange" },
      { x: 0, y: 128, w: 192, h: 64, color: "orange" },
    ]);
    expect(await sameScreenRegion(frameOf(a, W, H), frameOf(b, W, H), region)).toBe(false);
  });

  test.skipIf(!hasFfmpeg)("ekran kenarındaki hedef noktası patlamaz (bölge kırpılır)", async () => {
    const a = png(W, H, "navy");
    const b = png(W, H, "navy");
    // Merkez ekranın sağ-alt köşesinde: bölgenin yarısı ekran dışında.
    const edge = { x: W - 40, y: H - 40, w: SAME_SCREEN_REGION_SIZE, h: SAME_SCREEN_REGION_SIZE };
    expect(await sameScreenRegion(frameOf(a, W, H), frameOf(b, W, H), edge)).toBe(true);
  });

  test.skipIf(!hasFfmpeg)("tamamen ekran dışındaki bölge → false (güvenli taraf)", async () => {
    const a = png(W, H, "navy");
    const off = { x: W + 100, y: H + 100, w: 320, h: 320 };
    expect(await sameScreenRegion(frameOf(a, W, H), frameOf(a, W, H), off)).toBe(false);
  });

  test("çözülemeyen kare → false (bölge ayrıştırması bile denenmez)", async () => {
    expect(await sameScreenRegion(frameOf("bozuk"), frameOf("bozuk"), region)).toBe(false);
  });

  test("cropRawRegion: bölge ekran sınırlarına kırpılır ve satırlar doğru kopyalanır", () => {
    // 3x2 kare, 1 kanal: değerler satır satır 0..5.
    const raw = { width: 3, height: 2, channels: 1 as const, data: new Uint8Array([0, 1, 2, 3, 4, 5]) };
    const r = cropRawRegion(raw, { x: 1, y: 0, w: 99, h: 99 });
    expect(r).not.toBeNull();
    expect(r!.width).toBe(2);
    expect(r!.height).toBe(2);
    expect(Array.from(r!.data)).toEqual([1, 2, 4, 5]);
  });

  /* ------------------------------ decodeFrameToRaw: gerçek boyut ≠ bildirilen boyut ------------------------------ */

  test.skipIf(!hasFfmpeg)("gerçek boyutu 640x360 olan JPEG, frame alanı 1920x1080 iken sameScreen aynı karede true döner", async () => {
    // 640x360 görüntü (ffmpeg decode eder), ama frame.width/height = 1920x1080 bildirilir.
    // İki farklı base64 (yeniden kodlama simülasyonu) ama aynı piksel içeriği,
    // böylece hızlı yol devre dışı kalır ve decodeFrameToRaw → compareFrames gerçekten çalışır.
    const base640x360 = png(640, 360, "navy");
    const yenidenKodlanmis = withTextChunk(base640x360, "Comment", "yeniden kodlandi");

    expect(await sameScreen(frameOf(base640x360, 1920, 1080), frameOf(yenidenKodlanmis, 1920, 1080))).toBe(true);
  });
});
