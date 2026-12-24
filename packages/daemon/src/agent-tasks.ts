/**
 * FAZ A — Agent Çekirdeği (yerel görev modeli, dry-run plan, onay, adımlar)
 * %100 yerel: bulut/Gemini/dış API çağrısı YOK. Kritik işlem (gönderme,
 * silme, takvim değiştirme) bu çekirdekte YOK; izin verilen adımlar
 * read / search / write_draft / open / plan_only ile sınırlıdır.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { audit } from "./audit";
import { resolveInWorktree } from "./proposals";
import { redact } from "./redact";
import { isDeniedPath } from "./security";

export const AGENT_TASK_STATUSES = ["plan", "waiting_confirm", "running", "paused", "done", "failed", "cancelled"] as const;
export type AgentTaskStatus = (typeof AGENT_TASK_STATUSES)[number];

export const AGENT_STEP_ACTIONS = ["read", "search", "write_draft", "open", "plan_only"] as const;
export type AgentStepAction = (typeof AGENT_STEP_ACTIONS)[number];

export const AGENT_STEP_STATUSES = ["pending", "running", "done", "failed", "needs_confirm"] as const;
export type AgentStepStatus = (typeof AGENT_STEP_STATUSES)[number];

export type AgentStep = {
  id: string;
  text: string;
  action: AgentStepAction;
  status: AgentStepStatus;
  /** read/open için worktree'ye göre yol; search için sorgu metni. */
  path?: string;
  query?: string;
  /** write_draft içeriği (yoksa adım metni kullanılır). */
  content?: string;
  target?: string;
  result?: string;
  error?: string;
};

export type AgentTask = {
  id: string;
  title: string;
  status: AgentTaskStatus;
  steps: AgentStep[];
  createdAt: number;
  updatedAt: number;
  session?: string | null;
  worktree?: string | null;
};

export type AgentStepInput = {
  text?: unknown;
  action?: unknown;
  path?: unknown;
  query?: unknown;
  content?: unknown;
  target?: unknown;
};

export type AgentResult<T> = ({ ok: true } & T) | { ok: false; error: string; code?: number };

type OpenResult = { ok: boolean; output?: string; error?: string };
type Opener = (absPath: string) => Promise<OpenResult>;

const STEP_MAX = 50;
const READ_LIMIT = 32 * 1024;
const SEARCH_LIMIT = 50;
const SEARCH_MAX_FILES = 4000;

/** Yerel `xdg-open` (testlerde YAREN_OPEN_BIN ile değiştirilebilir). İzin/onay olmadan çağrılmaz. */
async function defaultOpen(absPath: string): Promise<OpenResult> {
  const bin = process.env.YAREN_OPEN_BIN || "xdg-open";
  try {
    const proc = Bun.spawn([bin, absPath], { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
    const code = await Promise.race([proc.exited, Bun.sleep(2000).then(() => -1)]);
    if (code === 0 || code === -1) return { ok: true, output: `${bin} ${absPath}` };
    const err = await new Response(proc.stderr as ReadableStream).text().catch(() => "");
    return { ok: false, error: `${bin} çıkış kodu ${code}${err ? `: ${err.trim().slice(0, 200)}` : ""}` };
  } catch (e) {
    return { ok: false, error: `Açılamadı: ${(e as Error).message}` };
  }
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + "…" : s);
const cloneTask = (t: AgentTask): AgentTask => JSON.parse(JSON.stringify(t)) as AgentTask;

/** Metinden yerel yol/URL adayı çıkar (tırnaklı ifade veya dosya uzantılı/ slash'lı belirteç). */
function extractTarget(text: string): string | undefined {
  const quoted = text.match(/"([^"]{1,300})"|'([^']{1,300})'/);
  if (quoted) return (quoted[1] ?? quoted[2]).trim();
  const m = text.match(/(?:^|\s)((?:~|\.{0,2}\/)?[\w.-]+(?:\/[\w.-]+)+(?:\.[\w-]+)?|[\w.-]+\.[a-zA-Z0-9]{1,10})(?=$|[\s,;:!?)])/);
  return m?.[1];
}

/**
 * Deterministik yerel planlayıcı (model gerektirmez, dış istek yok).
 * Yalnızca güvenli adımlar üretir: read / search / write_draft / open / plan_only.
 */
export function planAgentSteps(text: string): AgentStep[] {
  const clean = text.trim().slice(0, 4000);
  const lower = clean.toLocaleLowerCase("tr");
  const target = extractTarget(clean);
  const mk = (action: AgentStepAction, stepText: string, extra: Partial<AgentStep> = {}): AgentStep => ({
    id: crypto.randomUUID(),
    text: stepText,
    action,
    status: "pending",
    ...extra,
  });
  if (/(^|\s)(aç|open)(\s|$)/i.test(lower)) {
    return [mk("open", clean || "Aç", { target, path: target })];
  }
  if (/(^|\s)(oku|incele|göster|read|cat)(\s|$)/i.test(lower)) {
    return [mk("read", clean || "Oku", { path: target })];
  }
  if (/(^|\s)(ara|bul|search|grep)(\s|$)/i.test(lower)) {
    const query = (target ?? clean.replace(/\b(ara|bul|search|grep|içinde|dosyalarında)\b/gi, " ").replace(/["']/g, "").replace(/\s+/g, " ").trim()).slice(0, 200);
    return [mk("search", clean || "Ara", { query: query || clean.slice(0, 200) })];
  }
  if (/(^|\s)(taslak|draft|yaz|yazdır)(\s|$)/i.test(lower)) {
    return [mk("write_draft", clean || "Taslak yaz", { content: clean })];
  }
  return [mk("plan_only", clean || "Plan")];
}

function normalizeStep(raw: AgentStepInput | string, index: number): AgentResult<{ step: AgentStep }> {
  const s: AgentStepInput = typeof raw === "string" ? { text: raw, action: "plan_only" } : raw;
  if (!s || typeof s !== "object") return { ok: false, error: `${index + 1}. adım geçersiz` };
  const action = (s.action === undefined ? "plan_only" : String(s.action)) as AgentStepAction;
  if (!(AGENT_STEP_ACTIONS as readonly string[]).includes(action)) {
    return { ok: false, error: `İzin verilmeyen eylem: ${String(s.action)} (izinli: ${AGENT_STEP_ACTIONS.join(", ")})` };
  }
  const str = (v: unknown, max = 4000) => (typeof v === "string" ? v.slice(0, max) : undefined);
  const step: AgentStep = {
    id: crypto.randomUUID(),
    text: (str(s.text) ?? "").trim() || action,
    action,
    status: "pending",
  };
  const path = str(s.path ?? s.target, 500);
  if (path) step.path = path;
  const query = str(s.query, 500);
  if (query) step.query = query;
  const content = str(s.content, 200_000);
  if (content !== undefined) step.content = content;
  const target = str(s.target, 500);
  if (target) step.target = target;
  return { ok: true, step };
}

function searchInTree(root: string, query: string): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const matches: string[] = [];
  const skipDirs = new Set([".git", "node_modules", ".yaren-drafts", "dist", ".cache"]);
  let visited = 0;
  const walk = (dir: string, depth: number) => {
    if (matches.length >= SEARCH_LIMIT || visited >= SEARCH_MAX_FILES || depth > 8) return;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (matches.length >= SEARCH_LIMIT || visited >= SEARCH_MAX_FILES) break;
      const abs = join(dir, name);
      if (isDeniedPath(abs)) continue;
      let st: ReturnType<typeof statSync>;
      try {
        st = statSync(abs);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (!skipDirs.has(name)) walk(abs, depth + 1);
        continue;
      }
      if (!st.isFile() || st.size > 1_000_000) continue;
      visited++;
      let buf: Buffer;
      try {
        buf = readFileSync(abs);
      } catch {
        continue;
      }
      if (buf.subarray(0, 4000).includes(0)) continue; // ikili dosya
      const rel = relative(root, abs);
      const lines = buf.toString("utf8").split("\n");
      for (let i = 0; i < lines.length && matches.length < SEARCH_LIMIT; i++) {
        if (lines[i].toLowerCase().includes(q)) matches.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 240)}`);
      }
    }
  };
  walk(root, 0);
  return matches;
}

/**
 * Ajan görev yöneticisi: görevler bellekte tutulur (FAZ A çekirdek).
 * Akış: plan (dry-run, yan etki YOK) → confirm → running → done/failed
 *        open adımı ilk seferde needs_confirm + waiting_confirm olur; ikinci onayla açılır.
 */
export class AgentTasks {
  private tasks = new Map<string, AgentTask>();
  private roots = new Map<string, string | null>();
  private confirmed = new Set<string>();
  private approvedSteps = new Set<string>();
  private active = new Set<string>();

  constructor(
    private broadcast: (ev: string, data: unknown) => void,
    private opener: Opener = defaultOpen,
    private log: typeof audit = audit,
  ) {}

  private emit(t: AgentTask) {
    this.broadcast("agent:task", { task: cloneTask(t) });
  }

  list(): AgentTask[] {
    return [...this.tasks.values()].sort((a, b) => b.createdAt - a.createdAt).map(cloneTask);
  }

  get(id: string): AgentTask | null {
    const t = this.tasks.get(id);
    return t ? cloneTask(t) : null;
  }

  create(o: { title?: string; text?: string; steps?: unknown; session?: string | null; worktree?: string | null }): AgentResult<{ task: AgentTask }> {
    const text = typeof o.text === "string" ? o.text.trim().slice(0, 4000) : "";
    const title = (typeof o.title === "string" && o.title.trim() ? o.title.trim() : text.split("\n")[0] || "Yeni görev").slice(0, 120);
    if (!title && !text && o.steps === undefined) return { ok: false, error: "title, text ya da steps gerekli" };

    let steps: AgentStep[];
    if (o.steps !== undefined) {
      if (!Array.isArray(o.steps) || o.steps.length === 0 || o.steps.length > STEP_MAX) {
        return { ok: false, error: `steps 1..${STEP_MAX} elemanlı dizi olmalı` };
      }
      steps = [];
      for (let i = 0; i < o.steps.length; i++) {
        const r = normalizeStep(o.steps[i] as AgentStepInput | string, i);
        if (!r.ok) return r;
        steps.push(r.step);
      }
    } else {
      if (!text) return { ok: false, error: "Plan için text gerekli" };
      steps = planAgentSteps(text);
    }

    let worktree: string | null = null;
    if (typeof o.worktree === "string" && o.worktree.trim()) {
      const abs = resolve(o.worktree.replace(/^~(?=\/|$)/, process.env.HOME ?? ""));
      if (isDeniedPath(abs)) return { ok: false, error: "Yasak çalışma dizini (varsayılan DENY)" };
      try {
        if (!statSync(abs).isDirectory()) return { ok: false, error: "worktree bir dizin değil" };
      } catch {
        return { ok: false, error: "worktree bulunamadı" };
      }
      worktree = abs;
    }

    const now = Date.now();
    const task: AgentTask = {
      id: crypto.randomUUID(),
      title,
      status: "plan",
      steps,
      createdAt: now,
      updatedAt: now,
      session: o.session ?? null,
      worktree,
    };
    this.tasks.set(task.id, task);
    this.roots.set(task.id, worktree);
    this.log({ model: null, action: "agent", command: title, result: `plan oluşturuldu (${steps.length} adım, dry-run — yan etki yok)`, session: o.session ?? null });
    this.emit(task);
    return { ok: true, task: cloneTask(task) };
  }

  /** Dry-run planı onayla / bekleyen adımı onayla / duraklatılmış görevi sürdür. */
  async confirm(id: string): Promise<AgentResult<{ task: AgentTask }>> {
    const t = this.tasks.get(id);
    if (!t) return { ok: false, error: "Görev yok", code: 404 };
    if (t.status === "done" || t.status === "failed" || t.status === "cancelled") {
      return { ok: false, error: "Görev sonlandı; yeniden onaylanamaz", code: 409 };
    }
    if (this.active.has(id) || t.status === "running") return { ok: false, error: "Görev zaten çalışıyor", code: 409 };

    if (t.status === "waiting_confirm") {
      for (const s of t.steps) {
        if (s.status === "needs_confirm") {
          this.approvedSteps.add(`${t.id}:${s.id}`);
          s.status = "pending";
        }
      }
      t.status = "running";
      this.log({ model: null, action: "agent", command: t.title, result: "bekleyen adım kullanıcı tarafından onaylandı", decision: "allow", session: t.session ?? null });
    } else if (t.status === "plan" || (t.status === "paused" && !this.confirmed.has(id))) {
      this.confirmed.add(id);
      t.status = "running";
      this.log({ model: null, action: "agent", command: t.title, result: "plan kullanıcı tarafından onaylandı — çalıştırılıyor", decision: "allow", session: t.session ?? null });
    } else if (t.status === "paused" && this.confirmed.has(id)) {
      t.status = "running";
    } else {
      return { ok: false, error: "Görev onay durumunda değil", code: 409 };
    }
    t.updatedAt = Date.now();
    this.emit(t);
    await this.run(id);
    return { ok: true, task: this.get(id)! };
  }

  async resume(id: string): Promise<AgentResult<{ task: AgentTask }>> {
    const t = this.tasks.get(id);
    if (!t) return { ok: false, error: "Görev yok", code: 404 };
    if (t.status !== "paused") return { ok: false, error: "Görev duraklatılmış değil", code: 409 };
    return this.confirm(id);
  }

  pause(id: string): AgentResult<{ task: AgentTask }> {
    const t = this.tasks.get(id);
    if (!t) return { ok: false, error: "Görev yok", code: 404 };
    if (t.status !== "running" && t.status !== "waiting_confirm") {
      return { ok: false, error: "Yalnızca çalışan ya da onay bekleyen görev duraklatılabilir", code: 409 };
    }
    t.status = "paused";
    t.updatedAt = Date.now();
    this.log({ model: null, action: "agent", command: t.title, result: "duraklatıldı", session: t.session ?? null });
    this.emit(t);
    return { ok: true, task: cloneTask(t) };
  }

  cancel(id: string): AgentResult<{ task: AgentTask }> {
    const t = this.tasks.get(id);
    if (!t) return { ok: false, error: "Görev yok", code: 404 };
    if (t.status === "done" || t.status === "failed" || t.status === "cancelled") {
      return { ok: false, error: "Görev zaten sonlandı", code: 409 };
    }
    t.status = "cancelled";
    t.updatedAt = Date.now();
    this.log({ model: null, action: "agent", command: t.title, result: "iptal edildi", decision: "deny", session: t.session ?? null });
    this.emit(t);
    return { ok: true, task: cloneTask(t) };
  }

  private async run(id: string) {
    const t = this.tasks.get(id);
    if (!t || this.active.has(id)) return;
    this.active.add(id);
    const root = this.roots.get(id) ?? null;
    try {
      for (const step of t.steps) {
        if (t.status !== "running") break;
        if (step.status === "done" || step.status === "failed") continue;
        if (step.action === "open" && !this.approvedSteps.has(`${t.id}:${step.id}`)) {
          step.status = "needs_confirm";
          t.status = "waiting_confirm";
          t.updatedAt = Date.now();
          this.log({ model: null, action: "agent", command: `${step.action}: ${step.text}`, result: "onay bekliyor (needs_confirm)", session: t.session ?? null });
          this.emit(t);
          return;
        }
        step.status = "running";
        t.updatedAt = Date.now();
        this.emit(t);
        try {
          const out = await this.execStep(t, step, root);
          step.result = clip(redact(out), 8000);
          step.error = undefined;
          step.status = "done";
          this.log({ model: null, action: "agent", command: `${step.action}: ${step.text}`, result: `adım tamamlandı${step.result ? `: ${step.result.slice(0, 120)}` : ""}`, session: t.session ?? null });
        } catch (e) {
          const msg = redact((e as Error).message || "adım hatası");
          step.error = msg;
          step.status = "failed";
          t.status = "failed";
          t.updatedAt = Date.now();
          this.log({ model: null, action: "agent", command: `${step.action}: ${step.text}`, result: `hata: ${msg}`, decision: "deny", session: t.session ?? null });
          this.emit(t);
          return;
        }
        t.updatedAt = Date.now();
        this.emit(t);
      }
      if (t.status !== "running") return;
      t.status = "done";
      t.updatedAt = Date.now();
      this.log({ model: null, action: "agent", command: t.title, result: `görev tamamlandı (${t.steps.length} adım)`, session: t.session ?? null });
      this.emit(t);
    } finally {
      this.active.delete(id);
    }
  }

  private async execStep(t: AgentTask, step: AgentStep, root: string | null): Promise<string> {
    if (step.action === "plan_only") return step.text;
    if (!root) throw new Error("Çalışma dizini (worktree) yok — dosya işlemi yapılmadı");
    if (step.action === "read") {
      const p = step.path ?? step.target;
      if (!p) throw new Error("read adımı için path gerekli");
      const r = resolveInWorktree(root, p);
      if (!r.ok) throw new Error(r.error);
      const st = statSync(r.abs);
      if (!st.isFile()) throw new Error(`Dosya değil: ${r.rel}`);
      const buf = readFileSync(r.abs);
      if (buf.subarray(0, 4000).includes(0)) throw new Error(`İkili dosya okunmadı: ${r.rel}`);
      const text = buf.toString("utf8");
      return `${r.rel} (${text.length} karakter)\n${clip(text, READ_LIMIT)}`;
    }
    if (step.action === "search") {
      const q = step.query ?? step.text;
      const hits = searchInTree(root, q);
      return hits.length ? hits.join("\n") : `Eşleşme yok: ${q}`;
    }
    if (step.action === "write_draft") {
      const content = redact(step.content ?? step.text);
      const rel = join(".yaren-drafts", `${t.id.slice(0, 8)}-${step.id.slice(0, 8)}.md`);
      const r = resolveInWorktree(root, rel);
      if (!r.ok) throw new Error(r.error);
      if (existsSync(r.abs)) throw new Error(`Taslak zaten var (üzerine yazılmaz): ${r.rel}`);
      mkdirSync(join(r.abs, ".."), { recursive: true });
      writeFileSync(r.abs, content, { encoding: "utf8", flag: "wx" });
      return `Taslak yazıldı: ${r.rel} (${content.length} karakter)`;
    }
    if (step.action === "open") {
      const p = step.path ?? step.target ?? extractTarget(step.text) ?? step.text;
      const r = resolveInWorktree(root, p);
      if (!r.ok) throw new Error(r.error);
      if (!existsSync(r.abs)) throw new Error(`Açılacak öğe yok: ${r.rel}`);
      const res = await this.opener(r.abs);
      if (!res.ok) throw new Error(res.error || "Açılamadı");
      return `Açıldı: ${r.rel}${res.output ? ` (${res.output})` : ""}`;
    }
    throw new Error(`Bilinmeyen adım: ${String(step.action)}`);
  }
}
