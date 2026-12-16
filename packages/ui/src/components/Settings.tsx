import { useEffect, useState } from "react";
import { actions } from "../actions";
import { api } from "../api";
import { useStore } from "../store";
import { IconGear, IconX } from "./Icons";
import { ModelSettings } from "./ModelSettings";
import { ScheduleSettings } from "./ScheduleSettings";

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
  const [voice, setVoice] = useState<{
    ok: boolean;
    reason?: string;
    hint?: string;
    model?: string;
    ear?: { ok: boolean; reason?: string; hint?: string; model?: string };
  } | null>(null);
  const [snap, setSnap] = useState<{ enabled: boolean; live: boolean; mic: { available: boolean; source: string | null; reason: string } } | null>(null);
  useEffect(() => {
    if (!open) return;
    api<Health>("/health").then(setHealth).catch(() => setHealth(null));
    api<{
      ok: boolean;
      reason?: string;
      hint?: string;
      model?: string;
      ear?: { ok: boolean; reason?: string; hint?: string; model?: string };
    }>("/voice/status")
      .then(setVoice)
      .catch(() => setVoice(null));
    api<{ enabled: boolean; live: boolean; mic: { available: boolean; source: string | null; reason: string } }>("/snap/status")
      .then(setSnap)
      .catch(() => setSnap(null));
  }, [open]);
  const toggleSnap = async (on: boolean) => {
    await api("/settings", { body: { snapEnabled: on } }).catch(() => {});
    const st = await api<{ enabled: boolean; live: boolean; mic: { available: boolean; source: string | null; reason: string } }>("/snap/status").catch(() => null);
    if (st) setSnap(st);
  };
  useEffect(() => {
    const onOpen = () => setOpen(true); // "Model yok" butonu → Ayarlar > Model
    window.addEventListener("yaren:open-settings", onOpen);
    return () => window.removeEventListener("yaren:open-settings", onOpen);
  }, []);

  return (
    <>
      <button className="fixed left-2 bottom-2 btn-ghost z-30" title="Ayarlar" onClick={() => setOpen(true)}>
        <IconGear size={15} />
      </button>
      {open && (
        <div className="fixed inset-0 z-40 bg-black/50 flex items-center justify-center" onClick={() => setOpen(false)}>
          <div className="card w-[600px] max-h-[85vh] overflow-y-auto p-5 flex flex-col gap-4" onClick={(e) => e.stopPropagation()}>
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
              <span className="label">Model</span>
              <span className="text-[12px] text-muted">Hangisini seçersen sadece o çalışır; diğerleri kapalı kalır, yedeğe geçilmez.</span>
              <ModelSettings />
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="label">Zamanlanmış görevler</span>
              <ScheduleSettings />
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="label">Parmak şıklatma ile tam ekran</span>
              <label className="flex items-center gap-2 text-[12px] cursor-pointer">
                <input type="checkbox" checked={snap?.enabled === true} onChange={(e) => toggleSnap(e.target.checked)} />
                <span className={snap?.enabled ? "text-text" : "text-muted"}>{snap?.enabled ? "Açık" : "Kapalı (varsayılan)"}</span>
              </label>
              <span className="text-muted text-[12px]">
                Video penceresinde (Chrome / VLC / MPV): ilk şıklatma F11, ikincisi Esc. Dry-run'da sadece plan gösterilir; CANLI modda gerçek tuş gider.
              </span>
              <span className={`mono ${snap?.mic.available ? "text-text" : "text-muted"}`}>
                {snap ? (snap.enabled ? snap.mic.reason : "mikrofon dinlenmiyor (kapalı)") : "…"}
              </span>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="label">Sesli komut (yerel)</span>
              <span className={`mono ${voice?.ear?.ok ? "text-text" : "text-muted"}`}>
                {voice ? (voice.ear?.ok ? `yerel kulak hazır · ${voice.ear.model}` : `yerel kulak: ${voice.ear?.reason ?? "?"}`) : "…"}
              </span>
              {voice && !voice.ear?.ok && voice.ear?.hint && (
                <pre className="mono bg-term border border-line rounded-md p-2 text-muted whitespace-pre-wrap">{voice.ear.hint}</pre>
              )}
              <span className={`mono ${voice?.ok ? "text-text" : "text-muted"}`}>
                {voice ? (voice.ok ? `whisper.cpp hazır · ${voice.model}` : `whisper.cpp: ${voice.reason}`) : "…"}
              </span>
              {voice && !voice.ok && voice.hint && <pre className="mono bg-term border border-line rounded-md p-2 text-muted whitespace-pre-wrap">{voice.hint}</pre>}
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
