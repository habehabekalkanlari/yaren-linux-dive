import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore, TASK_STATES, containsSecret, memoryPath, scopeTaskId } from "../src/memory";

function tmpStore() {
  const dir = mkdtempSync(join(tmpdir(), "yaren-mem-"));
  const path = memoryPath(dir);
  const store = new MemoryStore(path);
  return { dir, path, store };
}

describe("Tasarım — MemoryStore (SQLite şeması birebir)", () => {
  test("şema: WAL, FTS5, tablolar + UNIQUE(task_id,scope_kind,key_path)", () => {
    const { store, path } = tmpStore();
    store.close();
    const db = new Database(path);
    expect(db.query<{ journal_mode: string }, []>("PRAGMA journal_mode").get()?.journal_mode).toBe("wal");
    const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type IN ('table','view')").all().map((r) => r.name);
    for (const t of ["tasks", "note_files", "history_entries", "note_search"]) expect(tables).toContain(t);
    const cols = (t: string) => db.query<{ name: string }, []>(`PRAGMA table_info(${t})`).all().map((r) => r.name);
    expect(cols("tasks")).toEqual(["id", "title", "state", "last_summary", "created_at", "updated_at"]);
    expect(cols("note_files")).toEqual(["id", "task_id", "scope_kind", "key_path", "content", "created_at", "updated_at"]);
    expect(cols("history_entries")).toEqual(["id", "task_id", "role", "text", "created_at"]);
    const sqlOf = (n: string) => db.query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE name = ?").get(n)?.sql ?? "";
    expect(sqlOf("note_files")).toContain("UNIQUE(task_id, scope_kind, key_path)");
    expect(sqlOf("note_search")).toContain("fts5(record_id UNINDEXED, key_path, content");
    db.close();
  });

  test("görev durumları: active/paused/interrupted/completed; latestResumableTask tamamlananı atlar", () => {
    expect(TASK_STATES).toEqual(["active", "paused", "interrupted", "completed"]);
    const { store } = tmpStore();
    try {
      const a = store.createTask("ilk");
      const b = store.createTask("ikinci");
      expect(a.state).toBe("active");
      expect(store.updateTask(a.id, { state: "completed" })?.state).toBe("completed");
      expect(store.updateTask(b.id, { state: "interrupted" })?.state).toBe("interrupted");
      expect(store.latestResumableTask()?.id).toBe(b.id);
      expect(store.updateTask(b.id, { state: "completed" })?.state).toBe("completed");
      expect(store.latestResumableTask()).toBeNull();
      expect(store.updateTask(9999, { state: "active" })).toBeNull();
    } finally {
      store.close();
    }
  });

  test("kapsamlar: preference/global → task_id=0; task(id) → task_id>0; UNIQUE upsert + FTS arama", () => {
    expect(scopeTaskId("preference")).toBe(0);
    expect(scopeTaskId("global")).toBe(0);
    expect(scopeTaskId("task", 0)).toBeNull();
    expect(scopeTaskId("task", 5)).toBe(5);
    const { store } = tmpStore();
    try {
      const t = store.createTask("görev");
      expect(store.setNote("preference", "dil", "Türkçe").ok).toBe(true);
      expect(store.setNote("global", "tema", "koyu").ok).toBe(true);
      expect(store.setNote("task", "hedef", "terminali aç")).toEqual({ ok: false, error: "invalidScope" });
      const n = store.setNote("task", "hedef", "terminali aç", t.id);
      expect(n.ok).toBe(true);
      const upd = store.setNote("preference", "dil", "Türkçe ve İngilizce");
      expect(upd.ok && upd.note.content).toBe("Türkçe ve İngilizce");
      expect(store.notes({ scope: "preference" })).toHaveLength(1);
      expect(store.notes({ scope: "task", taskId: t.id })).toHaveLength(1);
      expect(store.searchNotes("terminali").some((r) => r.key_path === "hedef")).toBe(true);
      expect(store.searchNotes("")).toEqual([]);
      const id = n.ok ? n.note.id : 0;
      const edited = store.updateNote(id, "terminale git");
      expect(edited.ok && edited.note.content).toBe("terminale git");
      expect(store.forgetNote(id)).toBe(true);
      expect(store.searchNotes("terminale")).toEqual([]);
      store.setNote("global", "a", "bir");
      store.setNote("global", "b", "iki");
      expect(store.clearScope("global")).toBe(3); // tema + a + b
      expect(store.notes({ scope: "global" })).toEqual([]);
    } finally {
      store.close();
    }
  });

  test("gizli bilgi filtresi: sk-, ghp_, AIza, PRIVATE KEY reddedilir; geçmiş yalnız metin", () => {
    expect(containsSecret("anahtar sk-abc123456789")).toBe(true);
    expect(containsSecret("ghp_abcdefghij123456")).toBe(true);
    expect(containsSecret("AIzaSyD-1234567890")).toBe(true);
    expect(containsSecret("-----BEGIN RSA PRIVATE KEY-----")).toBe(true);
    expect(containsSecret("merhaba dünya")).toBe(false);
    const { store } = tmpStore();
    try {
      const t = store.createTask("gizli test");
      expect(store.setNote("task", "not", "sk-abc123456789", t.id)).toEqual({ ok: false, error: "secretRejected" });
      expect(store.notes()).toHaveLength(0);
      expect(store.addHistory({ taskId: t.id, role: "user", text: "ghp_abcdefghij123456" })).toEqual({ ok: false, error: "secretRejected" });
      expect(store.addHistory({ taskId: t.id, role: "user", text: "data:image/png;base64,AAAA" })).toEqual({ ok: false, error: "screenshotRejected" });
      const ok = store.addHistory({ taskId: t.id, role: "user", text: "terminali aç" });
      expect(ok.ok).toBe(true);
      expect(store.history(t.id)).toHaveLength(1);
      expect(store.forgetHistory(ok.ok ? ok.entry.id : 0)).toBe(true);
      expect(store.history(t.id)).toEqual([]);
    } finally {
      store.close();
    }
  });
});
