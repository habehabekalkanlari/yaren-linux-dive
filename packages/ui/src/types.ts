export type SessionStatus = "running" | "waiting" | "new" | "idle";

export type Session = {
  id: string;
  title: string;
  goal: string;
  project: string | null;
  task: string | null;
  worktree: string | null;
  pinned: number;
  unread: number;
  model: string | null;
  created_at: number;
  updated_at: number;
  finished_at?: number | null;
  status?: SessionStatus;
  msg_count?: number;
  pending?: number;
};

export type Message = {
  id: number;
  session_id: string;
  role: "user" | "assistant" | "system" | "step";
  content: string;
  meta: any;
  created_at: number;
};

export type PermissionCard = {
  id: string;
  session_id: string | null;
  action: string;
  summary: string;
  detail: string;
  danger: boolean;
  created_at: number;
};

export type Mode = "ask" | "safety_net" | "accept_all";
export const MODE_LABEL: Record<Mode, string> = {
  ask: "Her sefer sor",
  safety_net: "Güvenlik Ağı",
  accept_all: "Hepsini kabul et",
};

export type ModelEntry = { id: string; provider: string; name: string };

export type Ctx = { used: number; limit: number; warn: boolean; estimated: boolean };

export type ActiveWindow = { ok: true; title: string; app: string } | { ok: false; error: string };

/** FAZ C: daemon'daki ajan görevi (agent:task SSE / GET /agent/tasks). */
export type AgentStepView = {
  id: string;
  text: string;
  action: string;
  status: string;
  result?: string;
  error?: string;
};

export type AgentTaskView = {
  id: string;
  title: string;
  status: string;
  steps: AgentStepView[];
  createdAt: number;
  updatedAt?: number;
  session?: string | null;
  worktree?: string | null;
};
