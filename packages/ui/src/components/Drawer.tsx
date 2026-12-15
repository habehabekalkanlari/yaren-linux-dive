import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { actions } from "../actions";
import { api } from "../api";
import { useStore, type State } from "../store";
import { IconX } from "./Icons";
import { McpPane } from "./McpPane";
import { DiffText } from "./DiffView";
import { ProposalList } from "./ProposalList";

const TerminalPane = lazy(() => import("./TerminalPane")); // xterm sadece açılınca yüklenir (RAM)

const TABS: { id: NonNullable<State["drawer"]>; label: string }[] = [
  { id: "diff", label: "Git Diff" },
  { id: "terminal", label: "Zsh Terminal" },
  { id: "mcp", label: "Local MCP" },
];

/** Sağ çekmece — tek seferde bir sekme açık. */
export function Drawer() {
  const drawer = useStore((s) => s.drawer);
  if (!drawer) return null;
  return (
    <aside className="w-[460px] shrink-0 border-l border-line flex flex-col min-h-0 bg-bg">
      <div className="h-11 flex items-center border-b border-line px-1" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={drawer === t.id} className={`tab ${drawer === t.id ? "tab-active" : ""}`} onClick={() => actions.setDrawer(t.id)}>
            {t.label}
          </button>
        ))}
        <div className="flex-1" />
        <button className="btn-ghost" title="Kapat" onClick={() => actions.setDrawer(null)}>
          <IconX size={14} />
        </button>
      </div>
      <div className="flex-1 min-h-0">
        {drawer === "diff" && <DiffPane />}
        {drawer === "terminal" && (
          <Suspense fallback={<div className="p-3 text-muted">Terminal yükleniyor…</div>}>
            <TerminalPane />
          </Suspense>
        )}
        {drawer === "mcp" && <McpPane />}
      </div>
    </aside>
  );
}

type GitResp = { ok: boolean; branch?: string; files: { path: string; x: string; y: string }[]; diff: string; error?: string; restored?: boolean };

function DiffPane() {
  const activeId = useStore((s) => s.activeId);
  const savedDiff = useStore((s) => s.savedDiff);
  const steps = useStore((s) => s.steps.length);
  const proposalTick = useStore((s) => s.proposalTick);
  const [data, setData] = useState<GitResp | null>(null);
  const load = useCallback(() => {
    if (!activeId) return;
    api<GitResp>(`/git/status?session=${activeId}`).then(setData).catch(() => setData(null));
  }, [activeId]);
  useEffect(load, [load, steps, proposalTick]);

  // Worktree yoksa/silindiyse: son kaydedilen diff.patch (yeniden başlatmada geri gelir)
  const diff = data?.diff || (!data?.ok ? (savedDiff ?? "") : "");
  return (
    <div className="h-full flex flex-col min-h-0">
      <div className="flex items-center gap-2 px-3 h-9 border-b border-line text-[12px] text-muted">
        {data?.ok ? (
          <>
            <span className="mono text-text">{data.branch}</span>
            <span>{data.files.length} dosya</span>
          </>
        ) : (
          <span>
            {data?.error ?? "—"}
            {diff ? " · kayıtlı diff.patch" : ""}
          </span>
        )}
        <div className="flex-1" />
        <button className="btn-ghost h-6" onClick={load}>
          Yenile
        </button>
      </div>
      {activeId && <ProposalList session={activeId} refreshKey={`${proposalTick}-${steps}`} onDecided={load} />}
      <div className="px-3 h-7 flex items-center label border-b border-line">{data?.ok ? "Worktree diff (kabul edilenler)" : "Kayıtlı diff.patch"}</div>
      {data?.ok && data.files.length > 0 && (
        <div className="px-3 py-2 border-b border-line max-h-32 overflow-y-auto">
          {data.files.map((f) => (
            <div key={f.path} className="mono flex gap-2">
              <span className="text-muted w-5">{(f.x + f.y).trim() || "·"}</span>
              <span className="truncate">{f.path}</span>
            </div>
          ))}
        </div>
      )}
      <DiffText diff={diff} className="flex-1 p-3 min-h-24" />
    </div>
  );
}
