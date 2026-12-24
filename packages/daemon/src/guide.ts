/**
 * Guide — AT-SPI erişilebilirlik ağacından öğe bulma (yalnızca okuma + gösterme).
 * Tıklama / tuş basma / fare oynatma YOK; şifre alanlarına hiç dokunulmaz.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HELPERS_DIR } from "./config";
import type { WindowSnapshot } from "./settle";

export interface GuideNode {
  name: string;
  description?: string;
  role: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export type GuideTarget = {
  found: true;
  name: string;
  role: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** true ise öğe ekranın %40'ından büyüktür: overlay çizilmez, yalnızca konuşulur. */
  tooBroad?: true;
  /** true ise koordinat alınamadı (0,0): overlay çizilmez. */
  noCoords?: true;
};

export type GuideResult = GuideTarget | { found: false };

/** Ekranın bu oranından büyük öğeler için overlay çizilmez (koca pembe katman olmasın). */
export const GUIDE_TOO_BROAD_RATIO = 0.4;
export const GUIDE_FALLBACK_SCREEN = { width: 2304, height: 1296 } as const;

/** Türkçe karakter ve büyük/küçük harf duyarsız arama anahtarı. */
export function normalizeGuideText(input: string): string {
  return String(input ?? "")
    .toLocaleLowerCase("tr-TR")
    .replace(/ı/g, "i")
    .replace(/ş/g, "s")
    .replace(/ğ/g, "g")
    .replace(/ü/g, "u")
    .replace(/ö/g, "o")
    .replace(/ç/g, "c")
    .replace(/â/g, "a")
    .replace(/î/g, "i")
    .replace(/û/g, "u")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

const PASSWORD_ROLE_HINTS = ["password", "passwd", "parola", "şifre", "sifre"];

/** Şifre alanı rolleri: asla okunmaz, listelenmez, işaretlenmez. */
export function isPasswordRole(role: string): boolean {
  const r = normalizeGuideText(role);
  return PASSWORD_ROLE_HINTS.some((hint) => r.includes(normalizeGuideText(hint)));
}

/** Yalnızca eyleme dönük roller işaretlenir; label/static text/paragraph/heading gibi salt metinler sayılmaz. */
const ACTIONABLE_ROLES = new Set([
  "push button",
  "button",
  "toggle button",
  "menu item",
  "check menu item",
  "radio menu item",
  "link",
  "check box",
  "radio button",
  "radio",
  "text",
  "entry",
  "text entry",
  "list item",
  "tab",
  "page tab",
  "combo box",
]);

export function isActionableGuideRole(role: string): boolean {
  return ACTIONABLE_ROLES.has(normalizeGuideText(String(role ?? "")));
}

/** Basılabilecek roller (AT-SPI Action ile): button, menu item, link, check box, tab, list item. */
const PRESSABLE_ROLES = new Set([
  "push button",
  "button",
  "toggle button",
  "menu item",
  "link",
  "check box",
  "tab",
  "page tab",
  "list item",
]);

export function isPressableGuideRole(role: string): boolean {
  return PRESSABLE_ROLES.has(normalizeGuideText(String(role ?? "")));
}

/** Yazılabilecek roller (AT-SPI EditableText.SetTextContents ile). Şifre alanları asla dahil değil. */
const WRITABLE_ROLES = new Set(["text", "entry", "text entry", "combo box"]);

export function isWritableGuideRole(role: string): boolean {
  const r = normalizeGuideText(String(role ?? ""));
  return WRITABLE_ROLES.has(r) && !isPasswordRole(r);
}

function validNode(node: GuideNode): boolean {
  if (!node || typeof node !== "object") return false;
  if (isPasswordRole(String(node.role ?? ""))) return false;
  if (!isActionableGuideRole(String(node.role ?? ""))) return false;
  return hasUsableGeometry(node);
}

function hasUsableGeometry(node: GuideNode): boolean {
  if (!node || typeof node !== "object") return false;
  if (isPasswordRole(String(node.role ?? ""))) return false;
  const name = typeof node.name === "string" ? node.name.trim() : "";
  const desc = typeof node.description === "string" ? node.description.trim() : "";
  if (!name && !desc) return false;
  const nums = [node.x, node.y, node.width, node.height];
  if (!nums.every((n) => typeof n === "number" && Number.isFinite(n))) return false;
  if (node.width <= 0 || node.height <= 0) return false;
  return true;
}

/** Koca kap/çerçeve rolleri: eyleme dönük değil; yalnızca tooBroad uyarısı için aday olur. */
const BROAD_CONTAINER_ROLES = new Set(["window", "frame", "dialog", "application", "desktop frame", "panel", "tab panel"]);

export function isBroadGuideRole(role: string): boolean {
  return BROAD_CONTAINER_ROLES.has(normalizeGuideText(String(role ?? "")));
}

/** AT-SPI rol adı → tıklanabilirlik önceliği (küçük = daha iyi). window/frame son çaredir. */
const ROLE_PRIORITY_GROUPS: string[][] = [
  ["push button", "button", "toggle button"],
  ["menu item", "menu", "check menu item", "radio menu item"],
  ["link"],
  ["check box", "radio button"],
  ["text", "entry", "text entry", "combo box"],
  ["list item", "tree item", "table cell", "tab"],
  ["panel", "tab panel", "filler", "group", "scroll pane", "document web", "document frame", "section"],
  ["window", "frame", "dialog", "application", "alert", "desktop frame"],
];

/** Rol önceliği: push button/button > menu item > link > check box > text/entry > list item > panel/tab panel > window/frame. */
export function guideRolePriority(role: string): number {
  const r = normalizeGuideText(String(role ?? ""));
  for (let i = 0; i < ROLE_PRIORITY_GROUPS.length; i++) {
    if (ROLE_PRIORITY_GROUPS[i].includes(r)) return i;
  }
  // Bilinmeyen roller: panel grubuyla aynı seviyede, window/frame'den önce.
  return 6;
}

/** Normalde adı içinde kendine gönderme işareti geçen (terminaldeki curl komutu/JSON) öğeler atlanır. */
export function isSelfSendGuideText(text: string, query = ""): boolean {
  const name = normalizeGuideText(String(text ?? ""));
  if (!name) return false;
  if (name.includes("curl") || name.includes("/guide") || name.includes('{"query"') || name.includes('"query":')) return true;
  const q = normalizeGuideText(query);
  const commandLike =
    /(^|\s)(curl|wget|sudo|bash|sh|bun|node|http)\b/.test(name) ||
    name.includes("http://") ||
    name.includes("https://") ||
    name.includes("-x post") ||
    name.includes("|") ||
    (name.includes("{") && name.includes("}")) ||
    name.includes("\\\"query\\\"");
  return commandLike && !!q && name.includes(q);
}

function matchRank(node: GuideNode, query: string): number | null {
  const rawName = node.name ?? "";
  const rawDesc = node.description ?? "";
  if (isSelfSendGuideText(rawName, query) || isSelfSendGuideText(rawDesc, query)) return null;
  const name = normalizeGuideText(rawName);
  const desc = normalizeGuideText(rawDesc);
  const rank = (text: string, base: number): number | null => {
    if (!text) return null;
    if (text === query) return base;
    if (text.startsWith(query)) return base + 1;
    if (text.includes(query)) {
      // Zayıf eşleşme: ad aranan metnin 4 katından uzunsa (tam/başlangıç hariç) kabul etme.
      if (text.length > query.length * 4) return null;
      return base + 2;
    }
    return null;
  };
  const n = rank(name, 0);
  const d = rank(desc, 3);
  const ranks = [n, d].filter((v): v is number => v !== null);
  return ranks.length ? Math.min(...ranks) : null;
}

/**
 * Mock/gerçek ağaçtan verilen metne uyan en iyi öğeyi seçer.
 * Sıralama: eşleşme kalitesi (tam isim > isim başlangıcı > isim içinde > açıklama)
 *   → rol önceliği (push button/button > menu item > link > check box > text/entry
 *     > list item > panel/tab panel > window/frame)
 *   → aynı seviyede daha küçük alan.
 * Şifre alanları hiçbir aşamada değerlendirilmez.
 */
function selectBestGuideNode(nodes: GuideNode[], query: string, accept: (node: GuideNode) => boolean): GuideResult {
  const q = normalizeGuideText(query);
  if (!q) return { found: false };
  let best: { node: GuideNode; rank: number; role: number; area: number; len: number } | null = null;
  for (const node of nodes) {
    if (!accept(node) || !hasUsableGeometry(node)) continue;
    const rank = matchRank(node, q);
    if (rank === null) continue;
    const role = guideRolePriority(node.role);
    const area = Math.abs(node.width * node.height);
    const len = normalizeGuideText(node.name || node.description || "").length;
    const better =
      !best ||
      rank < best.rank ||
      (rank === best.rank &&
        (role < best.role ||
          (role === best.role && (area < best.area || (area === best.area && len < best.len)))));
    if (better) best = { node, rank, role, area, len };
  }
  if (!best) return { found: false };
  const n = best.node;
  return {
    found: true,
    name: String(n.name ?? n.description ?? "").trim(),
    role: String(n.role ?? "").trim(),
    x: Math.round(n.x),
    y: Math.round(n.y),
    width: Math.round(n.width),
    height: Math.round(n.height),
  };
}

/** Yalnızca eyleme dönük rollerden (button/link/menu item/entry/...) en iyi eşleşmeyi seçer; salt metinler sayılmaz. */
export function findGuideTarget(nodes: GuideNode[], query: string): GuideResult {
  return selectBestGuideNode(nodes, query, (node) => validNode(node));
}

/** Eyleme dönük eşleşme yoksa yalnızca tooBroad uyarısı için koca pencere/panel eşleşmesi arar. */
export function findBroadGuideTarget(nodes: GuideNode[], query: string): GuideResult {
  return selectBestGuideNode(nodes, query, (node) => isBroadGuideRole(node.role));
}

/** Bulunan öğe ekranın %40'ından büyük mü? (koca pencere/panel → overlay çizme) */
export function isGuideTargetTooBroad(
  target: { width: number; height: number },
  screen: { width: number; height: number } = GUIDE_FALLBACK_SCREEN,
): boolean {
  const screenArea = Math.max(1, (Number(screen.width) || 0) * (Number(screen.height) || 0));
  const area = Math.max(0, Number(target?.width) || 0) * Math.max(0, Number(target?.height) || 0);
  return area / screenArea > GUIDE_TOO_BROAD_RATIO;
}

/** Bulunan öğe için kısa Türkçe konuşma metni. */
export function guideSpeechText(result: GuideResult): string {
  if (!result.found) return "Bulamadım.";
  const name = result.name.trim() || "Öğe";
  if (result.tooBroad) return `${name} penceresini buldum ama düğmeyi göremiyorum.`;
  if (result.noCoords) return "Bulamadım.";
  return `${name} burada.`;
}

/** Agent (guide_element aracı) cevabı: kısa ve doğal; tooBroad/noCoords mevcut sesli metinlerini korur. */
export function guideAgentSpeechText(result: GuideResult): string {
  if (!result.found) return "Bulamadım abi, ekranda göremiyorum.";
  if (result.tooBroad || result.noCoords) return guideSpeechText(result);
  const name = result.name.trim() || "Öğe";
  return `${name} burada abi.`;
}

export type GuideFlowCallbacks = {
  lookup?: (query: string) => Promise<GuideResult>;
  speak?: (text: string) => void;
  broadcast?: (event: string, data: unknown) => void;
  speechText?: (result: GuideResult) => string;
};

/**
 * Guide akışı TEK kaynak: lookupGuide → konuşma metni → seslendir → overlay için SSE yayını.
 * /guide endpoint'i ve agent guide_element aracı aynı fonksiyonu çağırır (kopya yok).
 */
export async function runGuideFlow(query: string, cb: GuideFlowCallbacks = {}): Promise<{ result: GuideResult; speech: string }> {
  const result = await (cb.lookup ?? lookupGuide)(query);
  const speech = (cb.speechText ?? guideSpeechText)(result);
  cb.speak?.(speech);
  cb.broadcast?.("guide", result.found ? { query, ...result } : { query, found: false });
  return { result, speech };
}

export interface GuideLookupOptions {
  env?: Record<string, string | undefined>;
  helperPath?: string;
  python?: string;
  timeoutMs?: number;
  screen?: { width: number; height: number };
}

function parseScreenGeom(text: string): { width: number; height: number } | null {
  const m = /(\d+)\s*x\s*(\d+)/i.exec(text);
  if (!m) return null;
  const width = Number(m[1]);
  const height = Number(m[2]);
  return width > 0 && height > 0 ? { width, height } : null;
}

/** Ekran boyutu: opts → YAREN_SCREEN_GEOMETRY → kscreen-doctor → fallback (2304x1296). */
async function resolveScreenSize(opts: GuideLookupOptions): Promise<{ width: number; height: number }> {
  if (opts.screen && opts.screen.width > 0 && opts.screen.height > 0) return opts.screen;
  const env = opts.env ?? process.env;
  const override = parseScreenGeom(env.YAREN_SCREEN_GEOMETRY ?? "");
  if (override) return override;
  // Mock ağaç testleri hızlı ve deterministik kalsın: kscreen-doctor çağırma.
  if (env.YAREN_GUIDE_MOCK_JSON || env.YAREN_GUIDE_MOCK_FILE) {
    return { width: GUIDE_FALLBACK_SCREEN.width, height: GUIDE_FALLBACK_SCREEN.height };
  }
  try {
    if (Bun.which("kscreen-doctor")) {
      const proc = Bun.spawn(["kscreen-doctor", "-o"], { stdout: "pipe", stderr: "ignore", stdin: "ignore" });
      const timer = setTimeout(() => {
        try {
          proc.kill();
        } catch { /* süreç zaten kapanmış olabilir */ }
      }, 1800);
      const [out, code] = await Promise.all([new Response(proc.stdout as ReadableStream).text(), proc.exited]);
      clearTimeout(timer);
      if (code === 0) {
        const clean = out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
        const all = [...clean.matchAll(/Geometry:\s*(-?\d+),(-?\d+)\s+(\d+)x(\d+)/g)];
        const g = all.find((m) => Number(m[1]) === 0 && Number(m[2]) === 0) ?? all[0];
        if (g && Number(g[3]) > 0 && Number(g[4]) > 0) return { width: Number(g[3]), height: Number(g[4]) };
      }
    }
  } catch { /* kscreen-doctor yoksa/başarısızsa yedek ekran boyutu */ }
  return { width: GUIDE_FALLBACK_SCREEN.width, height: GUIDE_FALLBACK_SCREEN.height };
}

function parseNodes(raw: unknown): GuideNode[] {
  const arr = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { nodes?: unknown }).nodes)
      ? (raw as { nodes: unknown[] }).nodes
      : [];
  return arr.filter((n): n is GuideNode => !!n && typeof n === "object");
}

/** Python AT-SPI yardımcısını çalıştırır; hata/timeout durumunda boş liste döner. */
async function loadAtspiNodes(
  query: string,
  opts: GuideLookupOptions,
): Promise<{ nodes: GuideNode[]; error?: string }> {
  const env = opts.env ?? process.env;
  const helper = opts.helperPath ?? join(HELPERS_DIR, "atspi_guide.py");
  if (!existsSync(helper)) return { nodes: [], error: `AT-SPI yardımcısı yok: ${helper}` };
  const python = opts.python ?? env.YAREN_PYTHON ?? "python3";
  const timeoutMs = opts.timeoutMs ?? 9000;
  try {
    const proc = Bun.spawn([python, helper, query], {
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
      env: { ...process.env, ...env },
    });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch { /* süreç zaten kapanmış olabilir */ }
    }, timeoutMs);
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout as ReadableStream).text(),
      new Response(proc.stderr as ReadableStream).text(),
      proc.exited,
    ]);
    clearTimeout(timer);
    if (code !== 0) {
      return { nodes: [], error: stderr.trim().slice(0, 200) || `AT-SPI yardımcısı çıkış kodu ${code}` };
    }
    const line = stdout.trim().split("\n").filter(Boolean).pop() ?? "";
    let parsed: any;
    try {
      parsed = JSON.parse(line);
    } catch {
      return { nodes: [], error: "AT-SPI çıktısı okunamadı" };
    }
    if (!parsed || parsed.ok !== true) return { nodes: [], error: String(parsed?.error ?? "AT-SPI hatası") };
    return { nodes: parseNodes(parsed) };
  } catch (e) {
    return { nodes: [], error: String((e as Error)?.message ?? e) };
  }
}

export type PressAtspiResult = {
  ok: boolean;
  found?: boolean;
  pressed: boolean;
  reason?: "not_found" | "no_action" | "do_action_failed" | "helper_error" | string;
  action?: string;
  name?: string;
  role?: string;
  changed?: boolean;
  change?: string;
  detail?: string;
};

export interface PressAtspiOptions {
  env?: Record<string, string | undefined>;
  helperPath?: string;
  python?: string;
  timeoutMs?: number;
  /** Guide ile bulunan hedef: aynı öğeye basıldığından emin olmak için ada/role göre tercih. */
  target?: { name?: string; role?: string };
}

/**
 * AT-SPI Action.DoAction çağrısı: yalnız press/click/activate adlı aksiyonu çağırır,
 * ardından öğeyi/pencere listesini tekrar okuyup durum değişti mi diye bakar.
 */
export async function pressAtspiNode(query: string, opts: PressAtspiOptions = {}): Promise<PressAtspiResult> {
  const env = opts.env ?? process.env;
  const helper = opts.helperPath ?? join(HELPERS_DIR, "atspi_guide.py");
  if (!existsSync(helper)) return { ok: false, pressed: false, reason: "helper_error", detail: `AT-SPI yardımcısı yok: ${helper}` };
  const python = opts.python ?? env.YAREN_PYTHON ?? "python3";
  const timeoutMs = opts.timeoutMs ?? 12000;
  const args = [python, helper, "--press"];
  if (opts.target?.name) args.push("--name", String(opts.target.name));
  if (opts.target?.role) args.push("--role", String(opts.target.role));
  args.push("--", query);
  try {
    const proc = Bun.spawn(args, {
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
      env: { ...process.env, ...env },
    });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch { /* süreç zaten kapanmış olabilir */ }
    }, timeoutMs);
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout as ReadableStream).text(),
      new Response(proc.stderr as ReadableStream).text(),
      proc.exited,
    ]);
    clearTimeout(timer);
    if (code !== 0) {
      return { ok: false, pressed: false, reason: "helper_error", detail: stderr.trim().slice(0, 200) || `AT-SPI yardımcısı çıkış kodu ${code}` };
    }
    const line = stdout.trim().split("\n").filter(Boolean).pop() ?? "";
    let parsed: any;
    try {
      parsed = JSON.parse(line);
    } catch {
      return { ok: false, pressed: false, reason: "helper_error", detail: "AT-SPI çıktısı okunamadı" };
    }
    if (!parsed || parsed.ok !== true) {
      return { ok: false, pressed: false, reason: "helper_error", detail: String(parsed?.error ?? "AT-SPI hatası") };
    }
    return {
      ok: true,
      found: parsed.found === true,
      pressed: parsed.pressed === true,
      reason: typeof parsed.reason === "string" ? parsed.reason : undefined,
      action: typeof parsed.action === "string" ? parsed.action : undefined,
      name: typeof parsed.name === "string" ? parsed.name : undefined,
      role: typeof parsed.role === "string" ? parsed.role : undefined,
      changed: parsed.changed === true,
      change: typeof parsed.change === "string" ? parsed.change : undefined,
      detail: typeof parsed.detail === "string" ? parsed.detail : undefined,
    };
  } catch (e) {
    return { ok: false, pressed: false, reason: "helper_error", detail: String((e as Error)?.message ?? e) };
  }
}

export type TypeAtspiResult = {
  ok: boolean;
  found?: boolean;
  written?: boolean;
  reason?: "not_found" | "not_writable" | "no_editable_text" | "set_failed" | "helper_error" | string;
  name?: string;
  role?: string;
  verified?: boolean;
  actual?: string;
  enter?: { pressed: boolean; action?: string; reason?: string };
  detail?: string;
};

export interface TypeAtspiOptions {
  env?: Record<string, string | undefined>;
  helperPath?: string;
  python?: string;
  timeoutMs?: number;
  /** Guide ile bulunan hedef: aynı alana yazıldığından emin olmak için ada/role göre tercih. */
  target?: { name?: string; role?: string };
  /** Yalnızca kullanıcı açıkça istediyse true: yazdıktan sonra AT-SPI Action "activate/enter". */
  enter?: boolean;
}

/**
 * AT-SPI EditableText.SetTextContents çağrısı: klavye/fare taklidi yok.
 * Yardımcı yazdıktan sonra Text.GetText ile geri okur; doğrulama sonucunu döndürür.
 */
export async function typeAtspiNode(query: string, text: string, opts: TypeAtspiOptions = {}): Promise<TypeAtspiResult> {
  const env = opts.env ?? process.env;
  const helper = opts.helperPath ?? join(HELPERS_DIR, "atspi_guide.py");
  if (!existsSync(helper)) return { ok: false, written: false, reason: "helper_error", detail: `AT-SPI yardımcısı yok: ${helper}` };
  const python = opts.python ?? env.YAREN_PYTHON ?? "python3";
  const timeoutMs = opts.timeoutMs ?? 15000;
  const args = [python, helper, "--type", "--text", String(text)];
  if (opts.enter) args.push("--enter");
  if (opts.target?.name) args.push("--name", String(opts.target.name));
  if (opts.target?.role) args.push("--role", String(opts.target.role));
  args.push("--", query);
  try {
    const proc = Bun.spawn(args, {
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
      env: { ...process.env, ...env },
    });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch { /* süreç zaten kapanmış olabilir */ }
    }, timeoutMs);
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout as ReadableStream).text(),
      new Response(proc.stderr as ReadableStream).text(),
      proc.exited,
    ]);
    clearTimeout(timer);
    if (code !== 0) {
      return { ok: false, written: false, reason: "helper_error", detail: stderr.trim().slice(0, 200) || `AT-SPI yardımcısı çıkış kodu ${code}` };
    }
    const line = stdout.trim().split("\n").filter(Boolean).pop() ?? "";
    let parsed: any;
    try {
      parsed = JSON.parse(line);
    } catch {
      return { ok: false, written: false, reason: "helper_error", detail: "AT-SPI çıktısı okunamadı" };
    }
    if (!parsed || parsed.ok !== true) {
      return { ok: false, written: false, reason: "helper_error", detail: String(parsed?.error ?? "AT-SPI hatası") };
    }
    const rawEnter = parsed.enter && typeof parsed.enter === "object" ? parsed.enter : undefined;
    return {
      ok: true,
      found: parsed.found === true,
      written: parsed.written === true,
      reason: typeof parsed.reason === "string" ? parsed.reason : undefined,
      name: typeof parsed.name === "string" ? parsed.name : undefined,
      role: typeof parsed.role === "string" ? parsed.role : undefined,
      verified: typeof parsed.verified === "boolean" ? parsed.verified : undefined,
      actual: typeof parsed.actual === "string" ? parsed.actual : undefined,
      enter: rawEnter
        ? {
            pressed: rawEnter.pressed === true,
            action: typeof rawEnter.action === "string" ? rawEnter.action : undefined,
            reason: typeof rawEnter.reason === "string" ? rawEnter.reason : undefined,
          }
        : undefined,
      detail: typeof parsed.detail === "string" ? parsed.detail : undefined,
    };
  } catch (e) {
    return { ok: false, written: false, reason: "helper_error", detail: String((e as Error)?.message ?? e) };
  }
}

/* ---------------- read_element / read_window: AT-SPI Text.GetText (fare/klavye/ekran görüntüsü YOK) ---------------- */

export const MAX_READ_CHARS = 4000;

export type ReadAtspiResult = {
  ok: boolean;
  found?: boolean;
  name?: string;
  role?: string;
  text?: string;
  truncated?: boolean;
  reason?: "not_found" | "no_text" | "helper_error" | string;
  detail?: string;
};

export type ReadWindowItem = { name: string; role: string };

export type ReadWindowAtspiResult = ReadAtspiResult & { items?: ReadWindowItem[] };

export interface ReadAtspiOptions {
  env?: Record<string, string | undefined>;
  helperPath?: string;
  python?: string;
  timeoutMs?: number;
  /** Guide ile bulunan hedef: aynı öğenin okunduğundan emin olmak için ada/role göre tercih. */
  target?: { name?: string; role?: string };
}

export interface ReadWindowOptions {
  env?: Record<string, string | undefined>;
  helperPath?: string;
  python?: string;
  timeoutMs?: number;
}

export interface WindowListOptions {
  env?: Record<string, string | undefined>;
  helperPath?: string;
  python?: string;
  timeoutMs?: number;
}

async function runAtspiHelper(
  helperPath: string,
  pythonOpt: string | undefined,
  args: string[],
  env: Record<string, string | undefined>,
  timeoutMs: number,
) {
  const python = pythonOpt ?? env.YAREN_PYTHON ?? "python3";
  const proc = Bun.spawn([python, helperPath, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
    env: { ...process.env, ...env },
  });
  const timer = setTimeout(() => {
    try {
      proc.kill();
    } catch { /* süreç zaten kapanmış olabilir */ }
  }, timeoutMs);
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout as ReadableStream).text(),
    new Response(proc.stderr as ReadableStream).text(),
    proc.exited,
  ]);
  clearTimeout(timer);
  if (code !== 0) {
    return { parsed: null as any, error: stderr.trim().slice(0, 200) || `AT-SPI yardımcısı çıkış kodu ${code}` };
  }
  const line = stdout.trim().split("\n").filter(Boolean).pop() ?? "";
  try {
    const parsed = JSON.parse(line);
    if (!parsed || parsed.ok !== true) return { parsed: null as any, error: String(parsed?.error ?? "AT-SPI hatası") };
    return { parsed, error: null as string | null };
  } catch {
    return { parsed: null as any, error: "AT-SPI çıktısı okunamadı" };
  }
}

/**
 * org.a11y.atspi.Text.GetText ile öğeyi okur. Şifre alanları yardımcıda hiç okunmaz;
 * Text arayüzü yoksa reason="no_text" döner. Klavye/fare/ekran görüntüsü kullanılmaz.
 */
export async function readAtspiNode(query: string, opts: ReadAtspiOptions = {}): Promise<ReadAtspiResult> {
  const env = opts.env ?? process.env;
  const helperPath = opts.helperPath ?? join(HELPERS_DIR, "atspi_guide.py");
  if (!existsSync(helperPath)) return { ok: false, found: false, reason: "helper_error", detail: `AT-SPI yardımcısı yok: ${helperPath}` };
  const args = ["--read"];
  if (opts.target?.name) args.push("--name", String(opts.target.name));
  if (opts.target?.role) args.push("--role", String(opts.target.role));
  args.push("--", query);
  try {
    const { parsed, error } = await runAtspiHelper(helperPath, opts.python, args, env, opts.timeoutMs ?? 12000);
    if (!parsed) return { ok: false, found: false, reason: "helper_error", detail: error ?? undefined };
    return {
      ok: true,
      found: parsed.found === true,
      name: typeof parsed.name === "string" ? parsed.name : undefined,
      role: typeof parsed.role === "string" ? parsed.role : undefined,
      text: typeof parsed.text === "string" ? parsed.text : undefined,
      truncated: parsed.truncated === true,
      reason: typeof parsed.reason === "string" ? parsed.reason : undefined,
    };
  } catch (e) {
    return { ok: false, found: false, reason: "helper_error", detail: String((e as Error)?.message ?? e) };
  }
}

/**
 * Görünür penceredeki metinleri sırayla toplar: label, text, entry, heading, link,
 * button isimleri. Başlık yoksa aktif/öndeki pencere. En fazla 4000 karakter;
 * tekrar/boş atlanır, şifre alanları atlanır. Dönen metin ham metindir (özet modelin işi).
 */
export async function readAtspiWindow(title?: string | null, opts: ReadWindowOptions = {}): Promise<ReadWindowAtspiResult> {
  const env = opts.env ?? process.env;
  const helperPath = opts.helperPath ?? join(HELPERS_DIR, "atspi_guide.py");
  if (!existsSync(helperPath)) return { ok: false, found: false, reason: "helper_error", detail: `AT-SPI yardımcısı yok: ${helperPath}` };
  const args = ["--read-window"];
  const t = String(title ?? "").trim();
  if (t) args.push("--title", t);
  try {
    const { parsed, error } = await runAtspiHelper(helperPath, opts.python, args, env, opts.timeoutMs ?? 12000);
    if (!parsed) return { ok: false, found: false, reason: "helper_error", detail: error ?? undefined };
    const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
    const items: ReadWindowItem[] = rawItems
      .filter((it: any) => it && typeof it === "object" && typeof it.name === "string")
      .map((it: any) => ({ name: it.name, role: typeof it.role === "string" ? it.role : "" }))
      .slice(0, 500);
    return {
      ok: true,
      found: parsed.found === true,
      name: typeof parsed.name === "string" ? parsed.name : undefined,
      role: typeof parsed.role === "string" ? parsed.role : undefined,
      text: typeof parsed.text === "string" ? parsed.text : undefined,
      truncated: parsed.truncated === true,
      reason: typeof parsed.reason === "string" ? parsed.reason : undefined,
      items,
    };
  } catch (e) {
    return { ok: false, found: false, reason: "helper_error", detail: String((e as Error)?.message ?? e) };
  }
}

/**
 * AT-SPI görünür pencere başlıkları + aktif pencere başlığı.
 * Hata olursa null döner; çağıran bekleme kararını buna göre verir (zincir durmaz).
 */
export async function listAtspiWindows(opts: WindowListOptions = {}): Promise<WindowSnapshot | null> {
  const env = opts.env ?? process.env;
  const helperPath = opts.helperPath ?? join(HELPERS_DIR, "atspi_guide.py");
  if (!existsSync(helperPath)) return null;
  try {
    const { parsed } = await runAtspiHelper(helperPath, opts.python, ["--windows"], env, opts.timeoutMs ?? 3000);
    if (!parsed) return null;
    const titles = Array.isArray(parsed.windows)
      ? parsed.windows.filter((w: unknown): w is string => typeof w === "string")
      : [];
    const active = typeof parsed.active === "string" && parsed.active ? parsed.active : null;
    return { titles, active };
  } catch {
    return null;
  }
}

/**
 * /guide için ağaç kaynağı: testlerde YAREN_GUIDE_MOCK_JSON / YAREN_GUIDE_MOCK_FILE,
 * normalde AT-SPI yardımcısı. Hiçbir hata dışarı fırlamaz; bulunamazsa {found:false}.
 */
const GUIDE_ROOT_ROLES = new Set(["window", "frame", "dialog", "desktop frame", "application"]);

/** Cevap: tooBroad / noCoords işaretleri eklenir; overlay politikası bunları görmezden gelmez. */
export async function lookupGuide(query: string, opts: GuideLookupOptions = {}): Promise<GuideResult> {
  const env = opts.env ?? process.env;
  let nodes: GuideNode[] = [];
  if (env.YAREN_GUIDE_MOCK_JSON) {
    try {
      nodes = parseNodes(JSON.parse(env.YAREN_GUIDE_MOCK_JSON));
    } catch {
      nodes = [];
    }
  } else if (env.YAREN_GUIDE_MOCK_FILE) {
    try {
      nodes = parseNodes(JSON.parse(readFileSync(env.YAREN_GUIDE_MOCK_FILE, "utf8")));
    } catch {
      nodes = [];
    }
  } else {
    const loaded = await loadAtspiNodes(query, opts);
    nodes = loaded.nodes;
    if (loaded.error) console.log(`[guide] AT-SPI: ${loaded.error}`);
  }
  let target = findGuideTarget(nodes, query);
  if (!target.found) {
    // Salt metinler (label/static text/...) eşleşme sayılmaz. Koca bir pencere/panel eşleşiyorsa
    // yalnızca tooBroad uyarısı dön (overlay çizilmez); aksi halde bulunamadı.
    const broad = findBroadGuideTarget(nodes, query);
    if (!broad.found) return { found: false };
    const screen = await resolveScreenSize(opts);
    return isGuideTargetTooBroad(broad, screen) ? { ...broad, tooBroad: true } : { found: false };
  }
  const screen = await resolveScreenSize(opts);
  if (isGuideTargetTooBroad(target, screen)) return { ...target, tooBroad: true };
  const rootLike = GUIDE_ROOT_ROLES.has(normalizeGuideText(target.role));
  if (target.x === 0 && target.y === 0 && !rootLike) return { ...target, noCoords: true };
  return target;
}
