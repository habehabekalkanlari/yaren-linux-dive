import { useState } from "react";
import { actions } from "../actions";
import type { Session, SessionStatus } from "../types";
import { IconBranch, IconChat, IconCheck, IconPin, IconTrash, IconX } from "./Icons";

const STATUS: Record<SessionStatus, string> = { running: "Çalışıyor", new: "Yeni cevap", waiting: "Seni bekliyor", idle: "" };

function StatusTag({ s }: { s?: SessionStatus }) {
  if (!s || s === "idle") return null;
  return (
    <span className="shrink-0 text-[11px] text-muted flex items-center gap-1">
      <span className={`inline-block size-1.5 rounded-full bg-muted ${s === "running" ? "animate-pulse" : ""}`} />
      {STATUS[s]}
    </span>
  );
}

/** Satır = 1 iş. Sağda durum: Çalışıyor / Yeni cevap / Seni bekliyor. */
export function SessionRow({ s, active }: { s: Session; active: boolean }) {
  // Satır içi onay — tarayıcı confirm() modalı renderer'ı bloklamaz.
  const [askDelete, setAskDelete] = useState(false);
  return (
    <div
      className={`group flex items-center gap-2 px-2.5 h-8 rounded-xl cursor-pointer ${active ? "bg-hover text-text" : "text-muted hover:bg-hover hover:text-text"}`}
      onClick={() => actions.open(s.id)}
      title={s.goal ? `Hedef: ${s.goal}` : s.title}
    >
      {s.worktree ? <IconBranch size={14} className="shrink-0" /> : <IconChat size={14} className="shrink-0" />}
      <span className="truncate flex-1">{s.title}</span>
      <StatusTag s={s.status} />
      <button
        className="hidden group-hover:inline-flex text-muted hover:text-text"
        title="Bitir → Geçmiş'e taşı"
        onClick={(e) => (e.stopPropagation(), actions.finish(s.id))}
      >
        <IconCheck size={13} />
      </button>
      <button
        className="hidden group-hover:inline-flex text-muted hover:text-text"
        title={s.pinned ? "Sabitlemeyi kaldır" : "Sabitle"}
        onClick={(e) => (e.stopPropagation(), actions.patch(s.id, { pinned: !s.pinned }))}
      >
        <IconPin size={13} />
      </button>
      {askDelete ? (
        <span className="inline-flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
          <span className="text-[11px] text-text">Sil?</span>
          <button
            className="text-muted hover:text-text"
            title="Evet, sil (sadece bu oturum + diff; worktree diskte kalır)"
            onClick={() => {
              setAskDelete(false);
              actions.remove(s.id);
            }}
          >
            <IconCheck size={13} />
          </button>
          <button className="text-muted hover:text-text" title="Vazgeç" onClick={() => setAskDelete(false)}>
            <IconX size={13} />
          </button>
        </span>
      ) : (
        <button className="hidden group-hover:inline-flex text-muted hover:text-text" title="Sil" onClick={(e) => (e.stopPropagation(), setAskDelete(true))}>
          <IconTrash size={13} />
        </button>
      )}
    </div>
  );
}
