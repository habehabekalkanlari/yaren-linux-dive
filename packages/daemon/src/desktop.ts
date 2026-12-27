import { accessSync, constants, existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HELPERS_DIR, YDOTOOL_BIN } from "./config";
import { BLOCK_SIZE, compareFrames, decideFrame, type FrameDecision, type RawFrame, type Rect } from "./screen-diff";

/** Wayland gerçeği: X11 API yok. Ekran = portal → spectacle → grim. Girdi = ydotool. Pencere = KWin betiği. */

export async function run(cmd: string[], opts: { timeoutMs?: number; stdin?: string; env?: Record<string, string> } = {}) {
  const proc = Bun.spawn(cmd, {
    stdout: "pipe",
    stderr: "pipe",
    stdin: opts.stdin !== undefined ? new Blob([opts.stdin]) : "ignore",
    env: { ...process.env, ...(opts.env ?? {}) },
  });
  const timer = setTimeout(() => proc.kill(), opts.timeoutMs ?? 10_000);
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  clearTimeout(timer);
  return { code, stdout, stderr };
}

/**
 * PATH'te çalıştırılabilir ikili var mı? Bun.which sonucu süreç başına önbelleğe alır; testler PATH'i
 * değiştirdiğinde eski sonuç dönerdi (sahte grim yerine gerçek grim çağrılabiliyordu). Bu yüzden PATH
 * her sorguda yeniden taranır. Yol içeren adlar doğrudan kontrol edilir.
 */
export const which = (bin: string): boolean => {
  if (!bin) return false;
  if (bin.includes("/")) {
    try {
      accessSync(bin, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }
  for (const dir of (process.env.PATH || "").split(":")) {
    if (!dir) continue;
    try {
      accessSync(join(dir, bin), constants.X_OK);
      return true;
    } catch { /* bu dizinde yok: sonraki */ }
  }
  return false;
};

/* ------------------------------ Hyprland ---
 * Hyprland'de KDE araçları (kscreen-doctor, KWin betiği) yoktur: geometri ve ölçek `hyprctl -j monitors`,
 * yakalama `grim` ile stdout'tan alınır. Hiçbir yerde "Hyprland olabilir" diye tahmin yürütülmez;
 * yol yalnızca HYPRLAND_INSTANCE_SIGNATURE varken açılır, KDE/Wayland varsayılanı aynen kalır.
 */

/** Oturum Hyprland mi? (HYPRLAND_INSTANCE_SIGNATURE doluysa evet) */
export function isHyprlandSession(env: Record<string, string | undefined> = process.env): boolean {
  return (env.HYPRLAND_INSTANCE_SIGNATURE ?? "").trim() !== "";
}

/** Hyprland'de tek backend grim'dir; diğerlerinde eski sıra (portal → spectacle → grim). */
export function defaultCaptureOrder(env: Record<string, string | undefined> = process.env): string[] {
  return isHyprlandSession(env) ? ["grim"] : ["portal", "spectacle", "grim"];
}

export type HyprlandMonitor = { name: string; x: number; y: number; width: number; height: number; scale: number; focused: boolean };

/** `hyprctl -j monitors` çıktısını ayrıştırır; kapalı/geçersiz monitörleri atar. Okunamazsa null. */
export function parseHyprlandMonitors(stdout: string): HyprlandMonitor[] | null {
  let arr: unknown;
  try {
    arr = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(arr)) return null;
  const mons: HyprlandMonitor[] = [];
  for (const raw of arr as Record<string, unknown>[]) {
    if (!raw || typeof raw !== "object") continue;
    if (raw.disabled === true) continue;
    const width = Number(raw.width);
    const height = Number(raw.height);
    if (!(width > 0 && height > 0)) continue;
    const scale = Number(raw.scale);
    mons.push({
      name: String(raw.name ?? ""),
      x: Number(raw.x) || 0,
      y: Number(raw.y) || 0,
      width,
      height,
      scale: scale > 0 ? scale : 1,
      focused: raw.focused === true,
    });
  }
  return mons.length > 0 ? mons : null;
}

/** (0,0) monitörü (birincil) → odaklanmış → ilk. ydotool mutlak uzayı için 0,0 tercih edilir. */
export function pickHyprlandMonitor(mons: HyprlandMonitor[] | null): HyprlandMonitor | null {
  if (!mons || mons.length === 0) return null;
  return mons.find((m) => m.x === 0 && m.y === 0) ?? mons.find((m) => m.focused) ?? mons[0];
}

/** Hyprland monitör listesi → seçilmiş monitör. hyprctl yoksa/başarısızsa null (uydurma yok). */
async function hyprlandMonitor(): Promise<HyprlandMonitor | null> {
  if (!isHyprlandSession()) return null;
  try {
    const r = await run(["hyprctl", "-j", "monitors"], { timeoutMs: 3000 });
    if (r.code !== 0) return null;
    return pickHyprlandMonitor(parseHyprlandMonitors(r.stdout));
  } catch {
    return null;
  }
}

/* ------------------------------ Ekran geometrisi (otomatik okuma) ------------------------------ */

/**
 * Her fare hareketinden önce `kscreen-doctor -o` çalıştırılır ve `Geometry: 0,0 WxH` satırı okunur.
 * Okunamazsa 2304x1296 / merkez (1152, 648) kullanılır. 1920x1080 VARSAYILMAZ.
 * Test/override için: YAREN_SCREEN_GEOMETRY="2304x1296" (okunmuş gibi) ya da "off" (okunamaz → fallback).
 */
export const FALLBACK_SCREEN = { width: 2304, height: 1296, centerX: 1152, centerY: 648 } as const;

export type ScreenGeometry = {
  ok: boolean;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
  source: "kscreen-doctor" | "hyprctl" | "fallback";
};

function geoOf(width: number, height: number, ok: boolean, source: ScreenGeometry["source"]): ScreenGeometry {
  return { ok, width, height, centerX: Math.floor(width / 2), centerY: Math.floor(height / 2), source };
}

/**
 * Mantıksal ekran px → fiziksel ekran px (ydotool mutlak koordinat uzayı).
 * Her zaman KDE ekran ölçeğiyle çarpılır (bu makinede 1.25): 1152×1.25=1440, 648×1.25=810.
 * Görüntü küçültme ölçeği (ör. 1280x720) bu çeviriye KARIŞTIRILMAZ.
 */
export function logicalToPhysical(x: number, y: number, scale: number): { x: number; y: number } {
  const s = scale > 0 ? scale : 1;
  return { x: Math.round(x * s), y: Math.round(y * s) };
}

/** kscreen-doctor -o çıktısından geometriyi ayıkla. ANSI renk kodları temizlenir; 0,0 olan tercih edilir. */
export function parseKscreenGeometry(stdout: string): { x: number; y: number; width: number; height: number } | null {
  const clean = stdout.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
  const all = [...clean.matchAll(/Geometry:\s*(-?\d+),(-?\d+)\s+(\d+)x(\d+)/g)].map((m) => ({
    x: Number(m[1]),
    y: Number(m[2]),
    width: Number(m[3]),
    height: Number(m[4]),
  }));
  const g = all.find((x) => x.x === 0 && x.y === 0) ?? all[0];
  if (!g || !(g.width > 0 && g.height > 0)) return null;
  return g;
}

/** Ekran geometrisini oku (kscreen-doctor -o → fallback). Önbellek yok: her çağrıda yeniden okur. */
export async function readScreenGeometry(): Promise<ScreenGeometry> {
  const override = process.env.YAREN_SCREEN_GEOMETRY;
  if (override !== undefined && override.trim() !== "") {
    const m = /^(\d+)x(\d+)$/i.exec(override.trim());
    if (m && Number(m[1]) > 0 && Number(m[2]) > 0) return geoOf(Number(m[1]), Number(m[2]), true, "kscreen-doctor");
    return geoOf(FALLBACK_SCREEN.width, FALLBACK_SCREEN.height, false, "fallback");
  }
  if (isHyprlandSession()) {
    // Hyprland'de kscreen-doctor yok; monitör geometrisi hyprctl'ten okunur. Okunamazsa fallback.
    const m = await hyprlandMonitor();
    if (m) return geoOf(m.width, m.height, true, "hyprctl");
    return geoOf(FALLBACK_SCREEN.width, FALLBACK_SCREEN.height, false, "fallback");
  }
  if (which("kscreen-doctor")) {
    try {
      // Sistem yükü altında kscreen-doctor 2.5 sn'yi aşabiliyor (ölçüm: 1.5 sn boşta, >6 sn yükte) → fallback'e düşmesin
      const r = await run(["kscreen-doctor", "-o"], { timeoutMs: 8000 });
      if (r.code === 0) {
        const g = parseKscreenGeometry(r.stdout);
        if (g) return geoOf(g.width, g.height, true, "kscreen-doctor");
      }
    } catch { /* kscreen-doctor yoksa/başarısızsa fallback geometri kullanılır */ }
  }
  return geoOf(FALLBACK_SCREEN.width, FALLBACK_SCREEN.height, false, "fallback");
}

/* ------------------------------ Ekran görüntüsü ------------------------------ */

export type Capture = {
  ok: true;
  backend: "portal" | "spectacle" | "grim";
  mime: "image/jpeg" | "image/png";
  base64: string;
  width: number; // fiziksel piksel (tam ekran)
  height: number;
  out_width: number; // tam ekran gösterim boyutu (küçültülmüş)
  out_height: number;
  scale: number; // ekran ölçeği (KDE 1.25 vb.)
  tried: string[];
  /** Gönderilen görüntünün tam ekran gösterimindeki bölgesi (tam karede 0,0,out_width,out_height). */
  region?: Rect;
  /** Gerçekten gönderilen (kırpılmış olabilir) görüntünün piksel boyutu. */
  image_width?: number;
  image_height?: number;
  change?: "first" | "small" | "large";
};
export type CaptureFail = { ok: false; error: string; tried: string[] };
/** Değişim yok: modele hiç görüntü gönderilmez. */
export type CaptureUnchanged = {
  ok: true;
  unchanged: true;
  backend: Capture["backend"];
  width: number;
  height: number;
  out_width: number;
  out_height: number;
  scale: number;
  tried: string[];
};
export type ModelCapture = Capture | CaptureUnchanged | CaptureFail;

function pngSize(buf: Uint8Array): [number, number] {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  return [dv.getUint32(16), dv.getUint32(20)];
}

async function portalCapture(): Promise<string> {
  // Sistem python'u (python-gobject orada); PATH'teki bir venv'i atla
  const py = [process.env.YAREN_PYTHON, "/usr/bin/python3"].find((p) => p && existsSync(p)) ?? Bun.which("python3");
  if (!py) throw new Error("python3 yok");
  const r = await run([py, join(HELPERS_DIR, "portal_screenshot.py")], { timeoutMs: 12_000 });
  const res = JSON.parse(r.stdout.trim().split("\n").pop() || "{}");
  if (!res.ok) throw new Error(res.error || "portal başarısız");
  return decodeURIComponent(new URL(res.uri).pathname);
}

async function spectacleCapture(out: string): Promise<string> {
  if (!which("spectacle")) throw new Error("spectacle yok");
  const r = await run(["spectacle", "-b", "-n", "-f", "-o", out], { timeoutMs: 12_000 });
  if (!existsSync(out)) throw new Error(`spectacle başarısız: ${r.stderr.slice(0, 200)}`);
  return out;
}

/** Ham bayt okuma (PNG gibi ikili çıktılar metne çevrilip bozulmaz). */
async function runBytes(cmd: string[], timeoutMs: number): Promise<{ code: number; stdout: Uint8Array; stderr: string }> {
  // env AÇIKÇA geçirilir: Bun.spawn env verilmeden çağrıldığında süreç başlangıçtaki ortamı kullanıyor,
  // yani değiştirilmiş PATH (testteki sahte grim, kullanıcının kendi derlemesi) görünmüyordu. run() ile aynı.
  const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe", env: { ...process.env } });
  const timer = setTimeout(() => proc.kill(), timeoutMs);
  try {
    const [buf, err, code] = await Promise.all([
      new Response(proc.stdout).arrayBuffer(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { code, stdout: new Uint8Array(buf), stderr: err };
  } finally {
    clearTimeout(timer);
  }
}

async function grimCapture(out: string): Promise<string> {
  if (!which("grim")) throw new Error("grim yok");
  if (isHyprlandSession()) {
    // Hyprland: geometri hyprctl'ten, görüntü grim'in stdout'undan (`-` = stdout, `-l 1` = tek kare).
    const mon = await hyprlandMonitor();
    const args = ["grim", ...(mon ? ["-o", mon.name] : []), "-t", "png", "-l", "1", "-"];
    const r = await runBytes(args, 8_000);
    if (r.code !== 0 || r.stdout.length === 0) throw new Error(`grim başarısız: ${r.stderr.slice(0, 200)}`);
    writeFileSync(out, r.stdout);
    return out;
  }
  const r = await run(["grim", out], { timeoutMs: 8_000 });
  if (r.code !== 0 || !existsSync(out)) throw new Error(`grim başarısız: ${r.stderr.slice(0, 200)}`);
  return out;
}

export async function captureScreen(opts: { maxEdge?: number; order?: string[] } = {}): Promise<Capture | CaptureFail> {
  // Test kancası: gerçek ekranı çekmeden sabit bir kare döndür (YAREN_CAPTURE_MODE=fake) ya da daima başarısız ol (fail)
  const mode = process.env.YAREN_CAPTURE_MODE;
  if (mode === "fake") {
    return {
      ok: true,
      backend: "portal",
      mime: "image/jpeg",
      base64: Buffer.from("YAREN_FAKE_SCREEN_JPEG").toString("base64"),
      width: 2880,
      height: 1620,
      out_width: 1280,
      out_height: 720,
      scale: 1.25,
      tried: ["fake: ok"],
    };
  }
  if (mode === "fail") return { ok: false, error: "Ekran görüntüsü alınamadı", tried: ["fake: kapalı"] };
  // modele giden görüntü maxEdge'e küçültülür (RAM için, varsayılan 1280). Bu GÖRÜNTÜ ölçeğidir;
  // ekran ölçeğiyle (KDE 1.25) karıştırılmaz. Görüntü px → mantıksal px agent.mapToScreen'de,
  // mantıksal → fiziksel (×1.25) runAction'da yapılır. İki oran birbirine karıştırılmaz.
  const maxEdge = Math.max(320, Math.min(opts.maxEdge ?? 1280, 2880));
  const order = opts.order ?? (process.env.YAREN_CAPTURE_ORDER || defaultCaptureOrder().join(",")).split(",");
  const tried: string[] = [];
  const tmpPng = join(tmpdir(), `yaren-shot-${process.pid}-${Date.now()}.png`);
  for (const backend of order) {
    let src: string | null = null;
    try {
      if (backend === "portal") src = await portalCapture();
      else if (backend === "spectacle") src = await spectacleCapture(tmpPng);
      else if (backend === "grim") src = await grimCapture(tmpPng);
      else continue;
      const png = new Uint8Array(readFileSync(src));
      const [width, height] = pngSize(png);
      const scale = await screenScale();
      let mime: Capture["mime"] = "image/png";
      let data: Uint8Array = png;
      let [ow, oh] = [width, height];
      // Görüntüyü maxEdge'e küçült (varsayılan 1280x720) — yalnızca RAM/boyut için; koordinat çevirisiyle ilgisi yok
      if (which("ffmpeg")) {
        const jpg = join(tmpdir(), `yaren-shot-${process.pid}-${Date.now()}.jpg`);
        const f = Math.min(1, maxEdge / Math.max(width, height));
        ow = Math.round((width * f) / 2) * 2;
        oh = Math.round((height * f) / 2) * 2;
        const r = await run(["ffmpeg", "-v", "error", "-y", "-i", src, "-vf", `scale=${ow}:${oh}`, "-q:v", "5", jpg]);
        if (r.code === 0 && existsSync(jpg)) {
          data = new Uint8Array(readFileSync(jpg));
          mime = "image/jpeg";
          unlinkSync(jpg);
        } else [ow, oh] = [width, height];
      }
      tried.push(`${backend}: ok`);
      return { ok: true, backend: backend as Capture["backend"], mime, base64: Buffer.from(data).toString("base64"), width, height, out_width: ow, out_height: oh, scale, tried };
    } catch (e) {
      tried.push(`${backend}: ${(e as Error).message}`);
    } finally {
      // Portal ~/Pictures'a yazar; iz bırakmayız.
      for (const p of [src, tmpPng]) if (p && existsSync(p)) try { unlinkSync(p); } catch { /* geçici dosya zaten silinmiş olabilir */ }
    }
  }
  return { ok: false, error: "Ekran görüntüsü alınamadı", tried };
}

/* ------------------------------ Sky Dive: değişen bölge ------------------------------ */

let previousFrame: RawFrame | null = null;
let previousFakeBase64: string | null = null;

/** Testler / yeni oturum için önceki kare geçmişini sıfırla. */
export function resetScreenDelta() {
  previousFrame = null;
  previousFakeBase64 = null;
}

function tempBase(prefix: string): string {
  return join(tmpdir(), `${prefix}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
}

async function decodeCaptureToRaw(cap: Capture): Promise<RawFrame | null> {
  if (!which("ffmpeg")) return null;
  const ext = cap.mime === "image/png" ? "png" : "jpg";
  const base = tempBase("yaren-decode");
  const src = `${base}.${ext}`;
  const rawPath = `${base}.rgb`;
  try {
    writeFileSync(src, Buffer.from(cap.base64, "base64"));
    const r = await run(["ffmpeg", "-v", "error", "-y", "-i", src, "-f", "rawvideo", "-pix_fmt", "rgb24", rawPath], { timeoutMs: 8000 });
    if (r.code !== 0 || !existsSync(rawPath)) return null;
    const data = new Uint8Array(readFileSync(rawPath));
    // Küçültülmüş kare cap.out_width x cap.out_height olmalı; uyuşmazsa güvenli tarafta kal (tam ekran).
    if (data.length !== cap.out_width * cap.out_height * 3) return null;
    return { width: cap.out_width, height: cap.out_height, channels: 3, data };
  } catch {
    return null;
  } finally {
    for (const p of [src, rawPath]) if (existsSync(p)) try { unlinkSync(p); } catch { /* geçici dosya zaten silinmiş olabilir */ }
  }
}

/** Model için hazırlanmış kare (vision döngüsünün `VisionFrame` sözleşmesiyle aynı alanlar). */
export type ScreenFrame = { base64: string; mime: string; width: number; height: number };

/** Base64 kareyi ham RGB'ye çözer. ffmpeg yoksa/çözülemezse null — uydurma yok. */
async function decodeFrameToRaw(frame: ScreenFrame): Promise<RawFrame | null> {
  if (!which("ffmpeg")) return null;
  const w = Math.round(frame.width);
  const h = Math.round(frame.height);
  if (!(w > 0 && h > 0)) return null;
  const ext = frame.mime === "image/png" ? "png" : "jpg";
  const base = tempBase("yaren-same");
  const src = `${base}.${ext}`;
  const rawPath = `${base}.rgb`;
  try {
    writeFileSync(src, Buffer.from(frame.base64, "base64"));
    // Çözülen görüntünün gerçek boyutu (JPEG) bildirilen frame.width/height'tan farklı olabilir;
    // -vf scale ile çıktı her zaman bildirilen boyuta getirilir (aksi hâlde 6493^kare null döner, koruma hep false olur).
    const r = await run(["ffmpeg", "-v", "error", "-y", "-i", src, "-f", "rawvideo", "-pix_fmt", "rgb24", "-vf", `scale=${w}:${h}`, rawPath], { timeoutMs: 8000 });
    if (r.code !== 0 || !existsSync(rawPath)) return null;
    const data = new Uint8Array(readFileSync(rawPath));
    if (data.length !== w * h * 3) return null;
    return { width: w, height: h, channels: 3, data };
  } catch {
    return null;
  } finally {
    for (const p of [src, rawPath]) if (existsSync(p)) try { unlinkSync(p); } catch { /* geçici dosya silinmiş olabilir */ }
  }
}

/**
 * `sameScreen` eşiği: değişen blok oranı bu değerin altındaysa ekran "aynı" sayılır.
 * Küçük bölgesel kıpırtılar (imleç, imleç yanıp sönmesi, saat saniyesi) yazma adımını engellememeli;
 * geniş değişim (pencere açıldı/başka sayfa) eşiği aşar ve adım uygulanmaz.
 */
export const SAME_SCREEN_MAX_CHANGED_RATIO = 0.05;

/** `[vision-guard]` karar satırı: her sameScreen / sameScreenRegion çağrısı tek satır basar. */
function logVisionGuard(opts: {
  frame: { width: number; height: number };
  region: Rect;
  changedBlocks: number;
  totalBlocks: number;
  threshold: number;
  same: boolean;
  extra?: string;
}) {
  const ratio = opts.totalBlocks > 0 ? opts.changedBlocks / opts.totalBlocks : 0;
  console.log(
    `[vision-guard] frame=${opts.frame.width}x${opts.frame.height} region=${opts.region.x},${opts.region.y},${opts.region.w},${opts.region.h} ${opts.changedBlocks}/${opts.totalBlocks} ${ratio} ${opts.threshold} ${opts.same}${opts.extra ?? ""}`
  );
}

/** YAREN_VISION_DEBUG=1 mi? (guard false olunca bölge kırpımları /tmp'ye kaydedilir) */
function debugGuardEnabled(): boolean {
  return (process.env.YAREN_VISION_DEBUG ?? "").trim() === "1";
}

/** İki ham karenin ortalama mutlak piksel farkı (aynı uzunluktaki baytlar üzerinden). */
function meanAbsDiff(a: RawFrame, b: RawFrame): number {
  const n = Math.min(a.data.length, b.data.length);
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += Math.abs(a.data[i] - b.data[i]);
  return sum / n;
}

/** Ham kareyi PNG'ye yazar (ffmpeg yoksa sessizce atlanır; guard sonucu değişmez). */
async function writeRawPng(raw: RawFrame, outPath: string): Promise<void> {
  if (!which("ffmpeg")) return;
  const tmp = tempBase("yaren-guard-raw") + ".rgb";
  try {
    writeFileSync(tmp, raw.data);
    await run(
      [
        "ffmpeg", "-v", "error", "-y",
        "-f", "rawvideo",
        "-pix_fmt", raw.channels === 4 ? "rgba" : "rgb24",
        "-s", `${raw.width}x${raw.height}`,
        "-i", tmp,
        outPath,
      ],
      { timeoutMs: 8000 },
    );
  } catch { /* debug kaydı başarısız olsa da guard kararı değişmez */ }
  finally {
    try { unlinkSync(tmp); } catch { /* geçici dosya zaten silinmiş olabilir */ }
  }
}

/** Guard false + YAREN_VISION_DEBUG=1: bölge kırpımlarını /tmp'ye kaydet, log eki döndür. */
async function debugGuardFalse(opts: { pre: ScreenFrame; post: ScreenFrame; preCrop: RawFrame; postCrop: RawFrame }): Promise<string> {
  const mad = meanAbsDiff(opts.preCrop, opts.postCrop);
  await Promise.all([
    writeRawPng(opts.preCrop, "/tmp/yaren-guard-pre.png"),
    writeRawPng(opts.postCrop, "/tmp/yaren-guard-post.png"),
  ]);
  return ` pre=${Math.round(opts.pre.width)}x${Math.round(opts.pre.height)} post=${Math.round(opts.post.width)}x${Math.round(opts.post.height)} mad=${mad.toFixed(2)}`;
}

/** Tam ekranın blok sayısı (hızlı yol logu için). */
function frameBlockCount(frame: ScreenFrame): number {
  const w = Math.round(frame.width);
  const h = Math.round(frame.height);
  if (!(w > 0 && h > 0)) return 0;
  return Math.ceil(w / BLOCK_SIZE) * Math.ceil(h / BLOCK_SIZE);
}

/**
 * Onay beklerken ekran değişti mi? (vision döngüsüne `sameScreen` olarak enjekte edilir)
 * `true` = ekran aynı sayılır (değişen blok oranı ≤ %5), adım güvenle uygulanabilir.
 * `false` = eşiği aşan değişim VEYA karşılaştırma yapılamadı → GÜVENLİ TARAF: adım uygulanmaz.
 */
export async function sameScreen(prev: ScreenFrame, next: ScreenFrame): Promise<boolean> {
  const frame = { width: prev?.width ?? 0, height: prev?.height ?? 0 };
  const region = { x: 0, y: 0, w: Math.round(frame.width), h: Math.round(frame.height) };
  const log = (changedBlocks: number, totalBlocks: number, same: boolean, extra = "") =>
    logVisionGuard({
      frame,
      region,
      changedBlocks,
      totalBlocks,
      threshold: SAME_SCREEN_MAX_CHANGED_RATIO,
      same,
      extra,
    });

  if (!prev?.base64 || !next?.base64) {
    log(0, 0, false);
    return false;
  }
  if (prev.base64 === next.base64 && prev.width === next.width && prev.height === next.height) {
    log(0, frameBlockCount(prev), true); // hızlı yol
    return true;
  }
  const a = await decodeFrameToRaw(prev);
  const b = await decodeFrameToRaw(next);
  if (!a || !b) {
    log(0, 0, false); // çözülemedi → aynı sayma, adımı uygulama
    return false;
  }
  const diff = compareFrames(a, b);
  if (diff.totalBlocks <= 0) {
    log(diff.changedBlocks, diff.totalBlocks, false);
    return false;
  }
  // Eşik DAHİL: %5'lik değişim hâlâ "aynı ekran" (kenar bloğu yuvarlaması adımı bloklamasın).
  const same = diff.changedBlocks / diff.totalBlocks <= SAME_SCREEN_MAX_CHANGED_RATIO;
  const extra = !same && debugGuardEnabled()
    ? await debugGuardFalse({ pre: prev, post: next, preCrop: a, postCrop: b })
    : "";
  log(diff.changedBlocks, diff.totalBlocks, same, extra);
  return same;
}

/**
 * Hedef bölge korumasında kullanılan kare kenarı (FİZİKSEL piksel).
 * Tıklama/yazma noktasının çevresindeki 320x320'lik alan karşılaştırılır: ekranın geri kalanı
 * (saat, bildirim, başka pencere) değişse bile adım bloklanmaz; hedefin üstü değişirse bloklanır.
 */
export const SAME_SCREEN_REGION_SIZE = 320;

/** Ham kareden (satır satır, sıkıştırmasız) bir bölgeyi kırpar; tamamen dışındaysa null. */
export function cropRawRegion(raw: RawFrame, region: Rect): RawFrame | null {
  const ch = raw.channels ?? 3;
  const x0 = Math.max(0, Math.floor(region.x));
  const y0 = Math.max(0, Math.floor(region.y));
  const x1 = Math.min(raw.width, Math.floor(region.x + region.w));
  const y1 = Math.min(raw.height, Math.floor(region.y + region.h));
  if (!(x1 > x0 && y1 > y0)) return null; // bölge ekranla kesişmiyor → karşılaştırma yapılamaz
  const w = x1 - x0;
  const h = y1 - y0;
  const data = new Uint8Array(w * h * ch);
  for (let y = 0; y < h; y++) {
    const srcStart = ((y0 + y) * raw.width + x0) * ch;
    data.set(raw.data.subarray(srcStart, srcStart + w * ch), y * w * ch);
  }
  return { width: w, height: h, channels: raw.channels, data };
}

/**
 * Hedef bölge için eşik — bütün ekrandan AYRI ve daha gevşek (%30).
 * Bölge küçük olduğu için tek bir blok bile büyük oran tutar; imleç yanıp sönmesi, buton hover rengi,
 * kısa bir animasyon adımı bloklamamalı. Bölgenin üçte birinden fazlası değişirse adım uygulanmaz.
 */
export const SAME_SCREEN_REGION_MAX_CHANGED_RATIO = 0.3;

/**
 * Onay beklerken YALNIZ hedef bölge değişti mi? `true` = bölge aynı sayılır, adım uygulanabilir.
 * Eşik `SAME_SCREEN_REGION_MAX_CHANGED_RATIO` (%30).
 * Bölge ekran kenarında kırpılır; çözülemezse/kırpılamazsa false (güvenli taraf).
 * `region` FİZİKSEL piksel koordinatıdır (yakalanan karenin koordinat uzayı).
 */
export async function sameScreenRegion(prev: ScreenFrame, next: ScreenFrame, region: Rect): Promise<boolean> {
  const frame = { width: prev?.width ?? 0, height: prev?.height ?? 0 };
  const log = (changedBlocks: number, totalBlocks: number, same: boolean, extra = "") =>
    logVisionGuard({
      frame,
      region,
      changedBlocks,
      totalBlocks,
      threshold: SAME_SCREEN_REGION_MAX_CHANGED_RATIO,
      same,
      extra,
    });

  if (!prev?.base64 || !next?.base64) {
    log(0, 0, false);
    return false;
  }
  if (prev.width !== next.width || prev.height !== next.height) {
    log(0, 0, false); // boyut değişti → bölge anlamsız
    return false;
  }
  const a = await decodeFrameToRaw(prev);
  const b = await decodeFrameToRaw(next);
  if (!a || !b) {
    log(0, 0, false);
    return false;
  }
  const ca = cropRawRegion(a, region);
  const cb = cropRawRegion(b, region);
  if (!ca || !cb) {
    log(0, 0, false); // bölge ekran dışında → güvenli taraf
    return false;
  }
  if (ca.width !== cb.width || ca.height !== cb.height) {
    log(0, 0, false);
    return false;
  }
  // blockSize 16: bölge oranı ince taneli ölçülür (tek satır metin değişimi küçük kalır).
  const diff = compareFrames(ca, cb, { blockSize: 16 });
  if (diff.totalBlocks <= 0) {
    log(diff.changedBlocks, diff.totalBlocks, false);
    return false;
  }
  const same = diff.changedBlocks / diff.totalBlocks <= SAME_SCREEN_REGION_MAX_CHANGED_RATIO;
  const extra = !same && debugGuardEnabled()
    ? await debugGuardFalse({ pre: prev, post: next, preCrop: ca, postCrop: cb })
    : "";
  log(diff.changedBlocks, diff.totalBlocks, same, extra);
  return same;
}

async function cropCapture(cap: Capture, rect: Rect): Promise<Capture | null> {
  if (!which("ffmpeg")) return null;
  if (!(rect.w > 0 && rect.h > 0 && rect.x >= 0 && rect.y >= 0)) return null;
  const ext = cap.mime === "image/png" ? "png" : "jpg";
  const base = tempBase("yaren-crop");
  const src = `${base}-in.${ext}`;
  const dst = `${base}-out.${ext}`;
  try {
    writeFileSync(src, Buffer.from(cap.base64, "base64"));
    const args = ["ffmpeg", "-v", "error", "-y", "-i", src, "-vf", `crop=${rect.w}:${rect.h}:${rect.x}:${rect.y}`];
    if (ext === "jpg") args.push("-q:v", "5");
    args.push(dst);
    const r = await run(args, { timeoutMs: 8000 });
    if (r.code !== 0 || !existsSync(dst)) return null;
    return {
      ...cap,
      base64: Buffer.from(readFileSync(dst)).toString("base64"),
      region: rect,
      image_width: rect.w,
      image_height: rect.h,
      change: "small",
    };
  } catch {
    return null;
  } finally {
    for (const p of [src, dst]) if (existsSync(p)) try { unlinkSync(p); } catch { /* geçici dosya zaten silinmiş olabilir */ }
  }
}

function fullCapture(cap: Capture, change: Capture["change"]): Capture {
  return {
    ...cap,
    region: { x: 0, y: 0, w: cap.out_width, h: cap.out_height },
    image_width: cap.out_width,
    image_height: cap.out_height,
    change,
  };
}

/**
 * Agent (Sky Dive) için ekran görüntüsü:
 * - ilk kare → tam ekran
 * - değişim yok → { unchanged: true }, modele görüntü gitmez
 * - küçük değişim → yalnız değişen bbox kırpılıp gönderilir (region + tam ekran boyutu korunur)
 * - değişim ekranın %60'ından büyükse → tam ekran
 */
export async function captureScreenForModel(opts: { maxEdge?: number; order?: string[]; fresh?: boolean } = {}): Promise<ModelCapture> {
  const c = await captureScreen(opts);
  if (!c.ok) return c;
  // `fresh`: ekran değişimi beklemeden taze tam kare döndür (vision döngüsü her turda kare ister).
  const fresh = opts.fresh === true;

  if (process.env.YAREN_CAPTURE_MODE === "fake") {
    const sig = c.base64;
    const same = !fresh && previousFakeBase64 !== null && previousFakeBase64 === sig;
    const first = previousFakeBase64 === null;
    previousFakeBase64 = sig;
    if (same) {
      return {
        ok: true,
        unchanged: true,
        backend: c.backend,
        width: c.width,
        height: c.height,
        out_width: c.out_width,
        out_height: c.out_height,
        scale: c.scale,
        tried: c.tried,
      };
    }
    return fullCapture(c, first ? "first" : "large");
  }

  const next = await decodeCaptureToRaw(c);
  if (!next) {
    const first = previousFrame === null;
    previousFrame = null;
    return fullCapture(c, first ? "first" : "large");
  }

  const decision = fresh
    ? ({ kind: "full", reason: previousFrame === null ? "first" : "large", rect: { x: 0, y: 0, w: next.width, h: next.height } } as FrameDecision)
    : decideFrame(previousFrame, next);
  previousFrame = next;

  if (decision.kind === "none") {
    return {
      ok: true,
      unchanged: true,
      backend: c.backend,
      width: c.width,
      height: c.height,
      out_width: c.out_width,
      out_height: c.out_height,
      scale: c.scale,
      tried: c.tried,
    };
  }
  if (decision.kind === "region") {
    const cropped = await cropCapture(c, decision.rect);
    if (cropped) return cropped;
  }
  return fullCapture(c, decision.kind === "full" ? decision.reason : "large");
}

/* ------------------------------ Girdi (ydotool) ------------------------------ */

function ydotoolSocket(): string {
  return process.env.YDOTOOL_SOCKET || `/run/user/${process.getuid?.() ?? 1000}/.ydotool_socket`;
}

/** ydotoold ayakta mı? Socket dosyası olması yetmez; bağlanabilmeliyiz. */
export async function ydotoolStatus(): Promise<{ ok: boolean; reason?: string; socket: string }> {
  const socket = ydotoolSocket();
  if (!which(YDOTOOL_BIN) && !existsSync(YDOTOOL_BIN)) return { ok: false, reason: "ydotool kurulu değil", socket };
  if (!existsSync(socket)) return { ok: false, reason: "ydotoold çalışmıyor (socket yok)", socket };
  // ydotoold SOCK_DGRAM kullanır; (0,0) GÖRELİ hareket = imleç yerinden oynamaz, sadece bağlantıyı doğrular.
  const r = await run([YDOTOOL_BIN, "mousemove", "-x", "0", "-y", "0"], { timeoutMs: 3000, env: { YDOTOOL_SOCKET: socket } });
  const err = (r.stderr + r.stdout).toLowerCase();
  if (r.code === 0 && !err.includes("failed to connect")) return { ok: true, socket };
  return { ok: false, reason: "ydotoold çalışmıyor (bağlantı reddedildi)", socket };
}

/** Yumuşak fare hareketi: tek ışınlanma yok — 20 adım, her adım ayrı GÖRELİ ydotool çağrısı, adımlar arası 15 ms. */
export const SMOOTH_STEPS = 20;
export const SMOOTH_DELAY_MS = 15;

export type InputPlan =
  | { kind: "move"; x: number; y: number; description: string }
  | { kind: "click"; button: Button; description: string }
  | { kind: "type"; text: string; description: string }
  // Kaydırma: yalnızca Hyprland sürücüsü uygular (`wlrctl pointer scroll`). ydotool tekerlek üretemez.
  | { kind: "scroll"; dy: number; description: string };

/**
 * Son bilinen imleç konumu — MANTIKSAL ekran pikseli (2304x1296).
 * Başlangıç kabulü: ekran merkezi (1152, 648). ydotool artık GÖRELİ çalışır (--absolute KDE Wayland'de bozuk),
 * bu yüzden hedefe delta = hedef − son konum ile gidilir. Konum KWin'den okunabiliyorsa gerçek değerle düzeltilir.
 */
let lastPointer: { x: number; y: number } | null = null;
export function lastPointerPosition() {
  return lastPointer;
}
/** Testler için: imleç durumunu sıfırla (başlangıç = ekran merkezi). */
export function resetPointerPosition() {
  lastPointer = null;
}

/** Hedef x,y: FİZİKSEL ekran pikseli (plan gösterimi). Gerçek hareket mantıksal koordinatta, göreli adımlarla yapılır. */
export function planMouseMove(x: number, y: number): InputPlan {
  const xi = Math.round(x), yi = Math.round(y);
  return { kind: "move", x: xi, y: yi, description: `Fare → (${xi}, ${yi}) — göreli, ${SMOOTH_STEPS} adım × ${SMOOTH_DELAY_MS} ms` };
}

const BUTTON_CODE = { left: "0xC0", right: "0xC1", middle: "0xC2" } as const;
export type Button = keyof typeof BUTTON_CODE;

export function planClick(button: Button = "left", x?: number, y?: number): InputPlan[] {
  const plans: InputPlan[] = [];
  if (x !== undefined && y !== undefined) plans.push(planMouseMove(x, y));
  const label = { left: "sol", right: "sağ", middle: "orta" }[button];
  plans.push({ kind: "click", button, description: `${label} tıklama` });
  return plans;
}

export function planType(text: string): InputPlan {
  return { kind: "type", text, description: `Yaz: ${text.length} karakter` };
}

/**
 * Kaydırma planı. `dy` PİKSELDIR (ekranda kaydırılacak mesafe; 100 px ≈ 1 wlrctl adımı).
 * x,y verilirse önce imleç oraya taşınır (kaydırma imlecin altındaki yüzeye gider).
 * KDE/ydotool yolunda kaydırma YOK; `execInput` bu planı görürse hiçbir şey uygulamadan reddeder.
 */
export function planScroll(dy: number, x?: number, y?: number): InputPlan[] {
  const plans: InputPlan[] = [];
  if (x !== undefined && y !== undefined) plans.push(planMouseMove(x, y));
  const d = Math.round(dy);
  plans.push({ kind: "scroll", dy: d, description: `Kaydır (${d} px)` });
  return plans;
}

/** Planın audit/izin kartı için komut metni. */
export function inputCommandText(p: InputPlan): string {
  if (p.kind === "move")
    return `${YDOTOOL_BIN} mousemove -x <dx> -y <dy> (göreli; hedef (${p.x}, ${p.y}), ${SMOOTH_STEPS} adım × ${SMOOTH_DELAY_MS} ms)`;
  if (p.kind === "click") return `${YDOTOOL_BIN} click ${BUTTON_CODE[p.button]}`;
  if (p.kind === "scroll") return `wlrctl pointer scroll <${p.dy}px → adım> 0 (yalnız Hyprland)`;
  return `${YDOTOOL_BIN} type --key-delay 8 -- ${p.text}`;
}

/**
 * Göreli adımlar: from → to vektörünü `steps` eşit parçaya böler (kümülatif yuvarlama ile).
 * Adımların toplamı TAM olarak (round(to) − round(from)) eder; sürüklenme olmaz.
 */
export function relativeSteps(
  from: { x: number; y: number },
  to: { x: number; y: number },
  steps = SMOOTH_STEPS,
): { dx: number; dy: number }[] {
  const n = Math.max(1, steps);
  const dx = Math.round(to.x) - Math.round(from.x);
  const dy = Math.round(to.y) - Math.round(from.y);
  const out: { dx: number; dy: number }[] = [];
  let px = 0;
  let py = 0;
  for (let i = 1; i <= n; i++) {
    const cx = Math.round((dx * i) / n);
    const cy = Math.round((dy * i) / n);
    out.push({ dx: cx - px, dy: cy - py });
    px = cx;
    py = cy;
  }
  return out;
}

/**
 * İmleci göreli (relative) hareketle hedefe götürür: 20 adım × 15 ms, her adım ayrı `ydotool mousemove -x Δ -y Δ`.
 * `--absolute` ASLA kullanılmaz (KDE Wayland'de bozuk, imleci köşeye atıyor).
 */
async function smoothMove(target: { x: number; y: number }, env: Record<string, string>, from: { x: number; y: number }, signal?: AbortSignal) {
  const tx = Math.round(target.x);
  const ty = Math.round(target.y);
  const cur = { x: Math.round(from.x), y: Math.round(from.y) };
  if (tx === cur.x && ty === cur.y) {
    lastPointer = cur;
    return;
  }
  const steps = relativeSteps(cur, { x: tx, y: ty });
  for (let i = 0; i < steps.length; i++) {
    if (signal?.aborted) break;
    const s = steps[i];
    if (s.dx !== 0 || s.dy !== 0) {
      const r = await run([YDOTOOL_BIN, "mousemove", "-x", String(s.dx), "-y", String(s.dy)], { timeoutMs: 5000, env });
      if (r.code !== 0) throw new Error(`ydotool hata (${r.code}): ${r.stderr.slice(0, 200)}`);
      cur.x += s.dx;
      cur.y += s.dy;
    }
    if (i < steps.length - 1) await Bun.sleep(SMOOTH_DELAY_MS);
  }
  lastPointer = cur; // gerçek konum bilinemezse en iyi tahmin: taşıdığımız konum
}

/* ------------------------------ İmleç konumu (KDE: KWin cursorPos) ------------------------------ */

export type CursorPos = { ok: true; x: number; y: number } | { ok: false };

/**
 * Kalıcı journal aboneliği: KWin betiğinin `print` satırları `journalctl -f -g YAREN_CUR_` ile akar.
 * Her okumada journalctl başlatmak yavaş/güvenilmezdi (journald gecikmesi ~2.8 sn'ye çıkabiliyordu).
 */
let cursorJournal: { proc: ReturnType<typeof Bun.spawn>; ready: Promise<void> } | null = null;
const cursorWaiters = new Map<string, (line: string) => void>();

function ensureCursorJournal(): Promise<void> {
  if (cursorJournal) return cursorJournal.ready;
  // stdbuf -oL: journalctl pipe'a blok tamponla yazıyor (~1.2 sn gecikme); satır tamponu ile ~50 ms
  const proc = Bun.spawn(["stdbuf", "-oL", "journalctl", "--user", "-f", "-n", "0", "-o", "cat", "--no-pager", "-g", "YAREN_CUR_"], {
    stdout: "pipe",
    stderr: "ignore",
  });
  const ready = (async () => {
    (async () => {
      try {
        const dec = new TextDecoder();
        let buf = "";
        for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
          buf += dec.decode(chunk, { stream: true });
          let i: number;
          while ((i = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, i);
            buf = buf.slice(i + 1);
            const m = /YAREN_CUR_[a-f0-9]+/.exec(line);
            if (!m) continue;
            const w = cursorWaiters.get(m[0]);
            if (w) {
              cursorWaiters.delete(m[0]);
              w(line);
            }
          }
        }
      } catch { /* journalctl aboneliği kapanınca akış biter */ }
    })();
    await Bun.sleep(150); // abonelik otursun (ilk satır kaçmasın)
  })();
  cursorJournal = { proc, ready };
  return ready;
}

/**
 * KDE Wayland'da imleç konumu global API ile okunamaz. KWin betiğinden `workspace.cursorPos`
 * (MANTIKSAL piksel) okunur. Okunamazsa { ok:false } — tahmin yürütülmez.
 * Testler `YAREN_CURSOR_FEEDBACK=0` ile bu okumayı kapatır.
 */
export async function readCursorPosition(): Promise<CursorPos> {
  if (process.env.YAREN_CURSOR_FEEDBACK === "0") return { ok: false };
  if (process.env.XDG_SESSION_TYPE !== "wayland") return { ok: false };
  if (!(process.env.XDG_CURRENT_DESKTOP || "").toUpperCase().includes("KDE")) return { ok: false };
  if (!which("gdbus") || !which("journalctl")) return { ok: false };
  const token = `YAREN_CUR_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const name = `yaren-cur-${process.pid}-${token.slice(-8)}`;
  const file = join(tmpdir(), `${name}.js`);
  try {
    await ensureCursorJournal();
    writeFileSync(
      file,
      [
        "function yarenCurEmit() {",
        "  var p = workspace.cursorPos;",
        `  print(${JSON.stringify(token)} + " " + JSON.stringify({ x: p.x, y: p.y }));`,
        "}",
        "yarenCurEmit();",
      ].join("\n") + "\n",
    );
    const load = await run(
      ["gdbus", "call", "--session", "--dest", "org.kde.KWin", "--object-path", "/Scripting", "--method", "org.kde.kwin.Scripting.loadScript", file, name],
      { timeoutMs: 2500 },
    );
    const id = load.stdout.match(/-?\d+/)?.[0];
    if (load.code !== 0 || !id || id === "-1") return { ok: false };
    // Satırı, betiği çalıştırmadan ÖNCE bekle (print anında yakalanır)
    const lineP = new Promise<string | null>((resolve) => {
      const timer = setTimeout(() => {
        cursorWaiters.delete(token);
        resolve(null);
      }, 2500);
      cursorWaiters.set(token, (l) => {
        clearTimeout(timer);
        resolve(l);
      });
    });
    const r = await run(
      ["gdbus", "call", "--session", "--dest", "org.kde.KWin", "--object-path", `/Scripting/Script${id}`, "--method", "org.kde.kwin.Script.run"],
      { timeoutMs: 2500 },
    );
    if (r.code !== 0) {
      cursorWaiters.delete(token);
      return { ok: false };
    }
    const line = await lineP;
    const m = line && /\{\s*"x"\s*:\s*(-?\d+(?:\.\d+)?)\s*,\s*"y"\s*:\s*(-?\d+(?:\.\d+)?)\s*\}/.exec(line);
    if (!m) return { ok: false };
    return { ok: true, x: Math.round(Number(m[1])), y: Math.round(Number(m[2])) };
  } catch {
    return { ok: false };
  } finally {
    await run(
      ["gdbus", "call", "--session", "--dest", "org.kde.KWin", "--object-path", "/Scripting", "--method", "org.kde.kwin.Scripting.unloadScript", name],
      { timeoutMs: 1500 },
    ).catch(() => {});
    try {
      unlinkSync(file);
    } catch { /* geçici betik dosyası zaten silinmiş olabilir */ }
  }
}

/** Gerçek imleç hedeften bu kadar (mantıksal px) saparsa düzeltme yapılır. */
export const CURSOR_TOLERANCE = 3;

/**
 * Ölçülen "göreli komut → gerçek hareket" kazancı. KDE fare ivmesi (adaptive) yüzünden 1'in üstüne çıkabilir;
 * ölçüm: hızlı büyük adımlarda ~1.9'a kadar. Küçük komutlarda (|cmd| < 8) ölçüm gürültülü → null (kazanç 1).
 */
export function measuredGain(cmd: number, actual: number): number | null {
  if (Math.abs(cmd) < 8) return null;
  const g = actual / cmd;
  if (!Number.isFinite(g) || g <= 0) return null;
  return Math.min(3, Math.max(0.25, g));
}

/**
 * KDE fare ivmesi göreli hareketin mesafesini bozabilir (ölçüm: hızlı adımlar 1.5–1.9× taşırıyor).
 * Bu yüzden göreli adımlardan sonra gerçek konum KWin'den okunur; kalan fark, ÖLÇÜLEN KAZANCA BÖLÜNEREK
 * küçük göreli adımlarla kapatılır (kapalı çevrim). Okuma yapılamıyorsa (KDE değil / betik yok) sessizce
 * dead-reckoning ile yetinilir; uydurma yok.
 */
async function correctTo(
  target: { x: number; y: number },
  env: Record<string, string>,
  prev: { x: number; y: number },
  prevCmd: { x: number; y: number },
  signal?: AbortSignal,
) {
  let cur = prev;
  let cmd = prevCmd;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (signal?.aborted) return;
    const r = await readCursorPosition();
    if (!r.ok) return; // gerçek konum okunamıyor: düzeltme yok
    lastPointer = { x: r.x, y: r.y };
    const tx = Math.round(target.x);
    const ty = Math.round(target.y);
    const ex = tx - r.x;
    const ey = ty - r.y;
    if (Math.abs(ex) <= CURSOR_TOLERANCE && Math.abs(ey) <= CURSOR_TOLERANCE) return;
    // bu turda kumanda ettiğimiz kadar mı gitti? kazancı ölç, kalan farkı ona böl
    const gx = measuredGain(cmd.x, r.x - cur.x) ?? 1;
    const gy = measuredGain(cmd.y, r.y - cur.y) ?? 1;
    const nx = Math.round(ex / gx);
    const ny = Math.round(ey / gy);
    if (nx === 0 && ny === 0) return;
    // düzeltmeyi küçük adımlara böl (ivme devreye girmesin)
    const n = Math.min(20, Math.max(1, Math.ceil(Math.max(Math.abs(nx), Math.abs(ny)) / 12)));
    const steps = relativeSteps({ x: 0, y: 0 }, { x: nx, y: ny }, n);
    for (const s of steps) {
      if (signal?.aborted) return;
      if (s.dx === 0 && s.dy === 0) continue;
      const c = await run([YDOTOOL_BIN, "mousemove", "-x", String(s.dx), "-y", String(s.dy)], { timeoutMs: 5000, env });
      if (c.code !== 0) throw new Error(`ydotool hata (${c.code}): ${c.stderr.slice(0, 200)}`);
      await Bun.sleep(20);
    }
    cur = { x: r.x, y: r.y };
    cmd = { x: nx, y: ny };
  }
}

export async function execInput(plans: InputPlan[], opts: { signal?: AbortSignal; geometry?: ScreenGeometry; scale?: number } = {}) {
  // ÖN KONTROL (atomik): ydotool tekerlek üretemez. Listede kaydırma varsa HİÇBİR plan uygulanmaz,
  // yarım kalmış tıklama/yazma olmaz. Hyprland sürücüsü (`hypr-input.ts`) kaydırmayı wlrctl ile yapar.
  if (plans.some((p) => p.kind === "scroll")) {
    throw new Error("Kaydırma KDE/ydotool yolunda desteklenmiyor; hiçbir girdi uygulanmadı");
  }
  const st = await ydotoolStatus();
  if (!st.ok) throw new Error(`${st.reason}. Çözüm: 'systemctl --user enable --now ydotool' ya da 'ydotoold &'`);
  const env = { YDOTOOL_SOCKET: st.socket };
  const geo = opts.geometry ?? (await readScreenGeometry());
  const scale = opts.scale ?? (await screenScale());
  // Başlangıç kabulü: son konum yoksa mantıksal ekran merkezi (1152, 648)
  const centerLogical = { x: geo.centerX, y: geo.centerY };
  for (const p of plans) {
    if (p.kind === "move") {
      // Plan fiziksel hedefi taşır; gerçek hareket mantıksal uzayda ve GÖRELİ yapılır (hedef = plan / ölçek)
      const target = { x: Math.round(p.x / (scale > 0 ? scale : 1)), y: Math.round(p.y / (scale > 0 ? scale : 1)) };
      const real = await readCursorPosition(); // gerçek imleç konumu (varsa) — kullanıcı fareyi oynatmış olabilir
      if (real.ok) lastPointer = { x: real.x, y: real.y };
      const from = lastPointer ?? centerLogical;
      const cmd = { x: target.x - from.x, y: target.y - from.y };
      await smoothMove(target, env, from, opts.signal);
      // KDE ivme sapması: gerçek konumla, ölçülen kazancı telafi ederek düzelt (okunamazsa atlanır)
      if (!opts.signal?.aborted) await correctTo(target, env, from, cmd, opts.signal);
    } else if (p.kind === "click") {
      const r = await run([YDOTOOL_BIN, "click", BUTTON_CODE[p.button]], { timeoutMs: 15_000, env });
      if (r.code !== 0) throw new Error(`ydotool hata (${r.code}): ${r.stderr.slice(0, 200)}`);
    } else if (p.kind === "scroll") {
      // Yukarıdaki ön kontrol bunu imkânsız kılar; yine de savunmacı: sessizce atlama yok.
      throw new Error("Kaydırma KDE/ydotool yolunda desteklenmiyor");
    } else {
      const r = await run([YDOTOOL_BIN, "type", "--key-delay", "8", "--", p.text], { timeoutMs: 30_000, env });
      if (r.code !== 0) throw new Error(`ydotool hata (${r.code}): ${r.stderr.slice(0, 200)}`);
    }
  }
}

/* ------------------------------ Tek tuş gönderimi (ydotool key) ------------------------------ */

/** Linux evdev tuş kodları: F11 = 87, Esc = 1. */
export const KEY_CODES = { F11: 87, Esc: 1 } as const;
export type KeyName = keyof typeof KEY_CODES;

/** Tek tuş bas-gönder-bırak (ydotool key <code>:1 <code>:0). ydotool yoksa hata fırlatır; uydurma yok. */
export async function sendKey(name: KeyName): Promise<void> {
  const st = await ydotoolStatus();
  if (!st.ok) throw new Error(`${st.reason}. Çözüm: 'systemctl --user enable --now ydotool' ya da 'ydotoold &'`);
  const code = KEY_CODES[name];
  const r = await run([YDOTOOL_BIN, "key", `${code}:1`, `${code}:0`], { timeoutMs: 5000, env: { YDOTOOL_SOCKET: st.socket } });
  if (r.code !== 0) throw new Error(`ydotool hata (${r.code}): ${r.stderr.slice(0, 200)}`);
}

/* ------------------------------ Aktif pencere ------------------------------ */

export type ActiveWindow = { ok: true; title: string; app: string; pid: number; source: string } | { ok: false; error: string };

let awCache: { v: ActiveWindow; at: number } | null = null;

/**
 * KDE Wayland: KWin betiği yükleyip workspace.activeWindow'u journal'a basar, oradan okuruz.
 * Başarısızsa ASLA tahmin etmeyiz: "Pencere okunamadı".
 */
/** Yaren'in kendi pencereleri (Workspace / HUD) bağlam sayılmaz. */
const SELF_APPS = new Set(["io.yaren.linuxdive", "yaren linux dive", "electron"]);
const isSelf = (w: ActiveWindow) => w.ok && (SELF_APPS.has(w.app.toLowerCase()) || w.pid === process.ppid);
let lastForeign: { v: ActiveWindow & { ok: true }; at: number } | null = null;

/**
 * Aktif pencere. Odak Yaren'deyse (HUD açılınca hep öyle) son görülen yabancı pencere döner,
 * kaynakta "son" olarak işaretlenir. Hiç görülmediyse tahmin yok: "Pencere okunamadı".
 */
export async function activeWindow(): Promise<ActiveWindow> {
  // Test kancası: YAREN_WINDOW_FAKE = '{"title":"...","app":"vlc","pid":123}' ya da "none" (okunamadı)
  const fake = process.env.YAREN_WINDOW_FAKE;
  if (fake) {
    if (fake === "none") return { ok: false, error: "Pencere okunamadı (test)" };
    try {
      const w = JSON.parse(fake);
      return { ok: true, title: String(w.title ?? ""), app: String(w.app ?? ""), pid: Number(w.pid ?? 0), source: "fake" };
    } catch { /* test kancası geçersizse gerçek pencere okumaya düşülür */ }
  }
  if (awCache && Date.now() - awCache.at < 1500) return awCache.v;
  const raw = await readActiveWindow();
  let v: ActiveWindow = raw;
  if (raw.ok && !isSelf(raw)) lastForeign = { v: raw, at: Date.now() };
  else if (isSelf(raw)) {
    v = lastForeign && Date.now() - lastForeign.at < 10 * 60_000
      ? { ...lastForeign.v, source: "kwin (son yabancı pencere)" }
      : { ok: false, error: "Pencere okunamadı (odak Yaren'de, önceki pencere bilinmiyor)" };
  }
  awCache = { v, at: Date.now() };
  return v;
}

/** Odak Yaren'e geçmeden önce çağrılır (HUD açılışı): o anki pencereyi hatırla. */
export async function rememberForeignWindow() {
  awCache = null;
  const raw = await readActiveWindow();
  if (raw.ok && !isSelf(raw)) lastForeign = { v: raw, at: Date.now() };
}

async function readActiveWindow(): Promise<ActiveWindow> {
  const fail = (why: string): ActiveWindow => ({ ok: false, error: `Pencere okunamadı (${why})` });
  if (process.env.XDG_SESSION_TYPE !== "wayland") return fail("Wayland oturumu değil");
  if (!which("gdbus") || !which("journalctl")) return fail("gdbus/journalctl yok");
  const desktop = (process.env.XDG_CURRENT_DESKTOP || "").toUpperCase();
  if (!desktop.includes("KDE")) return fail("KWin değil; wlr-foreign-toplevel desteği yok");
  const token = `YAREN_AW_${crypto.randomUUID().slice(0, 8)}`;
  const name = `yaren-aw-${process.pid}`;
  const file = join(tmpdir(), `${name}.js`);
  writeFileSync(
    file,
    `const w = workspace.activeWindow;\nprint("${token}" + JSON.stringify(w ? {title: w.caption, app: String(w.resourceClass || w.resourceName || ""), pid: w.pid} : null));\n`,
  );
  const since = Math.floor(Date.now() / 1000) - 1;
  const dest = ["--session", "--dest", "org.kde.KWin"];
  try {
    await run(["gdbus", "call", ...dest, "--object-path", "/Scripting", "--method", "org.kde.kwin.Scripting.unloadScript", name], { timeoutMs: 2000 });
    const load = await run(["gdbus", "call", ...dest, "--object-path", "/Scripting", "--method", "org.kde.kwin.Scripting.loadScript", file, name], { timeoutMs: 3000 });
    const id = load.stdout.match(/-?\d+/)?.[0];
    if (load.code !== 0 || !id || id === "-1") return fail("KWin betiği yüklenemedi");
    await run(["gdbus", "call", ...dest, "--object-path", `/Scripting/Script${id}`, "--method", "org.kde.kwin.Script.run"], { timeoutMs: 3000 });
    for (let i = 0; i < 6; i++) {
      await Bun.sleep(120);
      const j = await run(["journalctl", "--user", "--since", `@${since}`, "-o", "cat", "--no-pager", "-g", token], { timeoutMs: 3000 });
      const line = j.stdout.split("\n").find((l) => l.includes(token));
      if (line) {
        const data = JSON.parse(line.slice(line.indexOf(token) + token.length));
        if (!data) return fail("aktif pencere yok");
        return { ok: true, title: String(data.title ?? ""), app: String(data.app ?? ""), pid: Number(data.pid ?? 0), source: "kwin" };
      }
    }
    return fail("KWin çıktısı journal'da bulunamadı");
  } catch (e) {
    return fail((e as Error).message);
  } finally {
    await run(["gdbus", "call", ...dest, "--object-path", "/Scripting", "--method", "org.kde.kwin.Scripting.unloadScript", name], { timeoutMs: 2000 }).catch(() => {});
    try { unlinkSync(file); } catch { /* geçici betik dosyası zaten silinmiş olabilir */ }
  }
}

let scaleCache: { v: number; at: number } | null = null;
export async function screenScale(): Promise<number> {
  if (process.env.YAREN_SCREEN_SCALE) return Number(process.env.YAREN_SCREEN_SCALE) || 1;
  if (isHyprlandSession()) {
    // Hyprland ölçeği monitörden okunur; KDE önbelleğine karışmaz, KDE aracı çağrılmaz.
    const m = await hyprlandMonitor();
    return m && m.scale > 0 ? m.scale : 1;
  }
  if (scaleCache && Date.now() - scaleCache.at < 60_000) return scaleCache.v;
  let v = 1;
  if (which("kscreen-doctor")) {
    try {
      const r = await run(["kscreen-doctor", "-j"], { timeoutMs: 3000 });
      const outs = JSON.parse(r.stdout).outputs as { enabled: boolean; scale: number; priority?: number }[];
      const o = outs.filter((x) => x.enabled).sort((a, b) => (a.priority ?? 9) - (b.priority ?? 9))[0];
      if (o?.scale) v = o.scale;
    } catch { /* ölçek okunamazsa varsayılan 1 kullanılır */ }
  }
  scaleCache = { v, at: Date.now() };
  return v;
}
