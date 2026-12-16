/** FAZ C — Agent görev durumundan Ada'daki küçük durum satırı metnini üretir (saf fonksiyon). */
export type AgentActivityStep = { status?: string };
export type AgentActivityTask = { status?: string; steps?: AgentActivityStep[] };

export const AGENT_ACTIVITY = {
  plan: "Plan hazır, onayın bekleniyor",
  done: "Bitti",
  stopped: "Durduruldu",
  failed: "Hata",
} as const;

/** Ada durum satırı: plan/waiting_confirm, çalışıyor: Adım X/Y, bitti, durduruldu. */
export function agentActivityText(task: AgentActivityTask | null | undefined): string | null {
  if (!task || typeof task.status !== "string") return null;
  if (task.status === "plan" || task.status === "waiting_confirm") return AGENT_ACTIVITY.plan;
  if (task.status === "running") {
    const steps = Array.isArray(task.steps) ? task.steps : [];
    const total = Math.max(1, steps.length);
    const runningIdx = steps.findIndex((s) => s?.status === "running");
    const doneCount = steps.filter((s) => s?.status === "done").length;
    const current = runningIdx >= 0 ? runningIdx + 1 : Math.min(total, doneCount + 1);
    return `Çalışıyor: Adım ${Math.min(total, Math.max(1, current))}/${total}`;
  }
  if (task.status === "done") return AGENT_ACTIVITY.done;
  if (task.status === "paused" || task.status === "cancelled") return AGENT_ACTIVITY.stopped;
  if (task.status === "failed") return AGENT_ACTIVITY.failed;
  return null;
}

/** Birden çok görev arasından gösterilecek olanı seç: en yeni aktif görev, yoksa en yeni görev. */
export function pickLatestAgentTask<T extends { status?: string }>(tasks: T[] | null | undefined): T | null {
  if (!Array.isArray(tasks) || tasks.length === 0) return null;
  const active = tasks.find((t) => t && ["running", "waiting_confirm", "plan", "paused"].includes(String(t.status)));
  return active ?? tasks[0] ?? null;
}

/** "dur" / "durdur" / "stop" / "duraklat" → aktif agent görevini duraklat. */
export function isAgentPauseCommand(text: string): boolean {
  const t = String(text ?? "").trim().toLocaleLowerCase("tr");
  return /^(dur|durdur|stop|duraklat)[.!]?$/.test(t);
}
