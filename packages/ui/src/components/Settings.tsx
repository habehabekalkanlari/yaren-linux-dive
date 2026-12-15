import { useEffect, useState } from "react";
import { actions } from "../actions";
import { api } from "../api";
import { useStore } from "../store";
import { IconGear, IconX } from "./Icons";

type Health = {
  version: string;
  rss_mb: number;
  session_type: string | null;
  providers: { id: string; label: string; up: boolean; models: number; error?: string }[];
  ydotool: { ok: boolean; reason?: string };
  data_dir: string;
  worktree_root: string;
};

/** Ayarlar: kısayol (Alt+Space KRunner ile çakışır → varsayılan Super+Space), sağlayıcı ve ydotool durumu. */
export function Settings() {
  const hotkey = useStore((s) => s.hotkey);
  const [open, setOpen] = useState(false);
  const [val, setVal] = useState(hotkey);
  const [health, setHealth] = useState<Health | null>(null);
  const [hkStatus, setHkStatus] = useState<string | null>(null);

  useEffect(() => setVal(hotkey), [hotkey]);
  useEffect(() => {
    window.yaren?.onHotkeyStatus((s) => setHkStatus(s.ok ? `${s.accel} etkin (${s.via})` : `${s.accel} kaydedilemedi (${s.via})`));
  }, []);
  useEffect(() => {
    if (open) api<Health>("/health").then(setHealth).catch(() => setHealth(null));
  }, [open]);

  return (
    <>
      <button className="fixed left-2 bottom-2 btn-ghost z-30" title="Ayarlar" onClick={() => setOpen(true)}>
        <IconGear size={15} />
      </button>
      {open && (
        <div className="fixed inset-0 z-40 bg-black/50 flex items-center justify-center" onClick={() => setOpen(false)}>
          <div className="card w-[520px] max-h-[80vh] overflow-y-auto p-5 flex flex-col gap-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <span className="font-medium">Ayarlar</span>
              <button className="btn-ghost" onClick={() => setOpen(false)}>
                <IconX size={14} />
              </button>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="label">Dive HUD kısayolu</span>
              <div className="flex gap-2">
                <input className="input mono flex-1" value={val} onChange={(e) => setVal(e.target.value)} placeholder="Super+Space" />
                <button className="btn-primary" onClick={() => actions.setHotkey(val)}>Kaydet</button>
              </div>
              <span className="text-muted text-[12px]">Alt+Space KDE'de KRunner ile çakışır. Örnek: Super+Space, Ctrl+Alt+Space.</span>
              {hkStatus && <span className="text-muted text-[12px]">{hkStatus}</span>}
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="label">Model sağlayıcıları (yedek sırası)</span>
              {health?.providers.map((p) => (
                <div key={p.id} className="flex items-center gap-2 mono">
                  <span className={`size-1.5 rounded-full ${p.up ? "bg-text" : "bg-line"}`} />
                  <span className="w-24">{p.label}</span>
                  <span className="text-muted">{p.up ? `${p.models} model` : p.error}</span>
                </div>
              )) ?? <span className="text-muted">…</span>}
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="label">Fare / klavye (ydotool)</span>
              <span className={`mono ${health?.ydotool.ok ? "text-text" : "text-muted"}`}>
                {health ? (health.ydotool.ok ? "ydotoold hazır" : health.ydotool.reason) : "…"}
              </span>
              {health && !health.ydotool.ok && (
                <pre className="mono bg-term border border-line rounded-md p-2 text-muted">systemctl --user enable --now ydotool</pre>
              )}
            </div>

            {health && (
              <div className="flex flex-col gap-1 mono text-muted">
                <span>veri: {health.data_dir}</span>
                <span>worktree: {health.worktree_root}</span>
                <span>
                  daemon {health.version} · {health.rss_mb} MB · {health.session_type}
                </span>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
