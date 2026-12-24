/**
 * FAZ B — Sabah brifingi (100% yerel, bulut yok).
 *
 * - Açılışta veya 08:00'de günde EN FAZLA BİR KEZ çalışır (hangisi önce gelirse).
 * - İçerik: bugünün görevleri + yarım kalanlar + onay bekleyenler.
 * - En fazla 5 madde, kısa cümleler. Boşken de hata vermez.
 * - Günde en fazla 3 proaktif mesaj (SSE `briefing` olayı) yayınlanır; sayaç diske yazılır.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { redact } from "./redact";

export const MAX_BRIEFING_ITEMS = 5;
export const MAX_PROACTIVE_PER_DAY = 3;
export const BRIEFING_HOUR = 8;

export type BriefingTask = {
  id?: number | string;
  title: string;
  state?: string; // active | paused | interrupted | completed
  created_at?: number;
  updated_at?: number;
};

export type BriefingAgentTask = {
  id: string;
  title: string;
  status: string; // plan | waiting_confirm | running | paused | done | failed | cancelled
  steps?: { status?: string }[];
  createdAt?: number;
};

export type BriefingCounts = {
  todayTasks: number;
  unfinished: number;
  pendingApprovals: number;
  pendingAgentTasks: number;
  runningAgentTasks: number;
};

export type BriefingData = {
  date: string; // YYYY-MM-DD (yerel gün)
  items: string[]; // en fazla 5 kısa madde
  message: string;
  generatedAt: number;
  counts: BriefingCounts;
  proactiveToday: number;
  maxProactive: number;
};

export type BriefingInput = {
  tasks?: BriefingTask[];
  agentTasks?: BriefingAgentTask[];
  /** Bekleyen izin kartları (Agent görevleri hariç; onlar agentTasks'tan sayılır). */
  pendingApprovals?: number;
};

export type BriefingDeps = {
  getTasks?: () => BriefingTask[];
  getAgentTasks?: () => BriefingAgentTask[];
  getPendingApprovals?: () => number;
};

type BriefingState = {
  lastRunDate: string | null;
  proactiveDate: string | null;
  proactiveCount: number;
};

const pad = (n: number) => String(n).padStart(2, "0");
export function localDayKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

function cleanTitle(title: string): string {
  return clip(redact(String(title ?? "").replace(/\s+/g, " ").trim()), 70);
}

/**
 * Saf brifing üretici. Boş/eksik veriyle de çalışır; hata fırlatmaz.
 * Toplam madde sayısı her zaman <= 5'tir.
 */
export function buildBriefing(input: BriefingInput = {}, now: Date = new Date()): Omit<BriefingData, "proactiveToday" | "maxProactive"> {
  const tasks = (Array.isArray(input.tasks) ? input.tasks : []).filter(
    (t): t is BriefingTask => !!t && typeof t === "object" && typeof t.title === "string" && t.title.trim().length > 0,
  );
  const agents = (Array.isArray(input.agentTasks) ? input.agentTasks : []).filter(
    (t): t is BriefingAgentTask => !!t && typeof t === "object" && typeof t.title === "string" && t.title.trim().length > 0 && typeof t.status === "string",
  );

  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dayEnd = dayStart + 24 * 60 * 60 * 1000;
  const inToday = (ts: unknown) => typeof ts === "number" && Number.isFinite(ts) && ts >= dayStart && ts < dayEnd;
  const openTasks = tasks.filter((t) => t.state !== "completed");
  // Zaman damgası olmayan görev bugünkü sayılır (boş/tutarsız veride de mantıklı davranış).
  const todayTasks = openTasks.filter((t) => (t.created_at === undefined && t.updated_at === undefined ? true : inToday(t.created_at) || inToday(t.updated_at)));
  const unfinished = tasks.filter((t) => t.state === "paused" || t.state === "interrupted");
  const pendingAgentTasks = agents.filter((t) => t.status === "plan" || t.status === "waiting_confirm");
  const runningAgentTasks = agents.filter((t) => t.status === "running");
  const pendingApprovals = Math.max(0, Math.floor(Number(input.pendingApprovals) || 0)) + pendingAgentTasks.length;

  const items: string[] = [];
  const push = (s: string) => {
    const text = clip(redact(String(s ?? "").replace(/\s+/g, " ").trim()), 160);
    if (!text || items.length >= MAX_BRIEFING_ITEMS || items.includes(text)) return;
    items.push(text);
  };

  if (todayTasks.length > 0) {
    const unf = unfinished.length;
    push(`Abi bugün ${todayTasks.length} işin var${unf > 0 ? `, ${unf === 1 ? "biri" : `${unf} tanesi`} yarım kalmış` : ""}.`);
  } else if (unfinished.length > 0) {
    push(`Abi yarım kalan ${unfinished.length} iş var.`);
  }
  if (pendingApprovals > 0) push(`Onay bekleyen ${pendingApprovals} iş var.`);

  // Kalan maddeler kategoriye göre sırayla karıştırılır: her kategoriden en az bir başlık görünür (toplam <= 5).
  const buckets: string[][] = [
    unfinished.map((t) => `Yarım kalan: ${cleanTitle(t.title)}.`),
    pendingAgentTasks.map((t) => `Onay bekliyor: ${cleanTitle(t.title)}.`),
    todayTasks.map((t) => `Bugün: ${cleanTitle(t.title)}.`),
    runningAgentTasks.map((t) => `Çalışıyor: ${cleanTitle(t.title)}.`),
  ];
  for (let i = 0; items.length < MAX_BRIEFING_ITEMS && i < 100; i++) {
    let any = false;
    for (const bucket of buckets) {
      if (bucket[i]) {
        any = true;
        push(bucket[i]);
        if (items.length >= MAX_BRIEFING_ITEMS) break;
      }
    }
    if (!any) break;
  }
  if (items.length === 0) push("Abi bugün planlı iş yok, her şey temiz.");

  return {
    date: localDayKey(now),
    items: items.slice(0, MAX_BRIEFING_ITEMS),
    message: items.join(" "),
    generatedAt: now.getTime(),
    counts: {
      todayTasks: todayTasks.length,
      unfinished: unfinished.length,
      pendingApprovals,
      pendingAgentTasks: pendingAgentTasks.length,
      runningAgentTasks: runningAgentTasks.length,
    },
  };
}

export type BriefingOptions = {
  /** Durum dosyası (tercihen DATA_DIR/briefing.json). Verilmezse yalnızca bellekte tutulur. */
  statePath?: string;
  now?: () => Date;
  maxProactive?: number;
  broadcast?: (ev: string, data: unknown) => void;
};

export class BriefingService {
  private state: BriefingState = { lastRunDate: null, proactiveDate: null, proactiveCount: 0 };
  private timer: ReturnType<typeof setTimeout> | null = null;
  private started = false;
  private now: () => Date;
  private maxProactive: number;
  private broadcast?: (ev: string, data: unknown) => void;

  constructor(private deps: BriefingDeps = {}, private opts: BriefingOptions = {}) {
    this.now = opts.now ?? (() => new Date());
    this.maxProactive = Math.max(1, Math.floor(Number(opts.maxProactive) || MAX_PROACTIVE_PER_DAY));
    this.broadcast = opts.broadcast;
    this.loadState();
  }

  /** Durum dosyasından güvenli okuma; dosya yoksa/bozuksa sessizce varsayılan. */
  private loadState() {
    const p = this.opts.statePath;
    if (!p || !existsSync(p)) return;
    try {
      const raw = JSON.parse(readFileSync(p, "utf8")) as Partial<BriefingState>;
      if (raw && typeof raw === "object") {
        this.state = {
          lastRunDate: typeof raw.lastRunDate === "string" ? raw.lastRunDate : null,
          proactiveDate: typeof raw.proactiveDate === "string" ? raw.proactiveDate : null,
          proactiveCount: typeof raw.proactiveCount === "number" && Number.isFinite(raw.proactiveCount) ? Math.max(0, Math.floor(raw.proactiveCount)) : 0,
        };
      }
    } catch {
      // bozuk durum dosyası brifingi asla çökertmez
    }
  }

  private saveState() {
    const p = this.opts.statePath;
    if (!p) return;
    try {
      mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
      writeFileSync(p, JSON.stringify(this.state), { encoding: "utf8", mode: 0o600 });
    } catch {
      // disk hatası brifingi engellemez
    }
  }

  private proactiveToday(date: string): number {
    return this.state.proactiveDate === date ? this.state.proactiveCount : 0;
  }

  private inputs(): BriefingInput {
    let tasks: BriefingTask[] = [];
    let agentTasks: BriefingAgentTask[] = [];
    let pendingApprovals = 0;
    try {
      tasks = this.deps.getTasks?.() ?? [];
    } catch {
      tasks = [];
    }
    try {
      agentTasks = this.deps.getAgentTasks?.() ?? [];
    } catch {
      agentTasks = [];
    }
    try {
      pendingApprovals = Number(this.deps.getPendingApprovals?.() ?? 0);
      if (!Number.isFinite(pendingApprovals)) pendingApprovals = 0;
    } catch {
      pendingApprovals = 0;
    }
    return { tasks, agentTasks, pendingApprovals };
  }

  /** Anlık brifing (yan etki yok, proaktif mesaj göndermez; GET /agent/briefing). */
  get(): BriefingData {
    const now = this.now();
    const date = localDayKey(now);
    const built = buildBriefing(this.inputs(), now);
    return {
      ...built,
      proactiveToday: this.proactiveToday(date),
      maxProactive: this.maxProactive,
    };
  }

  /** Proaktif mesaj yayını — günde en fazla `maxProactive` (varsayılan 3). Sınır aşılırsa false. */
  notifyProactive(text: string): boolean {
    const msg = clip(String(text ?? "").replace(/\s+/g, " ").trim(), 600);
    if (!msg) return false;
    const date = localDayKey(this.now());
    const used = this.proactiveToday(date);
    if (used >= this.maxProactive) return false;
    this.state.proactiveDate = date;
    this.state.proactiveCount = used + 1;
    this.saveState();
    try {
      this.broadcast?.("briefing", { message: msg, text: msg, at: Date.now(), date, proactiveToday: this.state.proactiveCount, maxProactive: this.maxProactive });
    } catch {
      // yayın hatası brifingi engellemez
    }
    return true;
  }

  /**
   * Günlük çalıştırma: bugün henüz çalışmadıysa brifingi üretir ve 1 proaktif mesaj yayınlar.
   * Aynı gün ikinci çağrı yeni mesaj üretmez/yayınlamaz (günde 1 kez).
   */
  runIfNeeded(): BriefingData {
    const now = this.now();
    const today = localDayKey(now);
    if (this.state.lastRunDate === today) return this.get();
    const data = this.get();
    this.state.lastRunDate = today;
    this.saveState();
    if (data.message) this.notifyProactive(data.message);
    return this.get();
  }

  /** 08:00 zamanlayıcısı (veya açılış). Hata olsa bile sessiz kalır; daemon çalışmaya devam eder. */
  start() {
    if (this.started) return;
    this.started = true;
    try {
      this.runIfNeeded(); // açılışta 1 kez (bugün çalışılmadıysa)
    } catch (e) { console.warn(`[briefing] açılış brifingi çalıştırılamadı: ${(e as Error).message}`); }
    this.scheduleNext();
  }

  stop() {
    this.started = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private scheduleNext() {
    if (!this.started) return;
    const now = this.now();
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), BRIEFING_HOUR, 0, 0, 0);
    if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
    const ms = Math.max(1000, next.getTime() - now.getTime());
    try {
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        this.timer = null;
        try {
          this.runIfNeeded();
        } catch (e) { console.warn(`[briefing] zamanlanmış brifing çalıştırılamadı: ${(e as Error).message}`); }
        this.scheduleNext();
      }, ms);
      (this.timer as unknown as { unref?: () => void }).unref?.();
    } catch (e) { console.warn(`[briefing] sonraki çalıştırma zamanlanamadı: ${(e as Error).message}`); }
  }
}
