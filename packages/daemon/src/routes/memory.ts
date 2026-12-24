import { NOTE_SCOPES, TASK_STATES, type MemoryStore, type NoteScope, type TaskState } from "../memory";

/**
 * Hafıza (MemoryStore) route'ları: görevler + notlar + geçmiş.
 * Auth, x-request-id, broadcast ve body/guard kontrolleri server.ts (composition root) tarafındadır.
 */
export type Route = (req: Request, url: URL, params: string[]) => Promise<Response> | Response;
export type OnRoute = (method: string, path: string, h: Route) => unknown;

export type MemoryRouteDeps = {
  memory: MemoryStore;
  json: (data: unknown, status?: number, extraHeaders?: Record<string, string>) => Response;
  bad: (message: string, status?: number) => Response;
  body: <T = any>(req: Request) => Promise<T>;
};

export function registerMemoryRoutes(on: OnRoute, deps: MemoryRouteDeps) {
  const { memory, json, bad, body } = deps;

  on("GET", "/memory/tasks", () => json({ tasks: memory.listTasks(), states: TASK_STATES }));
  on("POST", "/memory/tasks", async (req) => {
    const b = await body(req);
    const title = typeof b.title === "string" ? b.title.trim() : "";
    if (!title) return bad("title gerekli");
    return json({ task: memory.createTask(title) });
  });
  on("PATCH", "/memory/tasks/:id", async (req, _u, [id]) => {
    const b = await body(req);
    const state = typeof b.state === "string" ? (b.state as TaskState) : undefined;
    if (state && !TASK_STATES.includes(state)) return bad("state: active | paused | interrupted | completed");
    const t = memory.updateTask(Number(id), {
      title: typeof b.title === "string" ? b.title : undefined,
      state,
      lastSummary: typeof b.lastSummary === "string" ? b.lastSummary : undefined,
    });
    return t ? json({ task: t }) : bad("Görev yok", 404);
  });
  on("GET", "/memory/notes", (_r, url) => {
    const scope = url.searchParams.get("scope") as NoteScope | null;
    const task = url.searchParams.get("task");
    if (scope && !NOTE_SCOPES.includes(scope)) return bad("scope: preference | global | task");
    return json({ notes: memory.notes({ scope: scope ?? undefined, taskId: task ? Number(task) : undefined }) });
  });
  on("POST", "/memory/notes", async (req) => {
    const b = await body(req);
    if (!NOTE_SCOPES.includes(b.scope)) return bad("scope: preference | global | task");
    const r = memory.setNote(b.scope, String(b.keyPath ?? ""), String(b.content ?? ""), Number(b.taskId ?? 0));
    if (!r.ok) return bad(r.error === "secretRejected" ? "Gizli bilgi içeren içerik reddedildi (secretRejected)" : "Kapsam/anahtar geçersiz", r.error === "secretRejected" ? 422 : 400);
    return json(r);
  });
  on("PATCH", "/memory/notes/:id", async (req, _u, [id]) => {
    const b = await body(req);
    const r = memory.updateNote(Number(id), String(b.content ?? ""));
    if (!r.ok) return bad(r.error === "secretRejected" ? "Gizli bilgi içeren içerik reddedildi (secretRejected)" : "Not yok", r.error === "secretRejected" ? 422 : 404);
    return json(r);
  });
  on("DELETE", "/memory/notes/:id", (_r, _u, [id]) => (memory.forgetNote(Number(id)) ? json({ ok: true }) : bad("Not yok", 404)));
  on("POST", "/memory/notes/clear", async (req) => {
    const b = await body(req);
    if (!NOTE_SCOPES.includes(b.scope)) return bad("scope: preference | global | task");
    return json({ cleared: memory.clearScope(b.scope, Number(b.taskId ?? 0)) });
  });
  on("GET", "/memory/search", (_r, url) => json({ notes: memory.searchNotes(String(url.searchParams.get("q") ?? "")) }));
  on("GET", "/memory/history", (_r, url) => {
    const task = url.searchParams.get("task");
    return json({ entries: memory.history(task ? Number(task) : undefined) });
  });
  on("POST", "/memory/history", async (req) => {
    const b = await body(req);
    const r = memory.addHistory({ taskId: Number(b.taskId ?? 0), role: String(b.role ?? "user"), text: String(b.text ?? "") });
    if (!r.ok) return bad(r.error === "secretRejected" ? "Gizli bilgi reddedildi (secretRejected)" : "Ekran görüntüsü verisi geçmişe yazılmaz", 422);
    return json(r);
  });
  on("DELETE", "/memory/history/:id", (_r, _u, [id]) => (memory.forgetHistory(Number(id)) ? json({ ok: true }) : bad("Kayıt yok", 404)));
  on("POST", "/memory/history/clear", async (req) => {
    const b = await body(req);
    return json({ cleared: memory.clearHistory(b.taskId === undefined ? undefined : Number(b.taskId)) });
  });
}
