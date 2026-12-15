import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HELPERS_DIR, YDOTOOL_BIN } from "./config";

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

export const which = (bin: string) => Bun.which(bin) !== null;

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
  source: "kscreen-doctor" | "fallback";
};

function geoOf(width: number, height: number, ok: boolean, source: ScreenGeometry["source"]): ScreenGeometry {
  return { ok, width, height, centerX: Math.floor(width / 2), centerY: Math.floor(height / 2), source };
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
  if (which("kscreen-doctor")) {
    try {
      const r = await run(["kscreen-doctor", "-o"], { timeoutMs: 2500 });
      if (r.code === 0) {
        const g = parseKscreenGeometry(r.stdout);
        if (g) return geoOf(g.width, g.height, true, "kscreen-doctor");
      }
    } catch {}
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
  out_width: number; // gönderilen görüntü boyutu
  out_height: number;
  scale: number; // ekran ölçeği (KDE 1.25 vb.)
  tried: string[];
};
export type CaptureFail = { ok: false; error: string; tried: string[] };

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

async function grimCapture(out: string): Promise<string> {
  if (!which("grim")) throw new Error("grim yok");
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
  const maxEdge = Math.max(320, Math.min(opts.maxEdge ?? 1280, 2880));
  const order = opts.order ?? (process.env.YAREN_CAPTURE_ORDER || "portal,spectacle,grim").split(",");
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
      for (const p of [src, tmpPng]) if (p && existsSync(p)) try { unlinkSync(p); } catch {}
    }
  }
  return { ok: false, error: "Ekran görüntüsü alınamadı", tried };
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

/** Yumuşak fare hareketi: tek ışınlanma yok — 20 adım, her adım ayrı ydotool çağrısı, adımlar arası 15 ms. */
export const SMOOTH_STEPS = 20;
export const SMOOTH_DELAY_MS = 15;

export type InputPlan =
  | { kind: "move"; x: number; y: number; description: string }
  | { kind: "click"; button: Button; description: string }
  | { kind: "type"; text: string; description: string };

/** Son bilinen imleç konumu (ydotool ile biz taşıdık). Wayland'da imleç konumu okunamaz. */
let lastPointer: { x: number; y: number } | null = null;
export function lastPointerPosition() {
  return lastPointer;
}
/** Testler için: imleç durumunu sıfırla (başlangıç = ekran merkezi). */
export function resetPointerPosition() {
  lastPointer = null;
}

/** x,y: mantıksal ekran pikseli (KDE ölçeklemesi sonrası; 2880x1620 @1.25 → 2304x1296). */
export function planMouseMove(x: number, y: number): InputPlan {
  const xi = Math.round(x), yi = Math.round(y);
  return { kind: "move", x: xi, y: yi, description: `Fare → (${xi}, ${yi}) — ${SMOOTH_STEPS} adım × ${SMOOTH_DELAY_MS} ms` };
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

/** Planın audit/izin kartı için komut metni. */
export function inputCommandText(p: InputPlan): string {
  if (p.kind === "move") return `${YDOTOOL_BIN} mousemove --absolute -x ${p.x} -y ${p.y} (${SMOOTH_STEPS} adım × ${SMOOTH_DELAY_MS} ms)`;
  if (p.kind === "click") return `${YDOTOOL_BIN} click ${BUTTON_CODE[p.button]}`;
  return `${YDOTOOL_BIN} type --key-delay 8 -- ${p.text}`;
}

/** Başlangıçtan hedefe doğrusal interpolasyonla 20 adımda, her adım ayrı ydotool mousemove ile. */
async function smoothMove(target: { x: number; y: number }, env: Record<string, string>, from: { x: number; y: number }, signal?: AbortSignal) {
  for (let i = 1; i <= SMOOTH_STEPS; i++) {
    if (signal?.aborted) return;
    const t = i / SMOOTH_STEPS;
    const x = i === SMOOTH_STEPS ? target.x : Math.round(from.x + (target.x - from.x) * t);
    const y = i === SMOOTH_STEPS ? target.y : Math.round(from.y + (target.y - from.y) * t);
    const r = await run([YDOTOOL_BIN, "mousemove", "--absolute", "-x", String(x), "-y", String(y)], { timeoutMs: 5000, env });
    if (r.code !== 0) throw new Error(`ydotool hata (${r.code}): ${r.stderr.slice(0, 200)}`);
    if (i < SMOOTH_STEPS) await Bun.sleep(SMOOTH_DELAY_MS);
  }
  if (!signal?.aborted) lastPointer = { x: target.x, y: target.y };
}

export async function execInput(plans: InputPlan[], opts: { signal?: AbortSignal; geometry?: ScreenGeometry } = {}) {
  const st = await ydotoolStatus();
  if (!st.ok) throw new Error(`${st.reason}. Çözüm: 'systemctl --user enable --now ydotool' ya da 'ydotoold &'`);
  const env = { YDOTOOL_SOCKET: st.socket };
  const geo = opts.geometry ?? (await readScreenGeometry());
  for (const p of plans) {
    if (p.kind === "move") {
      // ilk hareket: son bilinen konum yoksa ekranın merkezinden başla (kscreen-doctor'dan okunan geometri)
      await smoothMove({ x: p.x, y: p.y }, env, lastPointer ?? { x: geo.centerX, y: geo.centerY }, opts.signal);
    } else if (p.kind === "click") {
      const r = await run([YDOTOOL_BIN, "click", BUTTON_CODE[p.button]], { timeoutMs: 15_000, env });
      if (r.code !== 0) throw new Error(`ydotool hata (${r.code}): ${r.stderr.slice(0, 200)}`);
    } else {
      const r = await run([YDOTOOL_BIN, "type", "--key-delay", "8", "--", p.text], { timeoutMs: 30_000, env });
      if (r.code !== 0) throw new Error(`ydotool hata (${r.code}): ${r.stderr.slice(0, 200)}`);
    }
  }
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
    try { unlinkSync(file); } catch {}
  }
}

let scaleCache: { v: number; at: number } | null = null;
export async function screenScale(): Promise<number> {
  if (process.env.YAREN_SCREEN_SCALE) return Number(process.env.YAREN_SCREEN_SCALE) || 1;
  if (scaleCache && Date.now() - scaleCache.at < 60_000) return scaleCache.v;
  let v = 1;
  if (which("kscreen-doctor")) {
    try {
      const r = await run(["kscreen-doctor", "-j"], { timeoutMs: 3000 });
      const outs = JSON.parse(r.stdout).outputs as { enabled: boolean; scale: number; priority?: number }[];
      const o = outs.filter((x) => x.enabled).sort((a, b) => (a.priority ?? 9) - (b.priority ?? 9))[0];
      if (o?.scale) v = o.scale;
    } catch {}
  }
  scaleCache = { v, at: Date.now() };
  return v;
}
