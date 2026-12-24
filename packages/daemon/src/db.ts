import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DB_PATH } from "./config";

export type SessionRow = {
  id: string;
  title: string;
  goal: string;
  project: string | null; // ana repo yolu
  task: string | null; // worktree görev slug'ı
  worktree: string | null; // ~/Yaren-Worktrees/<gorev>/repo
  pinned: number;
  unread: number;
  model: string | null;
  created_at: number;
  updated_at: number;
  finished_at: number | null;
};

export type ProposalRow = {
  id: string;
  session_id: string;
  run_id: string | null;
  path: string;
  old_hash: string | null;
  new_content: string;
  diff: string;
  status: "pending" | "accepted" | "rejected" | "discarded" | "held";
  model: string | null;
  created_at: number;
  decided_at: number | null;
};

export type MessageRow = {
  id: number;
  session_id: string;
  role: "user" | "assistant" | "system" | "step";
  content: string;
  meta: string | null;
  created_at: number;
};

export type PermissionRow = {
  id: string;
  session_id: string | null;
  action: string;
  summary: string;
  detail: string;
  decision: "pending" | "allow" | "deny" | "auto" | "timeout";
  mode: string;
  created_at: number;
  decided_at: number | null;
};

export function openDb(path = DB_PATH) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const fresh = !existsSync(path);
  const db = new Database(path, { create: true, strict: true });
  if (fresh) chmodSync(path, 0o600);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA cache_size = -2000;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      goal TEXT NOT NULL DEFAULT '',
      project TEXT,
      task TEXT,
      worktree TEXT,
      pinned INTEGER NOT NULL DEFAULT 0,
      unread INTEGER NOT NULL DEFAULT 0,
      model TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      meta TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS messages_session ON messages(session_id, id);
    CREATE TABLE IF NOT EXISTS goals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      kind TEXT NOT NULL DEFAULT 'goal',
      text TEXT NOT NULL,
      done INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS permissions (
      id TEXT PRIMARY KEY,
      session_id TEXT,
      action TEXT NOT NULL,
      summary TEXT NOT NULL,
      detail TEXT NOT NULL,
      decision TEXT NOT NULL,
      mode TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      decided_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    -- Ajanın önerdiği dosya değişiklikleri: Kabul Et / Reddet olmadan dosyaya yazılmaz
    CREATE TABLE IF NOT EXISTS proposals (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      run_id TEXT,                 -- çoklu çalıştırma sonucu ise
      path TEXT NOT NULL,          -- worktree'ye göre göreli
      old_hash TEXT,               -- öneri anındaki dosya içeriği (null = yeni dosya)
      new_content TEXT NOT NULL,
      diff TEXT NOT NULL,
      status TEXT NOT NULL,        -- pending | accepted | rejected | discarded | held
      model TEXT,
      created_at INTEGER NOT NULL,
      decided_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS proposals_session ON proposals(session_id, status);
    CREATE TABLE IF NOT EXISTS schedules (
      id TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      time TEXT NOT NULL,          -- HH:MM yerel saat, her gün
      enabled INTEGER NOT NULL DEFAULT 1,
      last_run_date TEXT,          -- YYYY-MM-DD
      session_id TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS multiruns (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      runs TEXT NOT NULL,          -- JSON: [{key, provider, model, label, status, answer, error}]
      status TEXT NOT NULL,        -- running | done | chosen | stopped
      chosen TEXT,
      created_at INTEGER NOT NULL
    );
  `);
  // Göç: bitmiş görev zamanı (Geçmiş)
  const cols = db.query<{ name: string }, []>("PRAGMA table_info(sessions)").all().map((c) => c.name);
  if (!cols.includes("finished_at")) db.exec("ALTER TABLE sessions ADD COLUMN finished_at INTEGER");
  // Daemon kapanırken yarım kalan çoklu çalıştırmalar
  db.run("UPDATE multiruns SET status = 'stopped' WHERE status = 'running'");
  // Daemon çöktüyse askıda kalan izinler kapanır: reddedilmiş sayılır (asla çalışmaz).
  db.run("UPDATE permissions SET decision = 'timeout', decided_at = ? WHERE decision = 'pending'", [Date.now()]);
  return db;
}

export type Db = ReturnType<typeof openDb>;

export function getSetting<T>(db: Db, key: string, fallback: T): T {
  const row = db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get(key);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return fallback;
  }
}

export function setSetting(db: Db, key: string, value: unknown) {
  db.run("INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [
    key,
    JSON.stringify(value),
  ]);
}
