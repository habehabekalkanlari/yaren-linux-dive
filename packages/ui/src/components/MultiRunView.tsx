import { useEffect, useState } from "react";
import { actions } from "../actions";
import { api } from "../api";
import { get, useStore } from "../store";
import { DiffText } from "./DiffView";
import { Markdown } from "./Markdown";

type Run = { key: string; label: string; status: string; answer: string; error?: string; proposals: { id: string; path: string }[]; skipped: string[] };
type Multi = { id: string; text: string; runs: Run[]; status: string; chosen: string | null; diffs: Record<string, { id: string; path: string; diff: string; status: string }[]> };

const STATE: Record<string, string> = { running: "çalışıyor…", chosen: "seçildi", stopped: "durduruldu", done: "seçim bekliyor" };

/** İki sonuç yan yana + diff'leri. [Bunu Kullan] → sadece o sonucun önerileri Kabul/Reddet'e açılır; diğeri asla yazılmaz. */
export function MultiRunView({ id }: { id: string }) {
  const tick = useStore((s) => s.multiTick);
  const [m, setM] = useState<Multi | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api<Multi>(`/multirun/${id}`).then(setM).catch(() => setM(null));
  }, [id, tick]);
  if (!m) return null;

  async function choose(key: string) {
    setErr(null);
    try {
      await api(`/multirun/${id}/choose`, { body: { key } });
      setM(await api<Multi>(`/multirun/${id}`));
      actions.setDrawer("diff");
      const sid = get().activeId;
      if (sid) await actions.open(sid);
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 text-[12px] text-muted">
        <span className="label">Çoklu çalıştırma</span>
        <span>{STATE[m.status] ?? m.status}</span>
        {m.status === "running" && (
          <button className="btn-ghost h-6" onClick={() => api(`/multirun/${id}/stop`, { body: {} })}>
            Durdur
          </button>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2">
        {m.runs.map((r) => {
          const chosen = m.chosen === r.key;
          const dropped = !!m.chosen && !chosen;
          const tag = r.status === "running" ? "çalışıyor…" : r.status === "error" ? "hata" : r.status === "stopped" ? "durdu" : chosen ? "kullanılıyor" : dropped ? "kullanılmadı" : "";
          return (
            <div key={r.key} className={`card p-3 flex flex-col gap-2 min-w-0 ${dropped ? "opacity-50" : ""} ${chosen ? "border-muted" : ""}`}>
              <div className="flex items-center gap-2">
                <span className="mono text-text truncate flex-1">{r.label}</span>
                <span className="text-[11px] text-muted">{tag}</span>
              </div>
              {r.error ? (
                <span className="mono text-text text-[12px] break-all">{r.error}</span>
              ) : (
                <div className="max-h-64 overflow-auto text-[12.5px]">
                  <Markdown text={r.answer || "…"} />
                </div>
              )}
              {(m.diffs[r.key] ?? []).map((p) => (
                <div key={p.id} className="border border-line rounded-md overflow-hidden">
                  <div className="mono text-[11px] px-2 h-6 flex items-center border-b border-line text-muted">{p.path}</div>
                  <DiffText diff={p.diff} className="p-2 max-h-48 text-[11px]" />
                </div>
              ))}
              {r.skipped.length > 0 && <span className="text-[11px] text-muted">Çalıştırılmadı: {r.skipped.join(", ")}</span>}
              {!m.chosen && m.status !== "running" && r.status === "done" && (
                <button className="btn-primary self-start" onClick={() => choose(r.key)}>
                  Bunu Kullan
                </button>
              )}
            </div>
          );
        })}
      </div>
      {err && <span className="text-[12px] text-text">{err}</span>}
    </div>
  );
}
