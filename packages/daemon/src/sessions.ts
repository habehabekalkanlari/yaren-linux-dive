import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR, WORKTREE_ROOT } from "./config";
import type { Db, MessageRow, SessionRow } from "./db";
import { createWorktree, readSnapshotDiff, snapshotSession } from "./git";
import { redact } from "./redact";

export class Sessions {
  readonly running = new Map<string, AbortController>();
  constructor(private db: Db, private broadcast: (ev: string, data: unknown) => void) {}

  /** Açık işler (Sohbetler/Sabitli/İşte/Projeler). Bitmiş görevler Geçmiş'te. */
  list() {
    const rows = this.db
      .query<SessionRow, []>("SELECT * FROM sessions WHERE finished_at IS NULL ORDER BY pinned DESC, updated_at DESC LIMIT 200")
      .all();
    const waiting = new Set(
      this.db
        .query<{ session_id: string }, []>("SELECT DISTINCT session_id FROM permissions WHERE decision = 'pending' AND session_id IS NOT NULL")
        .all()
        .map((r) => r.session_id),
    );
    return rows.map((r) => ({ ...r, status: this.statusOf(r, waiting) }));
  }

  /** Sidebar durum etiketi: Çalışıyor / Seni bekliyor / Yeni cevap / boş */
  private statusOf(r: SessionRow, waiting: Set<string>) {
    if (waiting.has(r.id)) return "waiting";
    if (this.running.has(r.id)) return "running";
    if (r.unread) return "new";
    return "idle";
  }

  get(id: string) {
    return this.db.query<SessionRow, [string]>("SELECT * FROM sessions WHERE id = ?").get(id);
  }

  async create(opts: { title?: string; goal?: string; project?: string | null; task?: string | null }) {
    const id = crypto.randomUUID();
    const now = Date.now();
    let worktree: string | null = null;
    let task: string | null = null;
    if (opts.project && opts.task) {
      const wt = await createWorktree(opts.project, opts.task);
      worktree = wt.worktree;
      task = wt.slug;
    }
    const title = (opts.title || opts.task || "Yeni sohbet").slice(0, 120);
    this.db.run(
      "INSERT INTO sessions(id, title, goal, project, task, worktree, pinned, unread, model, created_at, updated_at) VALUES(?,?,?,?,?,?,0,0,NULL,?,?)",
      [id, title, opts.goal ?? "", opts.project ?? null, task, worktree, now, now],
    );
    await this.snapshot(id);
    this.changed();
    return this.get(id)!;
  }

  update(id: string, patch: Partial<Pick<SessionRow, "title" | "goal" | "pinned" | "unread" | "model">>) {
    const allowed = ["title", "goal", "pinned", "unread", "model"] as const;
    for (const k of allowed) {
      if (patch[k] === undefined) continue;
      this.db.run(`UPDATE sessions SET ${k} = ? WHERE id = ?`, [patch[k] as string | number | null, id]);
    }
    if (patch.goal !== undefined) {
      this.db.run("INSERT INTO goals(session_id, kind, text, created_at) VALUES(?, 'goal', ?, ?)", [id, String(patch.goal), Date.now()]);
    }
    this.changed();
    return this.get(id);
  }

  /** Geçmiş: bitmiş görevler, en yeni üstte. */
  history(limit = 300) {
    return this.db
      .query<SessionRow & { msg_count: number; pending: number }, [number]>(
        `SELECT s.*,
           (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id AND m.role IN ('user','assistant')) AS msg_count,
           (SELECT COUNT(*) FROM proposals p WHERE p.session_id = s.id AND p.status = 'pending') AS pending
         FROM sessions s WHERE s.finished_at IS NOT NULL ORDER BY s.finished_at DESC LIMIT ?`,
      )
      .all(limit)
      .map((r) => ({ ...r, status: "idle" as const }));
  }

  /** Görevi bitir → Geçmiş'e taşınır. Son hâli (session.json + diff.patch) diske yazılır. */
  async finish(id: string) {
    this.running.get(id)?.abort();
    this.db.run("UPDATE sessions SET finished_at = ?, unread = 0 WHERE id = ?", [Date.now(), id]);
    await this.snapshot(id);
    this.changed();
  }

  reopen(id: string) {
    const r = this.db.run("UPDATE sessions SET finished_at = NULL WHERE id = ? AND finished_at IS NOT NULL", [id]);
    if (r.changes) this.changed();
  }

  /**
   * Sil: SADECE bu görevin oturumu (mesaj/not/öneri cascade) + kendi klasörü (session.json, diff.patch).
   * Worktree deposu (repo/) ve diğer görevler korunur — ana repo ve başka görevler kirletilmez/silinmez.
   */
  remove(id: string) {
    const s = this.get(id);
    this.running.get(id)?.abort();
    this.db.run("DELETE FROM sessions WHERE id = ?", [id]);
    if (s) {
      const dir = this.dirOf(s);
      for (const f of ["session.json", "diff.patch"]) {
        const p = join(dir, f);
        if (existsSync(p)) rmSync(p, { force: true });
      }
      // worktree olmayan oturumların klasörü yalnızca bu oturuma aittir
      if (!s.task && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    }
    this.changed();
  }

  touch(id: string, unread = false) {
    this.db.run("UPDATE sessions SET updated_at = ?, unread = CASE WHEN ? THEN 1 ELSE unread END WHERE id = ?", [Date.now(), unread ? 1 : 0, id]);
  }

  addMessage(sessionId: string, role: MessageRow["role"], content: string, meta?: unknown) {
    const r = this.db.run("INSERT INTO messages(session_id, role, content, meta, created_at) VALUES(?,?,?,?,?)", [
      sessionId,
      role,
      redact(content),
      meta === undefined ? null : JSON.stringify(meta),
      Date.now(),
    ]);
    return Number(r.lastInsertRowid);
  }

  messages(sessionId: string, limit = 400) {
    return this.db
      .query<MessageRow, [string, number]>("SELECT * FROM (SELECT * FROM messages WHERE session_id = ? ORDER BY id DESC LIMIT ?) ORDER BY id")
      .all(sessionId, limit)
      .map((m) => ({ ...m, meta: m.meta ? JSON.parse(m.meta) : null }));
  }

  clearMessages(sessionId: string) {
    this.db.run("DELETE FROM messages WHERE session_id = ?", [sessionId]);
  }

  notes(sessionId: string) {
    return this.db
      .query<{ id: number; kind: string; text: string; done: number; created_at: number }, [string]>(
        "SELECT id, kind, text, done, created_at FROM goals WHERE session_id = ? ORDER BY id",
      )
      .all(sessionId);
  }

  addNote(sessionId: string, text: string) {
    this.db.run("INSERT INTO goals(session_id, kind, text, created_at) VALUES(?, 'note', ?, ?)", [sessionId, redact(text), Date.now()]);
  }

  /** Oturum klasörü: worktree görevi varsa ~/Yaren-Worktrees/<gorev>/, yoksa DATA_DIR/sessions/<id>/ */
  dirOf(s: SessionRow) {
    return s.task ? join(WORKTREE_ROOT, s.task) : join(DATA_DIR, "sessions", s.id);
  }

  async snapshot(id: string) {
    const s = this.get(id);
    if (!s) return;
    const msgs = this.messages(id, 50).filter((m) => m.role !== "step");
    // Silinmiş worktree: son kaydedilen diff.patch korunur (üzerine boş yazılmaz)
    await snapshotSession(this.dirOf(s), s.worktree && existsSync(s.worktree) ? s.worktree : null, {
      session: s,
      notes: this.notes(id),
      lastMessages: msgs.map((m) => ({ role: m.role, content: m.content.slice(0, 2000), at: m.created_at })),
      savedAt: new Date().toISOString(),
    });
  }

  savedDiff(id: string) {
    const s = this.get(id);
    return s ? readSnapshotDiff(this.dirOf(s)) : null;
  }

  changed() {
    this.broadcast("sessions", { at: Date.now() });
  }
}
