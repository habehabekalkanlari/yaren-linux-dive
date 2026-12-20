import { useEffect, useRef, useState } from "react";
import { actions } from "../actions";
import { api } from "../api";
import { useStore } from "../store";
import { ContextBar } from "./TopBar";
import { IconPanel, IconScreen, IconSend, IconShield, IconStop } from "./Icons";
import { PermissionCard } from "./PermissionCard";
import { MODE_LABEL } from "../types";
import { escAction, isRunning, lastTask, runLabel, windowText } from "../hudLogic";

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
  const messages = useStore((s) => s.messages);
  const session = useStore((s) => s.sessions.find((x) => x.id === s.activeId));
  const [task, setTask] = useState("");
  const [capture, setCapture] = useState(true);
  const input = useRef<HTMLInputElement>(null);

  // Görev bu HUD'dan ya da Workspace'ten başlatılmış olabilir → daemon'un oturum durumu da sayılır
  const running = isRunning(streaming, session);
  const lastTaskText = lastTask(messages);
  const last3 = steps.slice(-3);
  const lastLine = draft.split("\n").filter(Boolean).at(-1);

  useEffect(() => {
    actions.pollWindow();
    actions.syncActive();
    api("/context/sniff").catch(() => {}); // Super+Space: context-sniffer bağlamını tazele (pencere + cwd + seçim + git)
    const t = setInterval(() => document.visibilityState === "visible" && actions.pollWindow(), 4000);
    const onFocus = () => {
      actions.pollWindow();
      actions.syncActive(); // Workspace'te seçili oturum → son görev + adımlar güncel
      api("/context/sniff").catch(() => {});
      input.current?.focus();
    };
    window.addEventListener("focus", onFocus);
    input.current?.focus();
    return () => (clearInterval(t), window.removeEventListener("focus", onFocus));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      if (escAction(running) === "stop") actions.stop();
      else onWorkspace(); // Esc: HUD'u gizlemekle kalma → Workspace'e dön (her ekranda geri)
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [running, onWorkspace]);

  const go = () => {
    if (!task.trim() || running) return;
    actions.send(task.trim(), { capture });
    setTask("");
  };

  return (
    <div className="h-full w-full p-2">
      <div className="h-full w-full rounded-2xl border border-line bg-bg/90 backdrop-blur-md shadow-2xl flex flex-col overflow-hidden">
        <div className="flex items-center gap-2 px-4 h-9 shrink-0 border-b border-line text-[12px]">
          <span className="label">Pencere</span>
          <span className={`truncate flex-1 ${win?.ok ? "text-text" : "text-muted"}`}>
            {windowText(win)}
          </span>
          <span className="text-muted flex items-center gap-1" title="İzin modu">
            <IconShield size={13} /> {MODE_LABEL[mode]}
          </span>
          <span className={`border border-line rounded px-1 text-[11px] ${live ? "text-text" : "text-muted"}`}>{live ? "CANLI" : "dry-run"}</span>
          <ContextBar compact />
        </div>

        <div className="flex items-center gap-2 px-3 py-2 shrink-0">
          <button className={`btn-ghost h-8 ${capture ? "text-text" : ""}`} title={capture ? "Ekran görüntüsü eklenecek" : "Ekran görüntüsü yok"} aria-label="Ekran görüntüsü" onClick={() => setCapture((c) => !c)}>
            <IconScreen size={15} />
          </button>
          <input
            ref={input}
            className="flex-1 bg-transparent outline-none text-[14px] placeholder:text-muted"
            aria-label="Görev"
            placeholder="Görev ver…  (Enter: gönder · Esc: durdur/kapat)"
            value={task}
            onChange={(e) => setTask(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && go()}
          />
          <button className={running ? "btn" : "btn-primary"} onClick={go} disabled={!task.trim() || running} title="Gönder" aria-label="Gönder">
            <IconSend size={14} />
          </button>
          {/* Durdur her zaman yerinde; yalnızca çalışan görev varken etkin */}
          <button className={running ? "btn-primary" : "btn"} onClick={() => actions.stop()} disabled={!running} title="Durdur (Esc)" aria-label="Durdur">
            <IconStop size={14} /> Durdur
          </button>
          <button className="btn" onClick={onWorkspace} title="Workspace'e Geç (Esc)" aria-label="Workspace'e Geç">
            <IconPanel size={14} /> Workspace'e Geç
          </button>
        </div>

        <div className="flex items-center gap-2 px-4 h-7 shrink-0 border-t border-line text-[12px]">
          <span className="label shrink-0">Son görev</span>
          <span className={`truncate flex-1 ${lastTaskText ? "text-text" : "text-muted"}`} title={lastTaskText ?? undefined}>
            {lastTaskText ?? "Henüz görev yok"}
          </span>
          {running && (
            <span className="shrink-0 text-muted flex items-center gap-1">
              <span className="inline-block size-1.5 rounded-full bg-muted animate-pulse" />
              {runLabel(session)}
            </span>
          )}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-4 pt-1 pb-3 flex flex-col gap-1.5">
          {pending[0] && <PermissionCard card={pending[0]} compact />}
          {noModel && !running && <div className="text-text text-[12px] truncate" title={noModel.tried.join("\n")}>Model yok — {noModel.tried[0] ?? "seçili sağlayıcıya bağlanılamadı"}. Cevap üretilmedi.</div>}
          {last3.length === 0 && !streaming && <div className="text-muted text-[12px]">Henüz adım yok.</div>}
          {last3.map((s) => (
            <div key={s.id} className="text-muted text-[12px] truncate" title={s.text}>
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
