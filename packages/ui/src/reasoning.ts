/**
 * Reasoning (Akıl Yürütme) çekmecesi için saf mantık.
 * Akıl yürütme metni SADECE bu oturumun bellek içi durumunda tutulur: DB'ye/audit.log'a yazılmaz,
 * sayfa yenilenince kaybolur.
 */
export type ReasoningMode = "low" | "med" | "high";
export const REASONING_MODES: ReasoningMode[] = ["low", "med", "high"];
export const REASONING_LABEL: Record<ReasoningMode, string> = { low: "Low", med: "Med", high: "High" };
export const REASONING_HINT: Record<ReasoningMode, string> = {
  low: "Low — hızlı cevap",
  med: "Med — dengeli",
  high: "High — detaylı düşünme",
};

export function parseReasoningMode(v: unknown): ReasoningMode {
  return v === "low" || v === "high" || v === "med" ? v : "med";
}

export type ReasoningState = { startedAt: number; text: string; ms: number | null; streaming: boolean };

/** SSE olaylarını (reasoning / reasoning_end / done) çekmece durumuna uygular. */
export function nextReasoning(state: ReasoningState | null, ev: string, d?: any): ReasoningState | null {
  if (ev === "reasoning") {
    const text = typeof d?.text === "string" ? d.text : "";
    const base = state ?? { startedAt: Date.now(), text: "", ms: null, streaming: true };
    return { ...base, text: base.text + text, streaming: base.ms === null };
  }
  if (ev === "reasoning_end") {
    if (!state) return state;
    return { ...state, ms: typeof d?.ms === "number" ? d.ms : state.ms, streaming: false };
  }
  if (ev === "done") {
    if (!state) return state;
    return { ...state, streaming: false, ms: state.ms ?? Date.now() - state.startedAt };
  }
  return state;
}

/** Başlık: "Akıl Yürütme - 2.3sn" (akış sırasında: "Akıl Yürütme - düşünüyor…"). */
export function reasoningHeader(r: { ms: number | null; streaming: boolean }): string {
  const dur = r.streaming && r.ms === null ? "düşünüyor…" : `${Math.max(0, (r.ms ?? 0) / 1000).toFixed(1)}sn`;
  return `Akıl Yürütme - ${dur}`;
}
