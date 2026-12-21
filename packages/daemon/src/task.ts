/**
 * run_task — ekrandaki guide_element / press_element / type_element adımlarını
 * sırayla çalıştıran görev zinciri.
 *
 * - En fazla 5 adım.
 * - Başlamadan plan söylenir: "2 adım abi: 1) ... 2) ...".
 * - press/type adımları mevcut onay akışını kullanır; onay beklenirken zincir durur.
 * - Bir adım bulunamadı / basılamıyor / yazılamıyor diye başarısız olursa zincir durur,
 *   hangi adımda neden durduğu söylenir; sonraki adımlara geçilmez.
 * - Onaylı press/type adımından sonra sıradaki adım varsa kısa yerleşme beklemesi yapılır
 *   (pencere listesi iki yoklamada aynı olana kadar, en fazla 3 sn). Tek adımda bekleme yok.
 * - "dur" / "iptal" / Esc (veya /task/cancel) bekleyen onayı ve zinciri iptal eder:
 *   "Durdurdum abi."
 * - Şifre alanlarına asla dokunulmaz (PressService/TypeService kuralları aynen geçerli).
 */
import { normalizeGuideText, type GuideResult } from "./guide";
import type { PressReplyOutcome, PressServiceLike } from "./press";
import type { ReadServiceLike } from "./read";
import { WINDOW_WAIT_NOTICE, waitForSettle, type SettleConfig } from "./settle";
import type { TypeReplyOutcome, TypeServiceLike } from "./type";

export const MAX_TASK_STEPS = 5;
export const TASK_STOP_MESSAGE = "Durdurdum abi.";

export type TaskStep =
  | { action: "guide_element"; query: string }
  | { action: "press_element"; query: string }
  | { action: "type_element"; query: string; text: string; enter?: boolean }
  | { action: "read_element"; query: string }
  | { action: "read_window"; title?: string };

export type TaskIO = {
  session: string | null;
  step?: (text: string, kind?: string, session?: string | null) => void;
  speak?: (text: string) => void;
};

export type TaskOutcome = {
  outcome: "completed" | "awaiting" | "failed" | "cancelled";
  message: string;
};

export type TaskStartOptions = {
  /** Plan satırının başına eklenir (ör. öğrenilen tarif: "Bunu biliyorum abi."). */
  planPrefix?: string;
};

export type TaskServiceLike = {
  start(steps: TaskStep[], io: TaskIO, opts?: TaskStartOptions): Promise<TaskOutcome>;
  reply(session: string | null, text: string, io?: TaskIO): Promise<TaskOutcome | null>;
  cancel(session: string | null, io?: TaskIO): boolean;
  pendingCount(): number;
};

type CancellablePress = PressServiceLike & { cancel?: (session: string | null) => boolean };
type CancellableType = TypeServiceLike & { cancel?: (session: string | null) => boolean };

export type TaskServiceDeps = {
  guide: (query: string) => Promise<{ result: GuideResult; speech: string }>;
  press?: CancellablePress;
  type?: CancellableType;
  read?: ReadServiceLike;
  /** Adım arası yerleşme beklemesi; probe yoksa bekleme yapılmaz. */
  settle?: SettleConfig;
};

const str = (v: unknown, max = 200): string | null =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;

export function validateTaskStep(raw: unknown): TaskStep | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.action === "guide_element" || r.action === "press_element" || r.action === "read_element") {
    const query = str(r.query);
    return query ? { action: r.action, query } : null;
  }
  if (r.action === "read_window") {
    if (r.title === undefined || r.title === null) return { action: "read_window" };
    if (typeof r.title !== "string") return null;
    const title = r.title.trim().slice(0, 200);
    return title ? { action: "read_window", title } : { action: "read_window" };
  }
  if (r.action === "type_element") {
    const query = str(r.query);
    if (!query) return null;
    if (typeof r.text !== "string" || r.text.length === 0 || r.text.length > 5000) return null;
    const base = { action: "type_element" as const, query, text: r.text };
    return r.enter === true ? { ...base, enter: true } : base;
  }
  return null;
}

export function validateTaskSteps(raw: unknown): TaskStep[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_TASK_STEPS) return null;
  const steps: TaskStep[] = [];
  for (const item of raw) {
    const step = validateTaskStep(item);
    if (!step) return null;
    steps.push(step);
  }
  return steps;
}

export function taskStepLabel(step: TaskStep): string {
  if (step.action === "guide_element") return `${step.query} nerede`;
  if (step.action === "press_element") return `${step.query} düğmesine bas`;
  if (step.action === "read_element") return `${step.query} oku`;
  if (step.action === "read_window") return step.title ? `${step.title} penceresini oku` : "bu pencereyi oku";
  return `${step.query} alanına ${JSON.stringify(step.text)} yaz${step.enter ? " ve Enter'a bas" : ""}`;
}

export function taskPlanMessage(steps: TaskStep[]): string {
  const plan = steps.map((s, i) => `${i + 1}) ${taskStepLabel(s)}`).join(" ");
  return `${steps.length} adım abi: ${plan}`;
}

/** Zincir durdurma komutu: "dur", "iptal", "Esc" (küçük/büyük harf ve noktalama duyarsız). */
export function isTaskStopCommand(text: string): boolean {
  const norm = normalizeGuideText(String(text ?? "").replace(/[^\p{L}\p{N}\s]+/gu, " "));
  return ["dur", "durdur", "iptal", "esc", "escape"].includes(norm);
}

type Waiting = { kind: "press" | "type"; stepIndex: number };

type ActiveTask = {
  session: string | null;
  steps: TaskStep[];
  next: number;
  waiting: Waiting | null;
  /** Yerleşme beklemesi sürerken iptali anında iletir (dur/iptal/Esc). */
  abort: AbortController | null;
};

export class TaskService implements TaskServiceLike {
  constructor(private deps: TaskServiceDeps) {}

  private active: ActiveTask[] = [];

  pendingCount(): number {
    return this.active.length;
  }

  private find(session: string | null): ActiveTask | undefined {
    if (session !== null) {
      for (let i = this.active.length - 1; i >= 0; i--) {
        if (this.active[i].session === session) return this.active[i];
      }
      return undefined;
    }
    return this.active[this.active.length - 1];
  }

  private remove(task: ActiveTask): void {
    const idx = this.active.indexOf(task);
    if (idx >= 0) this.active.splice(idx, 1);
  }

  private emit(io: TaskIO, text: string, kind: string, session: string | null | undefined): void {
    io.step?.(text, kind, session ?? io.session);
    io.speak?.(text);
  }

  private clearForSession(session: string | null): void {
    for (let i = this.active.length - 1; i >= 0; i--) {
      if (session === null || this.active[i].session === session) {
        this.active[i].abort?.abort();
        this.active.splice(i, 1);
      }
    }
    this.deps.press?.cancel?.(session);
    this.deps.type?.cancel?.(session);
  }

  async start(steps: TaskStep[], io: TaskIO, opts: TaskStartOptions = {}): Promise<TaskOutcome> {
    const valid = validateTaskSteps(steps);
    if (!valid) {
      const tooMany = Array.isArray(steps) && steps.length > MAX_TASK_STEPS;
      const msg = tooMany ? `En fazla ${MAX_TASK_STEPS} adım olabilir abi.` : "Geçersiz görev zinciri abi.";
      this.emit(io, msg, "deny", io.session);
      return { outcome: "failed", message: msg };
    }
    this.clearForSession(io.session);
    const task: ActiveTask = { session: io.session, steps: valid, next: 0, waiting: null, abort: null };
    this.active.push(task);
    const plan = taskPlanMessage(valid);
    this.emit(io, opts.planPrefix ? `${opts.planPrefix} ${plan}` : plan, "info", task.session);
    return this.advance(task, io);
  }

  private async advance(task: ActiveTask, io: TaskIO): Promise<TaskOutcome> {
    while (true) {
      if (!this.active.includes(task)) return { outcome: "cancelled", message: TASK_STOP_MESSAGE };
      const index = task.next;
      if (index >= task.steps.length) {
        this.remove(task);
        return { outcome: "completed", message: `${task.steps.length}. adım tamam abi` };
      }
      const step = task.steps[index];

      if (step.action === "guide_element") {
        let result: GuideResult;
        let speech: string;
        try {
          const r = await this.deps.guide(step.query);
          result = r.result;
          speech = r.speech;
        } catch {
          result = { found: false };
          speech = "Bulamadım abi.";
        }
        if (!this.active.includes(task)) return { outcome: "cancelled", message: TASK_STOP_MESSAGE };
        const ok = result.found && !result.tooBroad && !result.noCoords;
        if (!ok) {
          const msg = `${index + 1}. adımda durdum abi: ${speech || "Bulamadım abi."}`;
          this.remove(task);
          this.emit(io, msg, "deny", task.session);
          return { outcome: "failed", message: msg };
        }
        task.next = index + 1;
        this.emit(io, `${index + 1}. adım tamam abi`, "action", task.session);
        continue;
      }

      if (step.action === "read_element" || step.action === "read_window") {
        if (!this.deps.read) {
          const msg = `${index + 1}. adımda durdum abi: Okuma servisi hazır değil.`;
          this.remove(task);
          this.emit(io, msg, "deny", task.session);
          return { outcome: "failed", message: msg };
        }
        const r = step.action === "read_element"
          ? await this.deps.read.element(step.query)
          : await this.deps.read.window(step.title ?? null);
        if (!this.active.includes(task)) return { outcome: "cancelled", message: TASK_STOP_MESSAGE };
        if (r.status !== "ok") {
          const msg = `${index + 1}. adımda durdum abi: ${r.message}`;
          this.remove(task);
          this.emit(io, msg, "deny", task.session);
          return { outcome: "failed", message: msg };
        }
        this.emit(io, r.message, "action", task.session);
        task.next = index + 1;
        this.emit(io, `${index + 1}. adım tamam abi`, "action", task.session);
        continue;
      }

      if (step.action === "press_element") {
        if (!this.deps.press) {
          const msg = `${index + 1}. adımda durdum abi: Basma servisi hazır değil.`;
          this.remove(task);
          this.emit(io, msg, "deny", task.session);
          return { outcome: "failed", message: msg };
        }
        const r = await this.deps.press.request(step.query, task.session);
        if (!this.active.includes(task)) return { outcome: "cancelled", message: TASK_STOP_MESSAGE };
        if (r.status === "awaiting") {
          task.waiting = { kind: "press", stepIndex: index };
          this.emit(io, r.message, "confirm", task.session);
          return { outcome: "awaiting", message: r.message };
        }
        const msg = `${index + 1}. adımda durdum abi: ${r.message}`;
        this.remove(task);
        this.emit(io, msg, "deny", task.session);
        return { outcome: "failed", message: msg };
      }

      if (!this.deps.type) {
        const msg = `${index + 1}. adımda durdum abi: Yazma servisi hazır değil.`;
        this.remove(task);
        this.emit(io, msg, "deny", task.session);
        return { outcome: "failed", message: msg };
      }
      const r = await this.deps.type.request(step.query, step.text, step.enter === true, task.session);
      if (!this.active.includes(task)) return { outcome: "cancelled", message: TASK_STOP_MESSAGE };
      if (r.status === "awaiting") {
        task.waiting = { kind: "type", stepIndex: index };
        this.emit(io, r.message, "confirm", task.session);
        return { outcome: "awaiting", message: r.message };
      }
      const msg = `${index + 1}. adımda durdum abi: ${r.message}`;
      this.remove(task);
      this.emit(io, msg, "deny", task.session);
      return { outcome: "failed", message: msg };
    }
  }

  async reply(session: string | null, text: string, io?: TaskIO): Promise<TaskOutcome | null> {
    const task = this.find(session);
    if (!task) return null;
    const ctx: TaskIO = { ...(io ?? {}), session: io?.session ?? session };
    const emitSession = task.session ?? ctx.session;

    if (isTaskStopCommand(text)) {
      this.cancel(task.session, { ...ctx, session: emitSession });
      return { outcome: "cancelled", message: TASK_STOP_MESSAGE };
    }

    const waiting = task.waiting;
    if (!waiting) return null;

    let handled: PressReplyOutcome | TypeReplyOutcome | null = null;
    if (waiting.kind === "press") {
      if (!this.deps.press) return null;
      handled = await this.deps.press.reply(task.session, text);
    } else {
      if (!this.deps.type) return null;
      handled = await this.deps.type.reply(task.session, text);
    }
    if (!handled) return null;
    if (!this.active.includes(task)) return { outcome: "cancelled", message: TASK_STOP_MESSAGE };

    task.waiting = null;
    const n = waiting.stepIndex + 1;
    const step = task.steps[waiting.stepIndex];

    if (handled.outcome === "denied") {
      const msg = `${n}. adımda durdum abi: ${handled.message}`;
      this.remove(task);
      this.emit(ctx, msg, "deny", emitSession);
      return { outcome: "failed", message: msg };
    }

    let failure: string | null = null;
    if (waiting.kind === "press") {
      const press = (handled as PressReplyOutcome).press;
      if (!press?.pressed) failure = handled.message || "Bu düğmeye basamıyorum abi.";
    } else {
      const type = (handled as TypeReplyOutcome).type;
      if (!type?.written) failure = handled.message || "Bu alana yazamıyorum abi.";
      else if (step.action === "type_element" && step.enter === true && type.enter?.pressed !== true) {
        failure = handled.message || "Enter'a basamadım abi.";
      }
    }
    if (failure) {
      const msg = `${n}. adımda durdum abi: ${failure}`;
      this.remove(task);
      this.emit(ctx, msg, "deny", emitSession);
      return { outcome: "failed", message: msg };
    }

    task.next = waiting.stepIndex + 1;
    this.emit(ctx, `${n}. adım tamam abi`, "action", emitSession);
    if (task.next < task.steps.length) {
      const keepGoing = await this.settleBeforeNext(task, ctx, emitSession);
      if (!keepGoing) return { outcome: "cancelled", message: TASK_STOP_MESSAGE };
    }
    return this.advance(task, ctx);
  }

  /**
   * Yalnızca zincir içinde, press/type sonrası ve sıradaki adım varken çağrılır.
   * Bekleme iptal edilirse false döner; zincir durur. Hata zinciri durdurmaz.
   */
  private async settleBeforeNext(task: ActiveTask, io: TaskIO, session: string | null | undefined): Promise<boolean> {
    if (!this.active.includes(task)) return false;
    const controller = new AbortController();
    task.abort = controller;
    try {
      const r = await waitForSettle({
        ...this.deps.settle,
        signal: controller.signal,
        onNotice: () => this.emit(io, WINDOW_WAIT_NOTICE, "info", session),
      });
      return !r.cancelled && this.active.includes(task);
    } catch {
      return this.active.includes(task);
    } finally {
      if (task.abort === controller) task.abort = null;
    }
  }

  /** Elle iptal (/task/cancel, Esc veya "dur"/"iptal"): zincir + bekleyen onay. */
  cancel(session: string | null, io?: TaskIO): boolean {
    const task = this.find(session);
    const target = task?.session ?? session;
    let cancelled = false;
    if (task) {
      task.abort?.abort();
      this.remove(task);
      cancelled = true;
    }
    if (this.deps.press?.cancel?.(target)) cancelled = true;
    if (this.deps.type?.cancel?.(target)) cancelled = true;
    if (cancelled && io) this.emit(io, TASK_STOP_MESSAGE, "deny", target ?? io.session);
    return cancelled;
  }

  /** Onay 30 sn zaman aşımına uğrayınca zincirin o adımını düşür; 1 tabanlı adımı döndürür. */
  confirmationExpired(session: string | null, kind: "press" | "type"): number | null {
    const task = this.find(session);
    if (!task || !task.waiting || task.waiting.kind !== kind) return null;
    const stepNo = task.waiting.stepIndex + 1;
    this.remove(task);
    return stepNo;
  }
}
