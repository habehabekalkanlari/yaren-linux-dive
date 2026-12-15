import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { actions } from "../actions";
import { api } from "../api";
import { useStore, type State } from "../store";
import { IconX } from "./Icons";
import { McpPane } from "./McpPane";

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

function lineClass(l: string) {
  if (l.startsWith("+") && !l.startsWith("+++")) return "text-text bg-hover";
  if (l.startsWith("-") && !l.startsWith("---")) return "text-muted line-through decoration-line";
  if (l.startsWith("diff ")) return "text-text font-medium mt-2";
  return "text-muted";
}

function DiffPane() {
  const activeId = useStore((s) => s.activeId);
  const savedDiff = useStore((s) => s.savedDiff);
  const steps = useStore((s) => s.steps.length);
  const [data, setData] = useState<GitResp | null>(null);
  const load = useCallback(() => {
    if (!activeId) return;
    api<GitResp>(`/git/status?session=${activeId}`).then(setData).catch(() => setData(null));
  }, [activeId]);
  useEffect(load, [load, steps]);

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
      <pre className="flex-1 overflow-auto bg-term mono p-3 leading-[1.55]">
        {diff ? (
          diff.split("\n").map((l, i) => (
            <div key={i} className={lineClass(l)}>
              {l || " "}
            </div>
          ))
        ) : (
          <span className="text-muted">Değişiklik yok.</span>
        )}
      </pre>
    </div>
  );
}
