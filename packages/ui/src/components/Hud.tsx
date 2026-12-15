import { useEffect, useRef, useState } from "react";
import { actions } from "../actions";
import { useStore } from "../store";
import { ContextBar } from "./TopBar";
import { IconPanel, IconScreen, IconSend, IconShield, IconStop } from "./Icons";
import { PermissionCard } from "./PermissionCard";
import { MODE_LABEL } from "../types";

/**
 * Dive HUD — yarı saydam yüzen kapsül.
 * Aktif pencere bağlamı (okunamazsa açıkça belirtir), görev kutusu, son 3 adım, Durdur, Workspace'e geç.
 */
export function Hud({ onWorkspace }: { onWorkspace: () => void }) {
  const win = useStore((s) => s.window);
  const steps = useStore((s) => s.steps);
  const streaming = useStore((s) => s.streaming);
  const draft = useStore((s) => s.draft);
  const pending = useStore((s) => s.pending);
  const noModel = useStore((s) => s.noModel);
  const live = useStore((s) => s.live);
  const mode = useStore((s) => s.mode);
  const [task, setTask] = useState("");
  const [capture, setCapture] = useState(true);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    actions.pollWindow();
    const t = setInterval(() => document.visibilityState === "visible" && actions.pollWindow(), 4000);
    const focus = () => (actions.pollWindow(), input.current?.focus());
    window.addEventListener("focus", focus);
    input.current?.focus();
    return () => (clearInterval(t), window.removeEventListener("focus", focus));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") streaming ? actions.stop() : window.yaren?.hideHud();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [streaming]);

  const go = () => {
    if (!task.trim() || streaming) return;
    actions.send(task.trim(), { capture });
    setTask("");
  };

  const last3 = steps.slice(-3);
  const lastLine = draft.split("\n").filter(Boolean).at(-1);

  return (
    <div className="h-full w-full p-2">
      <div className="h-full w-full rounded-2xl border border-line bg-bg/90 backdrop-blur-md shadow-2xl flex flex-col overflow-hidden">
        <div className="flex items-center gap-2 px-4 h-9 border-b border-line text-[12px]">
          <span className="label">Pencere</span>
          <span className={`truncate flex-1 ${win?.ok ? "text-text" : "text-muted"}`}>
            {win ? (win.ok ? `${win.title} · ${win.app}` : win.error) : "okunuyor…"}
          </span>
          <span className="text-muted flex items-center gap-1" title="İzin modu">
            <IconShield size={13} /> {MODE_LABEL[mode]}
          </span>
          <span className={`border border-line rounded px-1 text-[11px] ${live ? "text-text" : "text-muted"}`}>{live ? "CANLI" : "dry-run"}</span>
          <ContextBar compact />
        </div>

        <div className="flex items-center gap-2 px-3 py-2">
          <button className={`btn-ghost h-8 ${capture ? "text-text" : ""}`} title={capture ? "Ekran görüntüsü eklenecek" : "Ekran görüntüsü yok"} onClick={() => setCapture((c) => !c)}>
            <IconScreen size={15} />
          </button>
          <input
            ref={input}
            className="flex-1 bg-transparent outline-none text-[14px] placeholder:text-muted"
            placeholder="Görev ver…  (Enter: gönder · Esc: kapat)"
            value={task}
            onChange={(e) => setTask(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && go()}
          />
          {streaming ? (
            <button className="btn-primary" onClick={() => actions.stop()}>
              <IconStop size={14} /> Durdur
            </button>
          ) : (
            <button className="btn-primary" onClick={go} disabled={!task.trim()}>
              <IconSend size={14} />
            </button>
          )}
          <button className="btn" onClick={onWorkspace} title="Workspace'e geç">
            <IconPanel size={14} /> Workspace
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-4 pb-3 flex flex-col gap-1.5">
          {pending[0] && <PermissionCard card={pending[0]} compact />}
          {noModel && !streaming && <div className="text-text text-[12px]">Model yok — yerel model bulunamadı, cevap üretilmedi.</div>}
          {last3.length === 0 && !streaming && !noModel && <div className="text-muted text-[12px]">Henüz adım yok.</div>}
          {last3.map((s) => (
            <div key={s.id} className="text-muted text-[12px] truncate">
              <span className="mono mr-2">·</span>
              {s.text}
            </div>
          ))}
          {streaming && <div className="text-text text-[12px] truncate">{lastLine || "Düşünüyor…"}</div>}
        </div>
      </div>
    </div>
  );
}
