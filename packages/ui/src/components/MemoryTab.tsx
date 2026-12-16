import { useEffect, useState } from "react";
import { api } from "../api";

type MTask = { id: number; title: string; state: string; updated_at: number };
type MNote = { id: number; task_id: number; scope_kind: string; key_path: string; content: string; updated_at: number };
type MHist = { id: number; task_id: number; role: string; text: string; created_at: number };

/** Memory sekmesi: görevler + notlar + geçmiş; incele, ara, düzenle, tek tek unut, kapsamı temizle. */
export function MemoryTab() {
  const [tasks, setTasks] = useState<MTask[]>([]);
  const [notes, setNotes] = useState<MNote[]>([]);
  const [hist, setHist] = useState<MHist[]>([]);
  const [q, setQ] = useState("");
  const [search, setSearch] = useState<MNote[] | null>(null);
  const [title, setTitle] = useState("");
  const [keyPath, setKeyPath] = useState("");
  const [content, setContent] = useState("");
  const [scope, setScope] = useState<"preference" | "global" | "task">("global");
  const [taskId, setTaskId] = useState(1);
  const [msg, setMsg] = useState("");
  // Satır içi düzenleme — window.prompt (renderer'ı bloklayan modal) kullanılmaz.
  const [edit, setEdit] = useState<{ id: number; content: string } | null>(null);

  const refresh = () => {
    api<{ tasks: MTask[] }>("/memory/tasks").then((r) => setTasks(r.tasks ?? [])).catch(() => {});
    api<{ notes: MNote[] }>("/memory/notes").then((r) => setNotes(r.notes ?? [])).catch(() => {});
    api<{ entries: MHist[] }>("/memory/history").then((r) => setHist(r.entries ?? [])).catch(() => {});
  };
  useEffect(refresh, []);

  async function run(fn: () => Promise<unknown>) {
    try {
      await fn();
      setMsg("");
    } catch (e) {
      setMsg((e as Error).message); // ör. secretRejected
    }
    refresh();
  }
  const addTask = () => title.trim() && run(async () => (await api("/memory/tasks", { body: { title: title.trim() } }), setTitle("")));
  const addNote = () =>
    keyPath.trim() &&
    run(async () => {
      await api("/memory/notes", { body: { scope, keyPath: keyPath.trim(), content, taskId } });
      setKeyPath("");
      setContent("");
    });
  const doSearch = async () => {
    if (!q.trim()) return setSearch(null);
    setSearch((await api<{ notes: MNote[] }>(`/memory/search?q=${encodeURIComponent(q.trim())}`).catch(() => ({ notes: [] }))).notes ?? []);
  };
  const editNote = (n: MNote) => setEdit({ id: n.id, content: n.content });
  const saveEdit = () => {
    const cur = edit;
    if (!cur) return;
    setEdit(null);
    run(() => api(`/memory/notes/${cur.id}`, { method: "PATCH", body: { content: cur.content } }));
  };
  const forgetNote = (id: number) => run(() => api(`/memory/notes/${id}`, { method: "DELETE" }));
  const clearScope = () => run(() => api("/memory/notes/clear", { body: { scope, taskId: scope === "task" ? taskId : 0 } }));
  const setTaskState = (t: MTask, state: string) => run(() => api(`/memory/tasks/${t.id}`, { method: "PATCH", body: { state } }));

  const shown = search ?? notes;
  return (
    <div className="flex flex-col gap-3">
      <div className="text-[12px] text-muted">tasks / note_files / history_entries + FTS5 note_search. Geçmiş yalnız metin; ekran görüntüsü ve sır saklanmaz.</div>
      <div className="flex flex-col gap-1">
        <span className="label">Görevler</span>
        <div className="flex gap-2">
          <input className="input flex-1" placeholder="Görev başlığı" value={title} onChange={(e) => setTitle(e.target.value)} />
          <button className="btn" onClick={addTask}>Ekle</button>
        </div>
        {tasks.map((t) => (
          <div key={t.id} className="flex items-center gap-2 text-[12px]">
            <span className="mono text-muted">#{t.id}</span>
            <span className="flex-1 truncate">{t.title}</span>
            <span className="mono text-muted">{t.state}</span>
            {t.state !== "completed" ? (
              <button className="btn-ghost" onClick={() => setTaskState(t, "completed")}>Bitir</button>
            ) : (
              <button className="btn-ghost" onClick={() => setTaskState(t, "active")}>Aç</button>
            )}
          </div>
        ))}
      </div>
      <div className="flex flex-col gap-1 border-t border-line pt-2">
        <span className="label">Notlar (kapsam: preference / global / task)</span>
        <div className="flex gap-2">
          <select className="input" value={scope} onChange={(e) => setScope(e.target.value as typeof scope)} aria-label="Kapsam">
            <option value="preference">preference</option>
            <option value="global">global</option>
            <option value="task">task</option>
          </select>
          {scope === "task" && <input className="input w-16" type="number" min={1} value={taskId} onChange={(e) => setTaskId(Number(e.target.value))} aria-label="Görev no" />}
          <input className="input flex-1" placeholder="anahtar (key_path)" value={keyPath} onChange={(e) => setKeyPath(e.target.value)} />
        </div>
        <div className="flex gap-2">
          <input className="input flex-1" placeholder="not içeriği" value={content} onChange={(e) => setContent(e.target.value)} />
          <button className="btn" onClick={addNote}>Not ekle</button>
          <button className="btn" onClick={clearScope}>Kapsamı temizle</button>
        </div>
        {msg && <span className="text-[12px] text-text">{msg}</span>}
        <div className="flex gap-2">
          <input className="input flex-1" placeholder="Ara (FTS5)…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && doSearch()} />
          <button className="btn" onClick={doSearch}>Ara</button>
          {search && <button className="btn-ghost" onClick={() => (setSearch(null), setQ(""))}>Temizle</button>}
        </div>
        {shown.map((n) => (
          <div key={n.id} className="flex items-start gap-2 text-[12px]">
            <span className="mono text-muted shrink-0">{n.scope_kind}{n.task_id ? `#${n.task_id}` : ""}</span>
            <span className="mono shrink-0">{n.key_path}</span>
            {edit?.id === n.id ? (
              <>
                <input
                  className="input flex-1"
                  value={edit.content}
                  onChange={(e) => setEdit({ id: n.id, content: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") saveEdit();
                    if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      setEdit(null);
                    }
                  }}
                  aria-label="Not içeriği"
                />
                <button className="btn-ghost" onClick={saveEdit}>Kaydet</button>
                <button className="btn-ghost" onClick={() => setEdit(null)}>İptal</button>
              </>
            ) : (
              <>
                <span className="flex-1 truncate" title={n.content}>{n.content}</span>
                <button className="btn-ghost" onClick={() => editNote(n)}>Düzenle</button>
                <button className="btn-ghost" onClick={() => forgetNote(n.id)}>Unut</button>
              </>
            )}
          </div>
        ))}
        {!shown.length && <span className="text-[12px] text-muted">Not yok.</span>}
      </div>
      <div className="flex flex-col gap-1 border-t border-line pt-2">
        <span className="label">Geçmiş (metin turları)</span>
        {hist.slice(-6).map((h) => (
          <div key={h.id} className="text-[12px] text-muted truncate">
            <span className="mono">{h.role}</span>: {h.text}
          </div>
        ))}
        {!hist.length && <span className="text-[12px] text-muted">Geçmiş boş.</span>}
      </div>
    </div>
  );
}
