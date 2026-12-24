/**
 * İş akışı hafızası — başarılı run_task zincirlerini "tarif" olarak saklar ve tekrarlar.
 *
 * Kurallar:
 * - Kayıt yalnızca zincir BÜTÜN adımlarıyla başarıyla bittiğinde ve kullanıcı onaylarsa.
 * - Şifre alanı / sır içeren / tehlikeli etiketli (sil, kapat, gönder, satın al) zincir ASLA kaydedilmez.
 * - type metni PARAMETREDİR: kalıpta `{metin}` durur, gerçek metin diske YAZILMAZ.
 * - Eşleşme deterministik: Türkçe normalize + tam kalıp (baştan sona). Bulanık eşleşme yok;
 *   emin değilsek tarif kullanılmaz. Aynı kalıptan iki tarif varsa en son kullanılan alınır.
 * - `workflows.json` atomik yazılır (tmp + rename); bozuk dosya çökertmez, boş listeyle devam edilir.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { normalizeGuideText } from "./guide";
import { isDangerousPressLabel } from "./press";
import { redact } from "./redact";
import { taskStepLabel, type TaskStep } from "./task";

export const MAX_WORKFLOWS = 50;
export const WORKFLOW_PARAM_MAX = 120;

/** Kalıptaki parametre yer tutucuları: {metin}, {metin2}, ... */
const TOKEN_RE = /\{metin\d*\}/;

export type Workflow = {
  id: string;
  /** Normalize edilmiş, noktalamasız kalıp: "deneme alanina {metin} yaz ve yenile dugmesine bas" */
  key: string;
  /** Kullanıcının gördüğü okunur kalıp: "Deneme alanına {metin} yaz ve Yenile düğmesine bas" */
  sentence: string;
  /** Adımlar; type_element metinleri {metin} yer tutucusudur (gerçek metin saklanmaz). */
  steps: TaskStep[];
  params: string[];
  createdAt: number;
  lastUsedAt: number;
  runCount: number;
};

/* ------------------------------ normalize / kalıp ------------------------------ */

/** Eşleştirme anahtarı: küçük harf, Türkçe sadeleştirme, noktalama at, tek boşluk. */
export function workflowKey(text: string): string {
  return normalizeGuideText(String(text ?? "").replace(/[^\p{L}\p{N}\s]+/gu, " "));
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Kalıbı tam eşleşen regex'e çevirir. Parametre yoksa null (tarif değil). */
export function compileWorkflowKey(key: string): RegExp | null {
  const segs = key.split(/\{metin\d*\}/);
  if (segs.length < 2) return null;
  return new RegExp("^" + segs.map(escapeRe).join("(.+?)") + "$", "u");
}

/**
 * Kullanıcı cümlesi + adımlardan tarif kalıbı çıkarır.
 * type_element metinleri sırayla {metin}/{metin2}/… ile değiştirilir.
 * Metin cümle içinde bulunamazsa null (uydurma kalıp üretmeyiz).
 */
export function buildWorkflow(
  sentence: string,
  steps: TaskStep[],
): { key: string; sentence: string; steps: TaskStep[]; params: string[] } | null {
  const rawSentence = String(sentence ?? "").trim();
  if (!rawSentence || !Array.isArray(steps) || steps.length === 0) return null;

  let keyPart = workflowKey(rawSentence);
  let readable = rawSentence;
  const outSteps = steps.map((s) => ({ ...s }) as TaskStep);
  const params: string[] = [];
  let n = 0;

  for (const step of outSteps) {
    if (step.action !== "type_element") continue;
    n++;
    const name = n === 1 ? "metin" : `metin${n}`;
    const normText = workflowKey(step.text);
    if (!normText) return null;

    // Anahtar tarafı: boşluk sınırlı ilk geçişi yer tutucuyla değiştir
    const keyRe = new RegExp(`(^|\\s)${escapeRe(normText)}(?=\\s|$)`);
    const km = keyRe.exec(keyPart);
    if (!km) return null;
    keyPart = keyPart.slice(0, km.index) + km[1] + `{${name}}` + keyPart.slice(km.index + km[0].length);

    // Okunur taraf: özgün metnin ilk geçişi
    const at = readable.indexOf(step.text);
    if (at < 0) return null;
    readable = readable.slice(0, at) + `{${name}}` + readable.slice(at + step.text.length);

    params.push(name);
    (step as { text: string }).text = `{${name}}`;
  }

  if (!params.length) return null; // tarif = parametreli zincir
  if (!compileWorkflowKey(keyPart)) return null;
  return { key: keyPart, sentence: readable, steps: outSteps, params };
}

/**
 * Kayıt engeli: şifre/anahtar içeren, tehlikeli etiketli veya yıkıcı fiilli zincir kaydedilmez.
 * null → kaydedilebilir; aksi halde Türkçe sebep.
 */
export function workflowBlockReason(sentence: string, steps: TaskStep[]): string | null {
  const raw = String(sentence ?? "");
  if (redact(raw) !== raw) return "sır içeriyor";
  for (const step of steps) {
    const query = "query" in step ? step.query : step.title ?? "";
    if (redact(query) !== query) return "sır içeriyor";
    const q = normalizeGuideText(query);
    if (/sifre|parola|password|passwd/.test(q)) return "şifre alanı";
    if (step.action === "press_element" && isDangerousPressLabel(step.query)) return "tehlikeli etiket";
    if (step.action === "type_element") {
      if (redact(step.text) !== step.text) return "sır içeriyor";
      if (/^\{metin\d*\}$/.test(step.text)) continue;
      if (/(^|\s)(sifre|parola|password)(\s|$)/.test(normalizeGuideText(step.text))) return "şifre metni";
    }
  }
  const k = workflowKey(raw);
  if (/(^|\s)(sil|kaldir|kapat|gonder|sat|satin)(\s|$)/.test(k)) return "yıkıcı fiil";
  return null;
}

/* ------------------------------ depo ------------------------------ */

type FileShape = { version: 1; workflows: Workflow[] };

function asStep(raw: unknown): TaskStep | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.action === "read_window") {
    const title = typeof r.title === "string" ? r.title.trim().slice(0, 200) : "";
    return title ? { action: "read_window", title } : { action: "read_window" };
  }
  const q = typeof r.query === "string" ? r.query.trim() : "";
  if (!q) return null;
  if (r.action === "guide_element" || r.action === "press_element" || r.action === "read_element") {
    return { action: r.action, query: q.slice(0, 200) };
  }
  if (r.action === "type_element") {
    if (typeof r.text !== "string" || !r.text) return null;
    const base = { action: "type_element" as const, query: q.slice(0, 200), text: r.text.slice(0, 200) };
    return r.enter === true ? { ...base, enter: true } : base;
  }
  return null;
}

function asWorkflow(raw: unknown): Workflow | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !r.id) return null;
  if (typeof r.key !== "string" || !compileWorkflowKey(r.key)) return null;
  if (typeof r.sentence !== "string" || !r.sentence) return null;
  if (!Array.isArray(r.steps) || !r.steps.length) return null;
  const steps = r.steps.map(asStep);
  if (steps.some((s) => !s)) return null;
  const params = Array.isArray(r.params) ? r.params.filter((p): p is string => typeof p === "string") : [];
  const num = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  return {
    id: r.id,
    key: r.key,
    sentence: r.sentence.slice(0, 400),
    steps: steps as TaskStep[],
    params,
    createdAt: num(r.createdAt, Date.now()),
    lastUsedAt: num(r.lastUsedAt, num(r.createdAt, Date.now())),
    runCount: Math.max(0, Math.floor(num(r.runCount))),
  };
}

export class WorkflowStore {
  private items: Workflow[] = [];

  constructor(private path?: string) {
    this.load();
  }

  /** Bozuk/eksik dosya çökertmez: okunamayan tarif atlanır, liste boş kalabilir. */
  private load(): void {
    const p = this.path;
    if (!p || !existsSync(p)) return;
    try {
      const raw = JSON.parse(readFileSync(p, "utf8")) as Partial<FileShape>;
      const list = Array.isArray(raw?.workflows) ? raw!.workflows : [];
      this.items = list.map(asWorkflow).filter((w): w is Workflow => !!w).slice(0, MAX_WORKFLOWS);
    } catch {
      this.items = [];
    }
  }

  /** Atomik yazma: aynı dizine tmp dosya → rename. Hata yutulur (tarif kaybı sohbeti bozmaz). */
  private save(): void {
    const p = this.path;
    if (!p) return;
    const tmp = `${p}.tmp-${process.pid}-${Date.now()}`;
    try {
      mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
      writeFileSync(tmp, JSON.stringify({ version: 1, workflows: this.items } satisfies FileShape, null, 2), {
        encoding: "utf8",
        mode: 0o600,
      });
      renameSync(tmp, p);
    } catch {
      if (existsSync(tmp)) {
        try {
          unlinkSync(tmp);
        } catch { /* geçici dosya zaten silinmiş olabilir */ }
      }
    }
  }

  /** En son kullanılan önce. */
  list(): Workflow[] {
    return [...this.items].sort((a, b) => b.lastUsedAt - a.lastUsedAt);
  }

  get(id: string): Workflow | null {
    return this.items.find((w) => w.id === id) ?? null;
  }

  add(w: Workflow): Workflow {
    this.items.push(w);
    if (this.items.length > MAX_WORKFLOWS) this.items = this.list().slice(0, MAX_WORKFLOWS);
    this.save();
    return w;
  }

  remove(id: string): boolean {
    const i = this.items.findIndex((w) => w.id === id);
    if (i < 0) return false;
    this.items.splice(i, 1);
    this.save();
    return true;
  }

  touch(id: string, now = Date.now()): Workflow | null {
    const w = this.get(id);
    if (!w) return null;
    w.runCount += 1;
    w.lastUsedAt = now;
    this.save();
    return w;
  }
}

/* ------------------------------ eşleştirme ------------------------------ */

/**
 * workflowKey ile aynı normalize çıktıyı üretir, ama her normalize karakterin
 * özgün metindeki başlangıç indeksini de taşır: parametreler kullanıcının
 * yazdığı gerçek metinle (büyük/küçük harf, Türkçe karakter) geri döner.
 */
function normalizeWithMap(input: string): { key: string; map: number[] } {
  const s = String(input ?? "");
  let key = "";
  const map: number[] = [];
  let space = false;
  let idx = 0;
  for (const raw of s) {
    const start = idx;
    idx += raw.length;
    const c = raw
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
      .replace(/\p{M}/gu, "");
    const kept = Array.from(c).filter((ch) => /[\p{L}\p{N}]/u.test(ch));
    if (!kept.length) {
      space = true;
      continue;
    }
    if (space && key) {
      key += " ";
      map.push(start);
    }
    space = false;
    for (const ch of kept) {
      key += ch;
      map.push(start);
    }
  }
  return { key, map };
}

export type WorkflowMatch = { workflow: Workflow; steps: TaskStep[] };

/** Yakalanan parametreleri adımlara yerleştirir ({metin} → "köpekler"). */
export function applyWorkflowParams(w: Workflow, values: string[]): TaskStep[] {
  const map = new Map<string, string>();
  w.params.forEach((p, i) => {
    if (values[i] !== undefined) map.set(`{${p}}`, values[i]);
  });
  return w.steps.map((s) => {
    if (s.action !== "type_element") return { ...s } as TaskStep;
    const v = map.get(s.text);
    return (v === undefined ? { ...s } : { ...s, text: v }) as TaskStep;
  });
}

/**
 * Cümleyi tariflere karşı dener. Yalnızca TAM kalıp eşleşmesi kabul edilir (bulanık yok).
 * Birden çok eşleşme varsa en son kullanılan tarif kazanır.
 */
export function matchWorkflow(text: string, workflows: Workflow[]): WorkflowMatch | null {
  const original = String(text ?? "");
  const { key, map } = normalizeWithMap(original);
  if (!key) return null;
  const hits: { w: Workflow; values: string[] }[] = [];
  for (const w of workflows) {
    const re = compileWorkflowKey(w.key);
    if (!re) continue;
    const m = re.exec(key);
    if (!m) continue;
    const segs = w.key.split(/\{metin\d*\}/);
    const values: string[] = [];
    let pos = segs[0].length;
    for (let i = 1; i < m.length; i++) {
      const end = pos + m[i].length;
      const a = map[pos];
      const b = map[end - 1];
      const v = a === undefined || b === undefined ? m[i].trim() : original.slice(a, b + 1).trim();
      values.push(v);
      pos = end + segs[i].length;
    }
    if (values.some((v) => !v || v.length > WORKFLOW_PARAM_MAX || TOKEN_RE.test(v))) continue;
    hits.push({ w, values });
  }
  if (!hits.length) return null;
  hits.sort((a, b) => b.w.lastUsedAt - a.w.lastUsedAt || b.w.createdAt - a.w.createdAt);
  const best = hits[0];
  return { workflow: best.w, steps: applyWorkflowParams(best.w, best.values) };
}

/* ------------------------------ oturum akışı ------------------------------ */

export type WorkflowIO = { step: (text: string, kind?: string) => void; speak?: (text: string) => void };

export const LEARN_QUESTION = "Bu işi öğreneyim mi abi? Bir daha istersen aynısını yaparım.";
export const RECIPE_FAILED = "Tarif tutmadı abi";

const APPROVE = new Set(["ogren", "evet", "tamam", "olur", "onayla", "onay", "yes", "ok", "okay", "yap"]);
const DECLINE = new Set(["yok", "gerek yok", "hayir", "iptal", "vazgec", "no", "cancel"]);

function tokens(text: string): string[] {
  const k = workflowKey(text);
  return k ? k.split(" ").filter(Boolean) : [];
}

/** "öğren / evet" onayı; "yok / gerek yok" iptal. Belirsizse null. */
export function classifyLearnReply(text: string): "approve" | "decline" | null {
  const raw = workflowKey(text);
  if (!raw) return null;
  if (DECLINE.has(raw)) return "decline";
  const t = tokens(text);
  if (t.length === 0) return null;
  if (t.some((x) => DECLINE.has(x))) return "decline";
  if (t.some((x) => APPROVE.has(x))) return "approve";
  return null;
}

/** "şunu unut: Deneme alanına ..." → silinmek istenen tarif metni. */
export function extractForgetTarget(text: string): string | null {
  const raw = String(text ?? "").trim();
  if (!raw || raw.startsWith("/")) return null;
  const m = /^(?:abi\s+)?(?:şunu\s+|sunu\s+|bunu\s+)?unut\s*:?\s*(.+)$/iu.exec(raw);
  if (!m) return null;
  const target = m[1].trim().replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, "").trim();
  return target || null;
}

/** "neler öğrendin" / "ne öğrendin" / "tarifleri say" listesi istenir mi? */
export function isListWorkflowsIntent(text: string): boolean {
  const k = workflowKey(text);
  if (!k) return false;
  if (/^(neler|ne)\s+ogrendin$/.test(k)) return true;
  return /(tarif|is akis|workflow)/.test(k) && /(listele|say|goster)/.test(k);
}

export type WorkflowServiceOptions = { now?: () => Date; newId?: () => string };

export class WorkflowService {
  private pendingLearn = new Map<string, { sentence: string; steps: TaskStep[] }>();
  private pendingForget = new Map<string, string>(); // session → workflow id
  private active = new Map<string, { sentence: string; steps: TaskStep[]; workflowId: string | null }>();

  constructor(private store: WorkflowStore, private opts: WorkflowServiceOptions = {}) {}

  private now(): number {
    return (this.opts.now?.() ?? new Date()).getTime();
  }

  private newId(): string {
    return this.opts.newId?.() ?? crypto.randomUUID();
  }

  list(): Workflow[] {
    return this.store.list();
  }

  /** Elle silme (DELETE /workflows/:id): bekleyen unutma onayı aynı tarife bakıyorsa düşürülür. */
  remove(id: string): boolean {
    const ok = this.store.remove(id);
    if (ok) {
      for (const [session, pendingId] of this.pendingForget) {
        if (pendingId === id) this.pendingForget.delete(session);
      }
    }
    return ok;
  }

  /**
   * Zincir başarıyla bitince çağrılır. Kaydedilemeyecek zincirde SORU SORULMAZ.
   * Aynı kalıp zaten varsa soru sorulmadan kullanım sayacı artırılır (tekrar öğrenmeyiz).
   */
  offerLearn(session: string | null, sentence: string, steps: TaskStep[], io: WorkflowIO): boolean {
    const s = session ?? "";
    this.pendingLearn.delete(s);
    this.pendingForget.delete(s);
    const built = buildWorkflow(sentence, steps);
    if (!built) return false;
    if (workflowBlockReason(sentence, steps)) return false; // asla sorma, asla kaydetme (özgün adımlarla: gerçek metin de kontrol edilir)
    const existing = this.store.list().find((w) => w.key === built.key);
    if (existing) {
      this.store.touch(existing.id, this.now());
      return false;
    }
    this.pendingLearn.set(s, { sentence, steps });
    io.step(LEARN_QUESTION, "confirm");
    io.speak?.(LEARN_QUESTION);
    return true;
  }

  /** Bekleyen öğrenme/unutma onayı. İşlenmezse null (normal akış sürer). */
  async reply(session: string | null, text: string, io: WorkflowIO): Promise<string | null> {
    const s = session ?? "";
    const learn = this.pendingLearn.get(s);
    if (learn) {
      const verdict = classifyLearnReply(text);
      if (!verdict) return null;
      this.pendingLearn.delete(s);
      if (verdict === "decline") {
        io.step("Tamam abi, öğrenmedim.", "info");
        io.speak?.("Tamam abi, öğrenmedim.");
        return "declined";
      }
      const built = buildWorkflow(learn.sentence, learn.steps);
      const reason = built ? workflowBlockReason(learn.sentence, learn.steps) : "kalıp çıkarılamadı";
      if (!built || reason) {
        const msg = `Bunu öğrenemem abi: ${reason}.`;
        io.step(msg, "deny");
        io.speak?.(msg);
        return "declined";
      }
      const w: Workflow = {
        id: this.newId(),
        key: built.key,
        sentence: built.sentence,
        steps: built.steps,
        params: built.params,
        createdAt: this.now(),
        lastUsedAt: this.now(),
        runCount: 0,
      };
      this.store.add(w);
      const msg = `Öğrendim abi: ${w.sentence}`;
      io.step(msg, "action");
      io.speak?.(msg);
      return "learned";
    }

    const forgetId = this.pendingForget.get(s);
    if (forgetId) {
      const verdict = classifyLearnReply(text);
      if (!verdict) return null;
      this.pendingForget.delete(s);
      if (verdict === "decline") {
        io.step("Tamam abi, silmedim.", "info");
        io.speak?.("Tamam abi, silmedim.");
        return "cancelled";
      }
      const w = this.store.get(forgetId);
      const ok = w ? this.store.remove(w.id) : false;
      const msg = ok && w ? `Unuttum abi: ${w.sentence}` : "Öyle bir tarif bilmiyorum abi.";
      io.step(msg, ok ? "action" : "deny");
      io.speak?.(msg);
      return ok ? "forgotten" : "cancelled";
    }
    return null;
  }

  /** "şunu unut: ..." → eşleşen tarifi onayla birlikte silmeye hazırlar. */
  requestForget(session: string | null, text: string, io: WorkflowIO): boolean {
    const target = extractForgetTarget(text);
    if (!target) return false;
    const s = session ?? "";
    this.pendingLearn.delete(s);
    this.pendingForget.delete(s);
    const list = this.store.list();
    const targetKey = workflowKey(target);
    const hit =
      list.find((w) => w.key === targetKey || workflowKey(w.sentence) === targetKey) ??
      matchWorkflow(target, list)?.workflow ??
      null;
    if (!hit) {
      const msg = "Öyle bir tarif bilmiyorum abi.";
      io.step(msg, "deny");
      io.speak?.(msg);
      return true;
    }
    this.pendingForget.set(s, hit.id);
    const msg = `Şunu unutayım mı abi: ${hit.sentence}`;
    io.step(msg, "confirm");
    io.speak?.(msg);
    return true;
  }

  /** "neler öğrendin" / "tarifleri say" → öğrenilen tariflerin listesi. */
  listIntent(_session: string | null, text: string, io: WorkflowIO): boolean {
    if (!isListWorkflowsIntent(text)) return false;
    const list = this.store.list();
    const msg = list.length
      ? `Öğrendiğim tarifler:\n${list.map((w, i) => `${i + 1}) ${w.sentence}`).join("\n")}`
      : "Henüz bir tarif öğrenmedim abi.";
    io.step(msg, "info");
    io.speak?.(msg);
    return true;
  }

  /** Cümle kayıtlı bir tarifin tam kalıbına uyuyorsa eşleşmeyi döndürür (bulanık eşleşme yok). */
  match(text: string): WorkflowMatch | null {
    return matchWorkflow(text, this.store.list());
  }

  /** Başlatılan zinciri izlemeye al: bitince öğrenme teklifi / kullanım sayacı için. */
  trackTask(session: string | null, sentence: string, steps: TaskStep[], workflowId: string | null = null): void {
    this.active.set(session ?? "", { sentence, steps, workflowId });
  }

  /**
   * Zincir sonuçlandığında çağrılır (awaiting: zincir hâlâ sürüyor, dokunma yok).
   * Başarıyla biten yeni zincir öğrenme teklif eder; tariften çalışıp başarısız olan
   * zincir "Tarif tutmadı abi" der.
   */
  finishTask(session: string | null, outcome: "completed" | "awaiting" | "failed" | "cancelled", io: WorkflowIO): void {
    const s = session ?? "";
    const active = this.active.get(s);
    if (!active || outcome === "awaiting") return;
    this.active.delete(s);
    if (outcome === "completed") {
      if (active.workflowId) {
        this.store.touch(active.workflowId, this.now());
        return;
      }
      this.offerLearn(s, active.sentence, active.steps, io);
      return;
    }
    if (outcome === "failed" && active.workflowId) {
      io.step(RECIPE_FAILED, "deny");
      io.speak?.(RECIPE_FAILED);
    }
  }
}

