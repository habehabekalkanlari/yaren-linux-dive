/**
 * MemoryStore — Cloudglide MemoryStore.swift birebir (Yaren yolu: DATA_DIR/memory.sqlite3).
 * SQLite: WAL, FTS5, foreign_keys ON, busy_timeout 2000.
 * Tablolar: tasks, note_files, history_entries, note_search FTS5(record_id UNINDEXED, key_path, content).
 * Kapsamlar: preference / global / task(id) — task_id=0 genel tercih / global not, task_id>0 görev notu.
 * Gizli bilgi filtresi: sk-..., ghp_..., AIza..., -----BEGIN ... PRIVATE KEY----- içeren içerik REDDEDİLİR.
 */
import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DATA_DIR } from "./config";

export type TaskState = "active" | "paused" | "interrupted" | "completed";
export const TASK_STATES: TaskState[] = ["active", "paused", "interrupted", "completed"];

export type TaskRow = { id: number; title: string; state: TaskState; last_summary: string; created_at: number; updated_at: number };
export type NoteRow = { id: number; task_id: number; scope_kind: string; key_path: string; content: string; created_at: number; updated_at: number };
export type HistoryRow = { id: number; task_id: number; role: string; text: string; created_at: number };

export type NoteScope = "preference" | "global" | "task";
export const NOTE_SCOPES: NoteScope[] = ["preference", "global", "task"];

export function memoryPath(dataDir: string = DATA_DIR): string {
  return join(dataDir, "memory.sqlite3");
}

const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{6,}/,
  /\bghp_[A-Za-z0-9]{6,}/,
  /\bAIza[0-9A-Za-z_-]{8,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}/, // JWT
];
export function containsSecret(text: string): boolean {
  const s = String(text ?? "");
  return SECRET_PATTERNS.some((re) => re.test(s));
}
const IMAGE_DATA_RE = /data:image\/|data:application\/octet-stream|base64,[A-Za-z0-9+/=]{200,}/i;

export function scopeTaskId(scope: NoteScope, taskId = 0): number | null {
  if (scope === "task") return Number.isInteger(taskId) && taskId > 0 ? taskId : null;
  return 0; // preference / global → task_id=0
}

export class MemoryStore {
  private db: Database;

  constructor(path: string = memoryPath()) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const fresh = path !== ":memory:" && !existsSync(path);
    this.db = new Database(path, { create: true, strict: true });
    if (fresh) {
      try {
        chmodSync(path, 0o600);
      } catch {}
    }
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 2000;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'active',
        last_summary TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS note_files (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id INTEGER NOT NULL DEFAULT 0,
        scope_kind TEXT NOT NULL,
        key_path TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(task_id, scope_kind, key_path)
      );
      CREATE TABLE IF NOT EXISTS history_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id INTEGER NOT NULL DEFAULT 0,
        role TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS note_search USING fts5(record_id UNINDEXED, key_path, content);
    `);
  }

  close() {
    try {
      this.db.close();
    } catch {}
  }

  /* ------------------------------ görevler ------------------------------ */

  createTask(title: string): TaskRow {
    const now = Date.now();
    const r = this.db.run("INSERT INTO tasks(title, state, last_summary, created_at, updated_at) VALUES(?, 'active', '', ?, ?)", [String(title ?? "").slice(0, 500), now, now]);
    return this.getTask(Number(r.lastInsertRowid))!;
  }

  getTask(id: number): TaskRow | null {
    return this.db.query<TaskRow, [number]>("SELECT * FROM tasks WHERE id = ?").get(id) ?? null;
  }

  listTasks(limit = 100): TaskRow[] {
    return this.db.query<TaskRow, [number]>("SELECT * FROM tasks ORDER BY updated_at DESC, id DESC LIMIT ?").all(limit);
  }

  updateTask(id: number, patch: { title?: string; state?: TaskState; lastSummary?: string }): TaskRow | null {
    const cur = this.getTask(id);
    if (!cur) return null;
    const state = patch.state && TASK_STATES.includes(patch.state) ? patch.state : cur.state;
    const title = patch.title !== undefined ? String(patch.title).slice(0, 500) : cur.title;
    const summary = patch.lastSummary !== undefined ? String(patch.lastSummary).slice(0, 4000) : cur.last_summary;
    this.db.run("UPDATE tasks SET title = ?, state = ?, last_summary = ?, updated_at = ? WHERE id = ?", [title, state, summary, Date.now(), id]);
    return this.getTask(id);
  }

  /** latestResumableTask: durumu active/paused/interrupted olan, en son güncellenen görev. */
  latestResumableTask(): TaskRow | null {
    return (
      this.db
        .query<TaskRow, []>("SELECT * FROM tasks WHERE state IN ('active','paused','interrupted') ORDER BY updated_at DESC, id DESC LIMIT 1")
        .get() ?? null
    );
  }

  /* ------------------------------ notlar ------------------------------ */

  private indexNote(id: number, keyPath: string, content: string) {
    this.db.run("DELETE FROM note_search WHERE record_id = ?", [id]);
    this.db.run("INSERT INTO note_search(record_id, key_path, content) VALUES(?, ?, ?)", [id, keyPath, content]);
  }

  /** Not yaz (preference/global → task_id=0; task → task_id>0). Gizli bilgi REDDEDİLİR. */
  setNote(scope: NoteScope, keyPath: string, content: string, taskId = 0): { ok: true; note: NoteRow } | { ok: false; error: "secretRejected" | "invalidScope" } {
    const tid = scopeTaskId(scope, taskId);
    if (tid === null) return { ok: false, error: "invalidScope" };
    const key = String(keyPath ?? "").trim().slice(0, 300);
    if (!key) return { ok: false, error: "invalidScope" };
    const text = String(content ?? "");
    if (containsSecret(text) || containsSecret(key)) return { ok: false, error: "secretRejected" };
    const now = Date.now();
    const cur = this.db.query<NoteRow, [number, string, string]>("SELECT * FROM note_files WHERE task_id = ? AND scope_kind = ? AND key_path = ?").get(tid, scope, key);
    let id: number;
    if (cur) {
      this.db.run("UPDATE note_files SET content = ?, updated_at = ? WHERE id = ?", [text, now, cur.id]);
      id = cur.id;
    } else {
      const r = this.db.run("INSERT INTO note_files(task_id, scope_kind, key_path, content, created_at, updated_at) VALUES(?,?,?,?,?,?)", [tid, scope, key, text, now, now]);
      id = Number(r.lastInsertRowid);
    }
    this.indexNote(id, key, text);
    return { ok: true, note: this.getNote(id)! };
  }

  getNote(id: number): NoteRow | null {
    return this.db.query<NoteRow, [number]>("SELECT * FROM note_files WHERE id = ?").get(id) ?? null;
  }

  notes(filter: { scope?: NoteScope; taskId?: number } = {}): NoteRow[] {
    if (filter.scope) {
      const tid = scopeTaskId(filter.scope, filter.taskId ?? 0);
      if (tid === null) return [];
      return this.db.query<NoteRow, [number, string]>("SELECT * FROM note_files WHERE task_id = ? AND scope_kind = ? ORDER BY updated_at DESC, id DESC").all(tid, filter.scope);
    }
    if (filter.taskId !== undefined) return this.db.query<NoteRow, [number]>("SELECT * FROM note_files WHERE task_id = ? ORDER BY updated_at DESC, id DESC").all(filter.taskId);
    return this.db.query<NoteRow, []>("SELECT * FROM note_files ORDER BY updated_at DESC, id DESC").all();
  }

  updateNote(id: number, content: string): { ok: true; note: NoteRow } | { ok: false; error: "secretRejected" | "notFound" } {
    const cur = this.getNote(id);
    if (!cur) return { ok: false, error: "notFound" };
    const text = String(content ?? "");
    if (containsSecret(text)) return { ok: false, error: "secretRejected" };
    this.db.run("UPDATE note_files SET content = ?, updated_at = ? WHERE id = ?", [text, Date.now(), id]);
    this.indexNote(id, cur.key_path, text);
    return { ok: true, note: this.getNote(id)! };
  }

  forgetNote(id: number): boolean {
    const cur = this.getNote(id);
    if (!cur) return false;
    this.db.run("DELETE FROM note_search WHERE record_id = ?", [id]);
    this.db.run("DELETE FROM note_files WHERE id = ?", [id]);
    return true;
  }

  /** Kapsamı temizle: preference/global (task_id=0) ya da görev notları (taskId>0). */
  clearScope(scope: NoteScope, taskId = 0): number {
    const tid = scopeTaskId(scope, taskId);
    if (tid === null) return 0;
    const ids = this.db.query<{ id: number }, [number, string]>("SELECT id FROM note_files WHERE task_id = ? AND scope_kind = ?").all(tid, scope).map((r) => r.id);
    for (const id of ids) this.db.run("DELETE FROM note_search WHERE record_id = ?", [id]);
    return this.db.run("DELETE FROM note_files WHERE task_id = ? AND scope_kind = ?", [tid, scope]).changes;
  }

  /** FTS5 tam metin arama (not içeriği + anahtar yolu). */
  searchNotes(query: string, limit = 30): NoteRow[] {
    const tokens = String(query ?? "")
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((t) => `"${t.replace(/"/g, "")}"`);
    if (!tokens.length) return [];
    try {
      return this.db
        .query<NoteRow, [string, number]>(
          "SELECT n.* FROM note_search s JOIN note_files n ON n.id = s.record_id WHERE note_search MATCH ? ORDER BY n.updated_at DESC LIMIT ?",
        )
        .all(tokens.join(" "), limit);
    } catch {
      return [];
    }
  }

  /* ------------------------------ geçmiş ------------------------------ */

  /** Geçmiş yalnızca metin konuşma turları: ekran görüntüsü / sır ASLA saklanmaz. */
  addHistory(entry: { taskId?: number; role: string; text: string }): { ok: true; entry: HistoryRow } | { ok: false; error: "secretRejected" | "screenshotRejected" } {
    const text = String(entry.text ?? "");
    if (containsSecret(text)) return { ok: false, error: "secretRejected" };
    if (IMAGE_DATA_RE.test(text)) return { ok: false, error: "screenshotRejected" };
    const now = Date.now();
    const r = this.db.run("INSERT INTO history_entries(task_id, role, text, created_at) VALUES(?,?,?,?)", [entry.taskId ?? 0, String(entry.role ?? "user").slice(0, 40), text.slice(0, 20000), now]);
    const id = Number(r.lastInsertRowid);
    return { ok: true, entry: this.db.query<HistoryRow, [number]>("SELECT * FROM history_entries WHERE id = ?").get(id)! };
  }

  history(taskId?: number, limit = 200): HistoryRow[] {
    if (taskId !== undefined) return this.db.query<HistoryRow, [number, number]>("SELECT * FROM history_entries WHERE task_id = ? ORDER BY id ASC LIMIT ?").all(taskId, limit);
    return this.db.query<HistoryRow, [number]>("SELECT * FROM history_entries ORDER BY id ASC LIMIT ?").all(limit);
  }

  forgetHistory(id: number): boolean {
    return this.db.run("DELETE FROM history_entries WHERE id = ?", [id]).changes > 0;
  }

  /** Görev geçmişini (ya da tümünü) unut. */
  clearHistory(taskId?: number): number {
    const r = taskId === undefined ? this.db.run("DELETE FROM history_entries") : this.db.run("DELETE FROM history_entries WHERE task_id = ?", [taskId]);
    return r.changes;
  }
}
