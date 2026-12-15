import { useState } from "react";
import { actions } from "../actions";
import { useStore } from "../store";
import { MODE_LABEL } from "../types";
import { IconShield } from "./Icons";

/**
 * Kalkan butonu: tıklayınca mod döngüsü (Her sefer sor → Güvenlik Ağı → Hepsini kabul et).
 * Sağ tık / uzun menü: Canlı mod anahtarı — yazılı onay ister. Varsayılan KAPALI (dry-run).
 */
export function ShieldMenu() {
  const mode = useStore((s) => s.mode);
  const live = useStore((s) => s.live);
  const [open, setOpen] = useState(false);
  const [confirmText, setConfirmText] = useState("");

  return (
    <div className="relative">
      <button
        className="btn-ghost h-8"
        title={`İzin modu: ${MODE_LABEL[mode]} (tıkla: değiştir, sağ tık: canlı mod)`}
        onClick={() => actions.cycleMode()}
        onContextMenu={(e) => (e.preventDefault(), setOpen((o) => !o))}
      >
        <IconShield size={15} />
        <span className="text-[12px]">{MODE_LABEL[mode]}</span>
        <span className={`text-[11px] border border-line rounded px-1 ${live ? "text-text" : "text-muted"}`}>{live ? "CANLI" : "dry-run"}</span>
      </button>
      {open && (
        <div className="absolute bottom-10 left-0 z-30 card p-3 w-80 flex flex-col gap-2 shadow-xl">
          <span className="label">Canlı fare / klavye</span>
          {live ? (
            <>
              <p className="text-muted text-[12px]">Canlı mod açık. İzin verilen tıklama/yazma gerçekten uygulanır.</p>
              <button className="btn" onClick={() => (actions.setLive(false), setOpen(false))}>
                Dry-run'a dön
              </button>
            </>
          ) : (
            <>
              <p className="text-muted text-[12px]">
                Varsayılan kapalı: ajan sadece plan gösterir. Açarsan her tıklama/yazma yine izin kartından geçer. Onay için <span className="mono text-text">CANLI</span> yaz.
              </p>
              <input className="input mono" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} placeholder="CANLI" />
              <div className="flex gap-2 justify-end">
                <button className="btn" onClick={() => setOpen(false)}>Vazgeç</button>
                <button
                  className="btn-primary"
                  disabled={confirmText !== "CANLI"}
                  onClick={async () => {
                    await actions.setLive(true);
                    setConfirmText("");
                    setOpen(false);
                  }}
                >
                  Canlı modu aç
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
