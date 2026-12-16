import { useMemo, useState } from "react";
import { actions } from "../actions";
import { useStore } from "../store";
import type { Session } from "../types";
import { IconBranch, IconChat, IconCheck, IconTrash, IconX } from "./Icons";

const dayKey = (t: number) => new Date(t).toDateString();
function dayLabel(t: number) {
  const d = new Date(t);
  const today = new Date();
  const yest = new Date(Date.now() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return "Bugün";
  if (d.toDateString() === yest.toDateString()) return "Dün";
  return d.toLocaleDateString("tr-TR", { day: "numeric", month: "long", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}
const hhmm = (t: number) => new Date(t).toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" });

/**
 * Geçmiş: bitmiş görevler, tarihe göre. Tıklayınca oturum + mesajlar + hedef + diff.patch geri gelir.
 * Silmek sadece o görevin oturumunu ve diff'ini siler (worktree deposu ve diğer görevler korunur).
 */
export function HistoryList() {
  const history = useStore((s) => s.history);
  const activeId = useStore((s) => s.activeId);
  // Satır içi onay — tarayıcı confirm() modalı renderer'ı bloklamaz.
  const [askId, setAskId] = useState<string | null>(null);
  const groups = useMemo(() => {
    const m = new Map<string, Session[]>();
    for (const s of history) {
      const k = dayKey(s.finished_at ?? s.updated_at);
      m.set(k, [...(m.get(k) ?? []), s]);
    }
    return [...m.values()];
  }, [history]);

  if (!history.length) return <div className="text-muted text-[12px] px-2 py-3">Bitmiş görev yok. Açık bir işi bitirmek için satırdaki ✓ düğmesini kullan.</div>;
  return (
    <>
      {groups.map((items) => (
        <div key={dayKey(items[0].finished_at ?? items[0].updated_at)} className="mb-1">
          <div className="label px-2 h-7 flex items-center">{dayLabel(items[0].finished_at ?? items[0].updated_at)}</div>
          {items.map((s) => (
            <div
              key={s.id}
              className={`group flex items-center gap-2 px-2.5 h-8 rounded-xl cursor-pointer ${s.id === activeId ? "bg-hover text-text" : "text-muted hover:bg-hover hover:text-text"}`}
              onClick={() => actions.restore(s.id)}
              title={`${s.goal ? `Hedef: ${s.goal}\n` : ""}Geri yükle: oturum + mesajlar + hedef + diff`}
            >
              {s.worktree ? <IconBranch size={14} className="shrink-0" /> : <IconChat size={14} className="shrink-0" />}
              <span className="truncate flex-1">{s.title}</span>
              {!!s.pending && <span className="text-[11px] text-muted">{s.pending} öneri</span>}
              <span className="mono text-[11px] text-muted shrink-0">{hhmm(s.finished_at ?? s.updated_at)}</span>
              {askId === s.id ? (
                <span className="inline-flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                  <span className="text-[11px] text-text">Sil?</span>
                  <button
                    className="text-muted hover:text-text"
                    title="Evet, sil (sadece bu oturum + diff)"
                    onClick={() => {
                      setAskId(null);
                      actions.remove(s.id);
                    }}
                  >
                    <IconCheck size={13} />
                  </button>
                  <button className="text-muted hover:text-text" title="Vazgeç" onClick={() => setAskId(null)}>
                    <IconX size={13} />
                  </button>
                </span>
              ) : (
                <button
                  className="hidden group-hover:inline-flex text-muted hover:text-text"
                  title="Bu görevi sil (sadece bu oturum + diff'i)"
                  onClick={(e) => (e.stopPropagation(), setAskId(s.id))}
                >
                  <IconTrash size={13} />
                </button>
              )}
            </div>
          ))}
        </div>
      ))}
    </>
  );
}
