import { useSyncExternalStore } from "react";
import { parseReasoningMode, type ReasoningMode, type ReasoningState } from "./reasoning";
import type { ActiveWindow, AgentTaskView, Ctx, Message, Mode, ModelEntry, PermissionCard, Session } from "./types";

/** Hafif global durum (bağımlılıksız). */
export type Step = { id: number; text: string; kind: string; at: number };
export type State = {
  connected: boolean;
  sessions: Session[];
  activeId: string | null;
  messages: Message[];
  savedDiff: string | null;
  streaming: boolean;
  draft: string; // akan asistan metni
  steps: Step[]; // aktif oturumun son adımları (HUD için de)
  pending: PermissionCard[];
  mode: Mode;
  live: boolean;
  models: ModelEntry[];
  modelsLoaded: boolean;
  model: string | null; // seçili sağlayıcıdaki aktif model (daemon'da kalıcı)
  provider: { id: string; label: string; remote: boolean; up: boolean; error?: string } | null;
  noModel: { tried: string[] } | null;
  ctx: Ctx | null;
  window: ActiveWindow | null;
  error: string | null;
  hotkey: string;
  drawer: "diff" | "terminal" | "mcp" | null;
  reasoningMode: ReasoningMode; // Low / Med / High (Composer'da seçilir, kalıcı)
  reasoning: ReasoningState | null; // Akıl Yürütme çekmecesi — sadece bellek (DB'ye yazılmaz, yenilenince gider)
  history: Session[]; // bitmiş görevler (Geçmiş)
  proposalTick: number; // öneri değişince Git Diff yenilenir
  multiTick: number; // çoklu çalıştırma güncellemesi
  agentTask: AgentTaskView | null; // FAZ C: son ajan görevi (SSE agent:task)
  wakeTick: number; // daemon "wake" olayı sayacı — ada uyandırma kelimesini duyduğunda artar
};

let state: State = {
  connected: false,
  sessions: [],
  activeId: localStorage.getItem("yaren.active"),
  messages: [],
  savedDiff: null,
  streaming: false,
  draft: "",
  steps: [],
  pending: [],
  mode: "ask",
  live: false,
  models: [],
  modelsLoaded: false,
  model: null,
  provider: null,
  noModel: null,
  ctx: null,
  window: null,
  error: null,
  hotkey: "Super+Space",
  drawer: (localStorage.getItem("yaren.drawer") as State["drawer"]) ?? "diff",
  reasoningMode: parseReasoningMode(localStorage.getItem("yaren.reasoning")),
  reasoning: null,
  history: [],
  proposalTick: 0,
  multiTick: 0,
  agentTask: null,
  wakeTick: 0,
};

const listeners = new Set<() => void>();
export const get = () => state;
export function set(patch: Partial<State> | ((s: State) => Partial<State>)) {
  state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  for (const l of listeners) l();
}
export function useStore<T>(sel: (s: State) => T): T {
  return useSyncExternalStore(
    (cb) => (listeners.add(cb), () => listeners.delete(cb)),
    () => sel(state),
    () => sel(state),
  );
}
