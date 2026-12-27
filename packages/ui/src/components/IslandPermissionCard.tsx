import type { PermissionCard as Card } from "../types";

/** Ada izin kartı: özet + detay + İzin Ver / Reddet (mevcut ada hapının üstünde). */
export function IslandPermissionCard({
  card,
  onDecide,
}: {
  card: Card;
  onDecide: (decision: "allow" | "deny") => void;
}) {
  return (
    <div className="island-permission" role="alertdialog" aria-label="İzin isteği">
      <div className="island-permission-summary" title={card.summary}>
        {card.summary}
      </div>
      <pre className="island-permission-detail" title={card.detail}>
        {card.detail}
      </pre>
      <div className="island-permission-actions">
        <button type="button" className="island-permission-btn" aria-label="Reddet" onClick={() => onDecide("deny")}>
          Reddet
        </button>
        <button
          type="button"
          className="island-permission-btn primary"
          aria-label="İzin Ver"
          onClick={() => onDecide("allow")}
        >
          İzin Ver
        </button>
      </div>
    </div>
  );
}
