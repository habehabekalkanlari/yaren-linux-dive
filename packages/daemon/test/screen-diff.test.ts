import { describe, expect, test } from "bun:test";
import { BLOCK_SIZE, compareFrames, decideFrame, type RawFrame } from "../src/screen-diff";
import { mapToScreen } from "../src/agent";
import type { Capture } from "../src/desktop";
import { fakeOllama, post, readSse, startDaemon } from "./helpers";
import { fakeYdotool } from "./fake-ydotool";

function frame(w: number, h: number, fill = 0): RawFrame {
  return { width: w, height: h, channels: 3, data: new Uint8Array(w * h * 3).fill(fill) };
}

function setPixel(f: RawFrame, x: number, y: number, v: number) {
  const i = (y * f.width + x) * (f.channels ?? 3);
  f.data[i] = v;
  f.data[i + 1] = v;
  f.data[i + 2] = v;
}

/** Blok (col,row) içindeki ilk `pixels` pikseli verilen değere boyar (%2 kuralını aşmak için). */
function paintPixels(f: RawFrame, col: number, row: number, pixels: number, v = 255) {
  const w = Math.min(64, f.width - col * 64);
  for (let n = 0; n < pixels; n++) {
    const x = col * 64 + (n % w);
    const y = row * 64 + Math.floor(n / w);
    setPixel(f, x, y, v);
  }
}

/** Bloğun tamamını boyar. */
function fillBlock(f: RawFrame, col: number, row: number, v = 255) {
  paintPixels(f, col, row, 64 * 64, v);
}

describe("Sky Dive — değişen bölge tespiti (64x64 blok + bounding box)", () => {
  test("aynı kareler → değişim yok", () => {
    const a = frame(256, 192);
    const b = frame(256, 192);
    expect(compareFrames(a, b).changed).toBe(false);
  });

  test("tek blokta değişim → yalnız o bloğun bounding box'ı (blok hizalı)", () => {
    const a = frame(256, 192);
    const b = frame(256, 192);
    fillBlock(b, 1, 1); // blok (1,1) = 64..128
    expect(BLOCK_SIZE).toBe(64);
    const d = compareFrames(a, b);
    expect(d.changed).toBe(true);
    if (!d.changed) return;
    expect(d.bbox).toEqual({ x: 64, y: 64, w: 64, h: 64 });
    expect(d.totalBlocks).toBe(12); // 4x3
  });

  test("iki uzak blok → ikisini kapsayan bounding box", () => {
    const a = frame(320, 256); // 5x4 blok
    const b = frame(320, 256);
    fillBlock(b, 0, 0);
    fillBlock(b, 2, 1);
    const d = compareFrames(a, b);
    expect(d.changed).toBe(true);
    if (!d.changed) return;
    expect(d.bbox).toEqual({ x: 0, y: 0, w: 192, h: 128 });
  });

  test("kanal toleransı: her piksele +10 gürültü eklenmiş kare değişmemiş sayılır", () => {
    const a = frame(256, 192, 100);
    const b = frame(256, 192, 100);
    for (let i = 0; i < b.data.length; i++) b.data[i] = b.data[i]! + 10;
    expect(compareFrames(a, b).changed).toBe(false);
    expect(decideFrame(a, b)).toEqual({ kind: "none" });
  });

  test("yarısı siyaha dönmüş kare değişmiş sayılır", () => {
    const a = frame(256, 192, 100);
    const b = frame(256, 192, 100);
    const half = Math.floor(b.data.length / 2);
    b.data.fill(0, 0, half);
    const d = compareFrames(a, b);
    expect(d.changed).toBe(true);
    if (!d.changed) return;
    expect(d.bbox).toEqual({ x: 0, y: 0, w: 256, h: 128 }); // üst 2 blok satırı (64+64 px)
  });

  test("blok, piksellerinin %2'sinden fazlası toleransı aşarsa değişmiş sayılır", () => {
    // 64x64 blok = 4096 piksel; %2 = 81.92 → 81 piksel değişmez, 82 piksel değişir.
    const a = frame(256, 192, 100);
    const b81 = frame(256, 192, 100);
    paintPixels(b81, 0, 0, 81, 255);
    expect(compareFrames(a, b81).changed).toBe(false);
    const b82 = frame(256, 192, 100);
    paintPixels(b82, 0, 0, 82, 255);
    const d = compareFrames(a, b82);
    expect(d.changed).toBe(true);
    if (!d.changed) return;
    expect(d.bbox).toEqual({ x: 0, y: 0, w: 64, h: 64 });
  });

  test("tolerans ve blok oranı opts ile ayarlanabilir", () => {
    const a = frame(256, 192, 100);
    const noisy = frame(256, 192, 100);
    for (let i = 0; i < noisy.data.length; i++) noisy.data[i] = noisy.data[i]! + 10;
    // Tolerans 5'e düşürülünce +10 gürültü artık toleransı aşar.
    expect(compareFrames(a, noisy, { tolerance: 5 }).changed).toBe(true);
    // 100 piksel = bloğun %2.44'ü: varsayılan %2 ile değişir, oran %3'e çıkınca değişmez.
    const b = frame(256, 192, 100);
    paintPixels(b, 0, 0, 100, 255);
    expect(compareFrames(a, b).changed).toBe(true);
    expect(compareFrames(a, b, { blockChangedRatio: 0.03 }).changed).toBe(false);
  });

  test("boyut değişirse tam ekran değişim sayılır", () => {
    const d = compareFrames(frame(256, 192), frame(320, 256));
    expect(d.changed).toBe(true);
    if (!d.changed) return;
    expect(d.bbox).toEqual({ x: 0, y: 0, w: 320, h: 256 });
  });

  test("ilk kare her zaman tam ekran", () => {
    const f = frame(320, 256);
    expect(decideFrame(null, f)).toEqual({ kind: "full", reason: "first", rect: { x: 0, y: 0, w: 320, h: 256 } });
  });

  test("değişim yok → none (modele görüntü gönderilmez)", () => {
    const a = frame(320, 256);
    expect(decideFrame(a, frame(320, 256))).toEqual({ kind: "none" });
  });

  test("küçük değişim → sadece değişen bölge (crop)", () => {
    const a = frame(320, 256);
    const b = frame(320, 256);
    fillBlock(b, 1, 1);
    const d = decideFrame(a, b);
    expect(d.kind).toBe("region");
    if (d.kind !== "region") return;
    expect(d.rect).toEqual({ x: 64, y: 64, w: 64, h: 64 });
  });

  test("değişim ekranın %60'ını geçerse tam ekran; tam %60 kalırsa bölge", () => {
    const a = frame(320, 256); // 5x4 blok
    // sol 3 blok kolonu (192x256 = %60) → sınır: hâlâ bölge
    const b60 = frame(320, 256);
    for (let row = 0; row < 4; row++) for (let col = 0; col < 3; col++) fillBlock(b60, col, row, 200);
    const d60 = decideFrame(a, b60);
    expect(d60.kind).toBe("region");
    if (d60.kind === "region") expect(d60.ratio).toBeCloseTo(0.6, 5);

    // bir blok daha (%80) → tam ekran
    const b80 = frame(320, 256);
    b80.data.set(b60.data);
    fillBlock(b80, 3, 0, 200);
    const d80 = decideFrame(a, b80);
    expect(d80).toEqual({ kind: "full", reason: "large", rect: { x: 0, y: 0, w: 320, h: 256 } });
  });
});

describe("Sky Dive — kırpılmış görüntüde koordinat dönüşümü", () => {
  const baseCap: Capture = {
    ok: true,
    backend: "portal",
    mime: "image/jpeg",
    base64: "",
    width: 2880,
    height: 1620,
    out_width: 1280,
    out_height: 720,
    scale: 1.25,
    tried: [],
  };

  test('kırpık bölgede coord:"image" tıklama → tam ekran koordinatı (ofset eklenir, tek ölçek)', () => {
    const cap: Capture = { ...baseCap, region: { x: 640, y: 320, w: 256, h: 128 }, image_width: 256, image_height: 128, change: "small" };
    const a = mapToScreen({ action: "click", x: 64, y: 32, coord: "image", target: "Kapat" }, cap);
    // (640+64)*1.8=1267.2→1267, (320+32)*1.8=633.6→634 (mantıksal ekran px)
    expect(a).toEqual({ action: "click", x: 1267, y: 634, target: "Kapat" });
    expect("coord" in a).toBe(false);
  });

  test("tam ekran görüntüde mevcut davranış aynı: 640,360 → 1152,648", () => {
    const cap: Capture = { ...baseCap, region: { x: 0, y: 0, w: 1280, h: 720 }, image_width: 1280, image_height: 720, change: "first" };
    expect(mapToScreen({ action: "click", x: 640, y: 360, coord: "image", target: "Kapat" }, cap)).toEqual({
      action: "click",
      x: 1152,
      y: 648,
      target: "Kapat",
    });
  });
});

describe("Sky Dive — resetScreenDelta (önceki kare geçmişini temizle)", () => {
  test("fake modda: ilk kare first, ikinci kare unchanged, reset sonrası yine first", async () => {
    const os = await import("node:os");
    const fs = await import("node:fs");
    const path = await import("node:path");
    // config.ts import anında DATA_DIR oluşturur: gerçek veri dizinine dokunmamak için geçici dizin ver.
    const data = fs.mkdtempSync(path.join(os.tmpdir(), "yaren-delta-"));
    process.env.YAREN_DATA_DIR = data;
    process.env.YAREN_CAPTURE_MODE = "fake";
    const { captureScreenForModel, resetScreenDelta } = await import("../src/desktop");

    resetScreenDelta();
    const first = await captureScreenForModel();
    expect(first.ok).toBe(true);
    if (!first.ok || "unchanged" in first) throw new Error("ilk kare tam ekran olmalıydı");
    expect(first.change).toBe("first");

    const second = await captureScreenForModel();
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect("unchanged" in second && second.unchanged).toBe(true);

    // Sıfırlama olmadan "değişim yok" durumu takılı kalırdı: yeni oturum ilk kareyi tam ekran görmeli.
    resetScreenDelta();
    const third = await captureScreenForModel();
    expect(third.ok).toBe(true);
    if (!third.ok || "unchanged" in third) throw new Error("reset sonrası tam ekran beklenirdi");
    expect(third.change).toBe("first");
  });
});

describe("Sky Dive — daemon akışı: değişim yoksa görüntü gönderilmez", () => {
  const ydo = fakeYdotool();
  const OFF = { ...ydo.env, YAREN_SCHEDULER: "0" };

  test("aynı kare ikinci kez alınınca modele image gitmez, adımda 'Değişim yok' döner", async () => {
    const fake = fakeOllama(14331, { reply: "Tamam." });
    const d = await startDaemon({ port: 14330, providerPorts: [14331, 14332, 14333], env: OFF });
    try {
      const { session } = await (await post(d.base, "/sessions", { title: "delta" })).json();
      const ev1 = await readSse(await post(d.base, "/chat/stream", { session: session.id, text: "/ekran" }));
      expect(ev1.filter((e) => e.ev === "step").some((e) => e.data.text.includes("Ekran görüldü"))).toBe(true);
      expect(fake.bodies[0].messages.at(-1).images?.length).toBe(1); // ilk kare tam ekran

      const ev2 = await readSse(await post(d.base, "/chat/stream", { session: session.id, text: "/ekran" }));
      expect(fake.bodies[1].messages.at(-1).images).toBeUndefined(); // değişim yok → görüntü yok
      expect(ev2.filter((e) => e.ev === "step").some((e) => e.data.text.includes("Değişim yok"))).toBe(true);
      const sys = fake.bodies[1].messages[0].content as string;
      expect(sys).toContain("değişim yok");
    } finally {
      await d.stop();
      fake.stop();
    }
  });
});
