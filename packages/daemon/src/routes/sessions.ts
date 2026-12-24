import type { audit } from "../audit";
import type { Proposals } from "../proposals";
import { decisionText, isAllowed, type Decision } from "../security";
import type { Sessions } from "../sessions";

/**
 * Oturumlar / geçmiş / öneriler route'ları.
 * Auth, x-request-id, broadcast (servisler üzerinden) ve body/guard kontrolleri server.ts (composition root) tarafındadır.
 */
export type Route = (req: Request, url: URL, params: string[]) => Promise<Response> | Response;
export type OnRoute = (method: string, path: string, h: Route) => unknown;

export type SessionRouteDeps = {
  sessions: Sessions;
  proposals: Proposals;
  sec: {
    request(opts: {
      action: "file_write";
      summary: string;
      detail: string;
      session?: string | null;
      signal?: AbortSignal;
    }): Promise<Decision>;
  };
  audit: typeof audit;
  json: (data: unknown, status?: number, extraHeaders?: Record<string, string>) => Response;
  bad: (message: string, status?: number) => Response;
  body: <T = any>(req: Request) => Promise<T>;
};

export function registerSessionRoutes(on: OnRoute, deps: SessionRouteDeps) {
  const { sessions, proposals, sec, audit, json, bad, body } = deps;

  on("GET", "/sessions", () => json({ sessions: sessions.list() }));
  on("POST", "/sessions", async (req) => {
    const b = await body(req);
    try {
      return json({ session: await sessions.create({ title: b.title, goal: b.goal, project: b.project || null, task: b.task || null }) });
    } catch (e) {
      return bad((e as Error).message);
    }
  });
  on("GET", "/sessions/:id", (_r, _u, [id]) => {
    const s = sessions.get(id);
    if (!s) return bad("Oturum yok", 404);
    if (s.unread) sessions.update(id, { unread: 0 });
    return json({
      session: s,
      messages: sessions.messages(id),
      notes: sessions.notes(id),
      savedDiff: sessions.savedDiff(id),
      running: sessions.running.has(id),
      pendingProposals: proposals.pendingCount(id),
    });
  });
  /* ---- Geçmiş: bitmiş görevler ---- */
  on("GET", "/history", () => json({ sessions: sessions.history() }));
  on("POST", "/sessions/:id/finish", async (_r, _u, [id]) => {
    if (!sessions.get(id)) return bad("Oturum yok", 404);
    await sessions.finish(id);
    audit({ model: null, action: "gorev", command: id, result: "bitti → Geçmiş", session: id });
    return json({ ok: true });
  });
  on("POST", "/sessions/:id/reopen", (_r, _u, [id]) => {
    if (!sessions.get(id)) return bad("Oturum yok", 404);
    sessions.reopen(id);
    return json({ ok: true });
  });
  on("PATCH", "/sessions/:id", async (req, _u, [id]) => {
    if (!sessions.get(id)) return bad("Oturum yok", 404);
    const b = await body(req);
    const pinned = b.pinned === undefined ? undefined : b.pinned ? 1 : 0;
    return json({ session: sessions.update(id, { title: b.title, goal: b.goal, pinned, model: b.model }) });
  });
  on("DELETE", "/sessions/:id", (_r, _u, [id]) => {
    if (!sessions.get(id)) return bad("Oturum yok", 404);
    sessions.remove(id);
    audit({ model: null, action: "gorev", command: id, result: "silindi (yalnızca bu oturum + diff'i)", session: id });
    return json({ ok: true });
  });

  /* ---- Öneriler: Kabul Et / Reddet (Kabul/Reddet olmadan dosya yazılmaz) ---- */
  on("GET", "/sessions/:id/proposals", (_r, url, [id]) => json({ proposals: proposals.list(id, url.searchParams.get("all") === "1") }));
  on("POST", "/proposals/:id/reject", (_r, _u, [id]) => {
    const r = proposals.reject(id);
    return r.ok ? json(r) : bad(r.error, 409);
  });
  on("POST", "/proposals/:id/accept", async (req, _u, [id]) => {
    const p = proposals.get(id);
    if (!p || p.status !== "pending") return bad("Öneri yok ya da zaten karara bağlandı", 409);
    const s = sessions.get(p.session_id);
    if (!s?.worktree) return bad("Bu görevin worktree'si yok", 409);
    // Canlı yazma izni = izin kartı (moda göre) + kullanıcının Kabul Et tıklaması
    const decision = await sec.request({ action: "file_write", summary: `Dosyaya yaz: ${p.path}`, detail: p.diff, session: p.session_id, signal: req.signal });
    if (!isAllowed(decision)) {
      proposals.auditDenied(p, decision);
      return json({ ok: false, error: `İzin kartı: ${decisionText(decision)} — dosya değişmedi` }, 403);
    }
    const r = proposals.apply(id, s.worktree, decision);
    if (r.ok) await sessions.snapshot(p.session_id).catch(() => {});
    return r.ok ? json(r) : json(r, 409);
  });
}
