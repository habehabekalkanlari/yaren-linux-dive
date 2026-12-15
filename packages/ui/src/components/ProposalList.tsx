import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { DiffText } from "./DiffView";

export type Proposal = { id: string; path: string; diff: string; status: string; model: string | null; created_at: number; decided_at: number | null };

const STATUS: Record<string, string> = { accepted: "kabul edildi", rejected: "reddedildi", discarded: "geçersiz", pending: "bekliyor" };

/**
 * Ajanın önerdiği değişiklikler. Her biri: [Kabul Et] / [Reddet].
 * Kabul Et → izin kartı (moda göre) → dosyaya yazılır + audit. Reddet → dosya değişmez + audit.
 */
export function ProposalList({ session, refreshKey, onDecided }: { session: string; refreshKey: unknown; onDecided: () => void }) {
  const [items, setItems] = useState<Proposal[]>([]);
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<Record<string, string>>({});

  const load = useCallback(() => {
    api<{ proposals: Proposal[] }>(`/sessions/${session}/proposals${showAll ? "?all=1" : ""}`)
      .then((r) => setItems(r.proposals))
      .catch(() => setItems([]));
  }, [session, showAll]);
  useEffect(load, [load, refreshKey]);

  async function decide(p: Proposal, kind: "accept" | "reject") {
    setBusy(p.id);
    setErr((e) => ({ ...e, [p.id]: "" }));
    try {
      const r = await fetch(`/proposals/${p.id}/${kind}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.ok === false) setErr((e) => ({ ...e, [p.id]: j.error ?? `HTTP ${r.status}` }));
    } finally {
      setBusy(null);
      load();
      onDecided();
    }
  }

  const pending = items.filter((p) => p.status === "pending");
  if (!items.length && !showAll) return null;
  return (
    <div className="border-b border-line">
      <div className="flex items-center gap-2 px-3 h-9 text-[12px]">
        <span className="label">Önerilen değişiklikler</span>
        <span className="text-muted">{pending.length} bekliyor</span>
        <div className="flex-1" />
        <button className="btn-ghost h-6" onClick={() => setShowAll((v) => !v)}>
          {showAll ? "Sadece bekleyenler" : "Kararları göster"}
        </button>
      </div>
      <div className="flex flex-col gap-2 px-3 pb-3 max-h-[55vh] overflow-y-auto">
        {items.map((p) => (
          <div key={p.id} className="card overflow-hidden">
            <div className="flex items-center gap-2 px-3 h-9 border-b border-line">
              <span className="mono text-text truncate flex-1" title={p.path}>
                {p.path}
              </span>
              {p.model && <span className="mono text-muted text-[11px] truncate max-w-32">{p.model}</span>}
              {p.status === "pending" ? (
                <>
                  <button className="btn h-7" disabled={busy === p.id} onClick={() => decide(p, "reject")}>
                    Reddet
                  </button>
                  <button className="btn-primary h-7" disabled={busy === p.id} onClick={() => decide(p, "accept")}>
                    {busy === p.id ? "İzin bekleniyor…" : "Kabul Et"}
                  </button>
                </>
              ) : (
                <span className="text-[11px] text-muted border border-line rounded px-1.5">{STATUS[p.status] ?? p.status}</span>
              )}
            </div>
            {err[p.id] && <div className="px-3 py-1.5 text-[12px] text-text border-b border-line">{err[p.id]}</div>}
            <DiffText diff={p.diff} className="p-3 max-h-64" />
          </div>
        ))}
        {!items.length && <span className="text-muted text-[12px]">Karar verilmiş öneri yok.</span>}
      </div>
    </div>
  );
}
