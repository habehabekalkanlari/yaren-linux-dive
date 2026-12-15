import { actions } from "../actions";
import type { PermissionCard as Card } from "../types";
import { IconShield } from "./Icons";

const ACTION_LABEL: Record<string, string> = {
  click: "Tıklama",
  type: "Klavye",
  exec: "Komut",
  file_write: "Dosya yazma",
  mcp: "MCP aracı",
  mouse_move: "Fare",
};

/** İzin kartı: Reddet → işlem çalışmaz, audit.log'a düşer. */
export function PermissionCard({ card, compact = false }: { card: Card; compact?: boolean }) {
  return (
    <div className="card p-3 flex flex-col gap-2" role="alertdialog" aria-label="İzin isteği">
      <div className="flex items-center gap-2">
        <IconShield size={15} className="text-muted" />
        <span className="label">{ACTION_LABEL[card.action] ?? card.action} izni</span>
        {card.danger && <span className="text-[11px] text-text border border-line rounded px-1.5">riskli</span>}
      </div>
      <div className="text-text font-medium">{card.summary}</div>
      {!compact && (
        <pre className="mono bg-term border border-line rounded-md p-2 max-h-40 overflow-auto whitespace-pre-wrap break-all text-muted">{card.detail}</pre>
      )}
      <div className="flex gap-2 justify-end">
        <button className="btn" onClick={() => actions.decide(card.id, "deny")}>
          Reddet
        </button>
        <button className="btn-primary" onClick={() => actions.decide(card.id, "allow")}>
          İzin ver
        </button>
      </div>
    </div>
  );
}
