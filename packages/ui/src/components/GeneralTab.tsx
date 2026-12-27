import { useEffect, useState } from "react";
import { actions } from "../actions";
import { api } from "../api";
import { useStore } from "../store";
import { ScheduleSettings } from "./ScheduleSettings";

export type IslandSettings = {
  preset: "bottomCenter" | "topCenter";
  palette: string;
  reduceMotion: boolean;
  reduceTransparency: boolean;
  launchAtStartup: boolean;
  trayVisible: boolean;
};

/** General sekmesi: Ada konumu, Başlangıçta çalıştır, Şeffaflık, Hareketi azalt, Tray'de göster (+ mevcut kısayol/snap/zamanlama). */
export function GeneralTab({ island, onIsland, onNote }: { island: IslandSettings | undefined; onIsland: (p: Partial<IslandSettings>) => void; onNote: (m: string) => void }) {
  const hotkey = useStore((s) => s.hotkey);
  const [hk, setHk] = useState(hotkey);
  const [snap, setSnap] = useState<{ enabled: boolean; mic: { available: boolean; reason: string } } | null>(null);
  useEffect(() => setHk(hotkey), [hotkey]);
  useEffect(() => {
    api<{ enabled: boolean; mic: { available: boolean; reason: string } }>("/snap/status")
      .then(setSnap)
      .catch(() => setSnap(null));
  }, []);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <span className="label">Ada konumu</span>
        <div className="flex gap-2">
          <button
            className={`btn ${island?.preset !== "topCenter" ? "btn-primary" : ""}`}
            onClick={() => {
              onIsland({ preset: "bottomCenter" });
              window.yaren?.islandPreset("bottomCenter");
            }}
          >
            Alt orta (bottomCenter)
          </button>
          <button
            className={`btn ${island?.preset === "topCenter" ? "btn-primary" : ""}`}
            onClick={() => {
              onIsland({ preset: "topCenter" });
              window.yaren?.islandPreset("topCenter");
            }}
          >
            Üst orta (topCenter)
          </button>
        </div>
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        <label className="flex items-center gap-2 text-[12px] cursor-pointer">
          <input type="checkbox" checked={island?.launchAtStartup === true} onChange={(e) => onIsland({ launchAtStartup: e.target.checked })} />
          <span>Başlangıçta çalıştır</span>
        </label>
        <label className="flex items-center gap-2 text-[12px] cursor-pointer" title="Reduce Transparency">
          <input type="checkbox" checked={island?.reduceTransparency !== true} onChange={(e) => onIsland({ reduceTransparency: !e.target.checked })} />
          <span>Şeffaflık</span>
        </label>
        <label className="flex items-center gap-2 text-[12px] cursor-pointer" title="Reduce Motion">
          <input type="checkbox" checked={island?.reduceMotion === true} onChange={(e) => onIsland({ reduceMotion: e.target.checked })} />
          <span>Hareketi azalt</span>
        </label>
        <label className="flex items-center gap-2 text-[12px] cursor-pointer">
          <input type="checkbox" checked={island?.trayVisible !== false} onChange={(e) => onIsland({ trayVisible: e.target.checked })} />
          <span>Tray'de göster</span>
        </label>
      </div>
      <div className="flex flex-col gap-1.5 border-t border-line pt-2">
        <span className="label">Composer kısayolu</span>
        <div className="flex gap-2">
          <input className="input mono flex-1" value={hk} onChange={(e) => setHk(e.target.value)} placeholder="Super+Y" />
          <button
            className="btn-primary"
            onClick={async () => {
              await actions.setHotkey(hk).catch(() => {});
              onNote(`Kısayol kaydedildi: ${hk}`);
            }}
          >
            Kaydet
          </button>
        </div>
        <span className="text-muted text-[12px]">Alt+Space KDE'de KRunner, Super+Space Omarchy menüsü ile çakışır. Örnek: Super+Y, Ctrl+Alt+Space.</span>
      </div>
      <div className="flex flex-col gap-1.5 border-t border-line pt-2">
        <span className="label">Parmak şıklatma ile tam ekran</span>
        <label className="flex items-center gap-2 text-[12px] cursor-pointer">
          <input
            type="checkbox"
            checked={snap?.enabled === true}
            onChange={async (e) => {
              await api("/settings", { body: { snapEnabled: e.target.checked } }).catch(() => {});
              const st = await api<{ enabled: boolean; mic: { available: boolean; reason: string } }>("/snap/status").catch(() => null);
              if (st) setSnap(st);
            }}
          />
          <span className={snap?.enabled ? "text-text" : "text-muted"}>{snap?.enabled ? "Açık" : "Kapalı (varsayılan)"}</span>
        </label>
        <span className="mono text-muted">{snap ? (snap.enabled ? snap.mic.reason : "mikrofon dinlenmiyor (kapalı)") : "…"}</span>
      </div>
      <div className="flex flex-col gap-1.5 border-t border-line pt-2">
        <span className="label">Zamanlanmış görevler</span>
        <ScheduleSettings />
      </div>
    </div>
  );
}
