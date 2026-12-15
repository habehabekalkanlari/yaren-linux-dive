import { useEffect, useState } from "react";
import { actions } from "../actions";
import { useStore } from "../store";
import { IconCapsule, IconPanel } from "./Icons";

export function ContextBar({ compact = false }: { compact?: boolean }) {
  const ctx = useStore((s) => s.ctx);
  const used = ctx?.used ?? 0;
  const limit = ctx?.limit ?? 8192;
  const pct = Math.min(100, (used / limit) * 100);
  const warn = used > limit;
  return (
    <div className="flex items-center gap-2" title={ctx?.estimated ? "Tahmini token sayısı" : "Modelin bildirdiği token sayısı"}>
      <div className={`${compact ? "w-16" : "w-28"} h-1.5 rounded-full bg-card border border-line overflow-hidden`}>
        <div className="h-full bg-muted" style={{ width: `${pct}%` }} />
      </div>
      <span className={`mono ${warn ? "text-text" : "text-muted"}`}>
        {ctx?.estimated ? "~" : ""}
        {(used / 1000).toFixed(1)}K/{(limit / 1000).toFixed(0)}K
      </span>
      {warn && <span className="text-[11px] text-text border border-line rounded px-1.5">8K üstü — bağlam uzun</span>}
    </div>
  );
}

function GoalEditor() {
  const active = useStore((s) => s.sessions.find((x) => x.id === s.activeId));
  const [val, setVal] = useState(active?.goal ?? "");
  const [edit, setEdit] = useState(false);
  useEffect(() => setVal(active?.goal ?? ""), [active?.id, active?.goal]);
  if (!active) return null;
  if (edit)
    return (
      <input
        className="input h-7 w-72"
        autoFocus
        value={val}
        placeholder="Hedef…"
        onChange={(e) => setVal(e.target.value)}
        onBlur={() => (setEdit(false), val !== active.goal && actions.patch(active.id, { goal: val }))}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") (setVal(active.goal), setEdit(false));
        }}
      />
    );
  return (
    <button className="text-muted hover:text-text truncate max-w-80 text-left" onClick={() => setEdit(true)} title="Hedefi düzenle">
      <span className="label mr-1.5">Hedef</span>
      {active.goal || "belirlenmedi"}
    </button>
  );
}

export function TopBar({ onHud }: { onHud: () => void }) {
  const active = useStore((s) => s.sessions.find((x) => x.id === s.activeId));
  const drawer = useStore((s) => s.drawer);
  const connected = useStore((s) => s.connected);
  return (
    <header className="h-11 shrink-0 border-b border-line flex items-center gap-4 px-4">
      <div className="font-medium truncate max-w-64">{active?.title ?? "Yaren"}</div>
      <GoalEditor />
      <div className="flex-1" />
      {!connected && <span className="text-muted text-[12px]">Daemon bağlantısı yok (127.0.0.1:4096)</span>}
      <ContextBar />
      <div className="flex items-center border border-line rounded-md overflow-hidden" role="tablist" aria-label="Mod">
        <button role="tab" aria-selected className="h-7 px-2.5 text-[12px] text-text border-b-2 border-accent bg-card">
          Workspace
        </button>
        <button role="tab" aria-selected={false} className="h-7 px-2.5 text-[12px] text-muted hover:bg-hover flex items-center gap-1" onClick={onHud}>
          <IconCapsule size={13} /> Dive HUD
        </button>
      </div>
      <button className="btn-ghost" title="Sağ çekmece" onClick={() => actions.setDrawer(drawer ? null : "diff")}>
        <IconPanel size={15} />
      </button>
    </header>
  );
}
