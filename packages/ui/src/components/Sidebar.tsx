import { useMemo, useState } from "react";
import { actions } from "../actions";
import { useStore } from "../store";
import type { Session } from "../types";
import { IconBranch, IconFolder, IconPlus } from "./Icons";
import { GlideMark } from "./GlideMark";
import { SessionRow } from "./SessionRow";
import { HistoryList } from "./HistoryList";

type Tab = "sohbetler" | "sabitli" | "iste" | "gecmis" | "projeler";
const TABS: { id: Tab; label: string }[] = [
  { id: "sohbetler", label: "Sohbetler" },
  { id: "sabitli", label: "Sabitli" },
  { id: "iste", label: "İşte" },
  { id: "gecmis", label: "Geçmiş" },
  { id: "projeler", label: "Projeler" },
];

const Empty = ({ text }: { text: string }) => <div className="text-muted text-[12px] px-2 py-3">{text}</div>;

function NewTask({ onDone }: { onDone: () => void }) {
  const [project, setProject] = useState(localStorage.getItem("yaren.lastProject") ?? "");
  const [task, setTask] = useState("");
  const [err, setErr] = useState<string | null>(null);
  async function create() {
    if (!project.trim() || !task.trim()) return;
    try {
      await actions.create({ project: project.trim(), task: task.trim(), title: task.trim() });
      localStorage.setItem("yaren.lastProject", project.trim());
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    }
  }
  return (
    <div className="p-2 border-b border-line flex flex-col gap-1.5">
      <span className="label">Yeni görev (git worktree)</span>
      <input className="input mono" placeholder="/home/emrah/proje" value={project} onChange={(e) => setProject(e.target.value)} />
      <input className="input" placeholder="görev adı" value={task} autoFocus onChange={(e) => setTask(e.target.value)} onKeyDown={(e) => e.key === "Enter" && create()} />
      {err && <span className="text-[12px] text-muted">{err}</span>}
      <div className="flex gap-1.5 justify-end">
        <button className="btn" onClick={onDone} aria-label="Vazgeç">Vazgeç</button>
        <button className="btn-primary" onClick={create} aria-label="Oluştur">Oluştur</button>
      </div>
      <span className="text-[11px] text-muted">~/Yaren-Worktrees/&lt;görev&gt;/ — ana repo kirletilmez</span>
    </div>
  );
}

export function Sidebar() {
  const sessions = useStore((s) => s.sessions);
  const activeId = useStore((s) => s.activeId);
  const [tab, setTab] = useState<Tab>((localStorage.getItem("yaren.tab") as Tab) || "sohbetler");
  const [creating, setCreating] = useState(false);
  const pick = (t: Tab) => (setTab(t), localStorage.setItem("yaren.tab", t));

  const list = useMemo(() => {
    if (tab === "sabitli") return sessions.filter((s) => s.pinned);
    if (tab === "iste") return sessions.filter((s) => s.status && s.status !== "idle");
    return sessions;
  }, [sessions, tab]);

  /** Projeler: ana repo → worktree görevleri ağacı */
  const tree = useMemo(() => {
    const m = new Map<string, Session[]>();
    for (const s of sessions) if (s.project) m.set(s.project, [...(m.get(s.project) ?? []), s]);
    return [...m.entries()];
  }, [sessions]);

  return (
    <aside className="dash-side w-64 shrink-0 flex flex-col min-h-0">
      <div className="dash-side-head h-12 flex items-center justify-between px-3.5">
        <span className="wordmark">
          <GlideMark size={17} />
          Yaren
        </span>
        <div className="flex gap-1">
          <button className="btn-ghost" title="Yeni worktree görevi" aria-label="Yeni worktree görevi" onClick={() => setCreating(true)}>
            <IconBranch size={14} />
          </button>
          <button className="btn-ghost" title="Yeni sohbet" aria-label="Yeni sohbet" onClick={() => actions.create({ title: "Yeni sohbet" })}>
            <IconPlus size={15} />
          </button>
        </div>
      </div>

      <div className="px-2.5 pb-2 pt-2">
        <nav className="seg w-full justify-between" role="tablist" aria-label="Sohbet grupları">
          {TABS.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} className="seg-btn px-2" onClick={() => pick(t.id)}>
              {t.label}
            </button>
          ))}
        </nav>
      </div>

      {creating && <NewTask onDone={() => setCreating(false)} />}

      <div className="flex-1 overflow-y-auto px-2 pb-2 flex flex-col gap-0.5">
        {tab === "gecmis" ? (
          <HistoryList />
        ) : tab === "projeler" ? (
          tree.length === 0 ? (
            <Empty text="Proje yok. Üstteki dal ikonuyla bir worktree görevi oluştur." />
          ) : (
            tree.map(([project, items]) => (
              <div key={project} className="mb-1">
                <div className="flex items-center gap-1.5 px-2.5 h-7 text-muted" title={project}>
                  <IconFolder size={14} />
                  <span className="truncate mono">{project.split("/").pop()}</span>
                </div>
                <div className="pl-2 border-l border-line ml-3.5">
                  {items.map((s) => (
                    <SessionRow key={s.id} s={s} active={s.id === activeId} />
                  ))}
                </div>
              </div>
            ))
          )
        ) : list.length === 0 ? (
          <Empty text={tab === "sabitli" ? "Sabitli iş yok." : tab === "iste" ? "Şu an çalışan ya da bekleyen iş yok." : "Henüz sohbet yok."} />
        ) : (
          list.map((s) => <SessionRow key={s.id} s={s} active={s.id === activeId} />)
        )}
      </div>
    </aside>
  );
}
