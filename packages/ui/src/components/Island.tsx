import { useCallback, useEffect, useRef, useState } from "react";
import { api, subscribe } from "../api";
import { actions } from "../actions";
import { agentActivityText, pickLatestAgentTask } from "../agentActivity";
import type { AgentTaskView } from "../types";
import {
  COMPOSER_HELP,
  COMPOSER_LABEL,
  COMPOSER_MAX_HEIGHT,
  COMPOSER_MIN_HEIGHT,
  COMPOSER_WIDTH,
  composerHeightForText,
  composerKeyAction,
} from "../composerLogic";
import {
  DEFAULT_PRESENCE_PALETTE,
  ISLAND_SURFACE,
  PRESENCE_PALETTES,
  dockZoom,
  glideMarkGeometry,
  glideMarkPaths,
  type PresenceMode,
  type PresencePalette,
} from "../presenceLogic";
import { SettingsPanel } from "./SettingsPanel";
import { IslandPermissionCard } from "./IslandPermissionCard";
import {
  createPermissionWatcher,
  fetchPendingPermission,
  sendPermissionDecision,
} from "../islandPermissionLogic";
import { parseIslandComposerMessage, runIslandVision, VISION_WORKING_TEXT } from "../islandVisionLogic";
import type { PermissionCard } from "../types";

type ExpandMode = "composer" | "settings" | null;

/**
 * Ada (Floating Island) — Cloudglide Presence + OverlayWindows + ComposerField birebir (Yaren karşılığı).
 * Panel 568x216 (çökmüş) / 568x368 (genişlemiş); görünür hap 240x40 (üstte 90 / altta 86 şeffaf pay).
 * Konum KWin kuralıyla verilir (kwin-rules.mjs / [yaren-island]); sürükleme + merkez snap 18 / dikey snap 14
 * ana süreçte (island.mjs) uygulanır. Odak yalnızca composer/settings açıkken alınır.
 */
export function Island() {
  const [expanded, setExpanded] = useState(false);
  const [mode, setMode] = useState<ExpandMode>(null);
  const [presence, setPresence] = useState<PresenceMode>("idle");
  const [palette, setPalette] = useState<PresencePalette>(DEFAULT_PRESENCE_PALETTE);
  const [reduceMotion, setReduceMotion] = useState(false);
  const [text, setText] = useState("");
  const [phase, setPhase] = useState(0);
  const [tick, setTick] = useState(0);
  const [agentTask, setAgentTask] = useState<AgentTaskView | null>(null);
  const [pendingPermission, setPendingPermission] = useState<PermissionCard | null>(null);
  const [visionStatus, setVisionStatus] = useState<string | null>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const dragRef = useRef<{ sx: number; sy: number; wx: number; wy: number } | null>(null);
  const permissionWatcherRef = useRef<ReturnType<typeof createPermissionWatcher> | null>(null);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    document.body.classList.add("island");
    document.title = "Yaren Ada"; // Hyprland/KWin pencere eşlemesi: ana pencereden ayırt edilir
    document.documentElement.style.setProperty("--island-zoom", String(dockZoom(window.innerWidth || 568)));
    api<{ island?: { palette?: PresencePalette; reduceMotion?: boolean } }>("/settings")
      .then((s) => {
        if (s.island?.palette && PRESENCE_PALETTES[s.island.palette]) setPalette(s.island.palette);
        setReduceMotion(s.island?.reduceMotion === true);
      })
      .catch(() => {});
    const un = subscribe((ev, d) => {
      if (ev === "presence") {
        setPresence(d?.mode === "listen" || d?.mode === "voice" ? d.mode : "idle");
      } else if (ev === "tts:start") setPresence("voice");
      else if (ev === "tts:done" || ev === "tts:error" || ev === "tts:cancel") setPresence("idle");
      else if (ev === "settings" && d?.island) {
        if (d.island.palette) setPalette(d.island.palette);
        setReduceMotion(d.island.reduceMotion === true);
      } else if (ev === "agent:task" && d?.task) {
        // FAZ C: sayfa yenilemeden Ada durum satırını güncelle (SSE)
        setAgentTask(d.task as AgentTaskView);
      }
    }, () => {});
    api<{ mode?: string }>("/presence/status")
      .then((s) => setPresence(s.mode === "listen" || s.mode === "voice" ? s.mode : "idle"))
      .catch(() => {});
    // FAZ C: ilk açılışta mevcut ajan görevi (SSE gelmeden önce de durum satırı doğru olsun)
    api<{ tasks?: AgentTaskView[] }>("/agent/tasks")
      .then((r) => {
        const t = pickLatestAgentTask(Array.isArray(r.tasks) ? r.tasks : []);
        if (t) setAgentTask(t);
      })
      .catch(() => {});
    const offMode = window.yaren?.onIslandMode((m) => {
      setExpanded(!!m?.expanded);
      if (!m?.expanded) setMode(null);
    });
    const offBounds = window.yaren?.onIslandBounds(() => {});
    const t = setInterval(() => setTick((x) => x + 1), reduceMotion ? 1000 : 90);
    return () => {
      un();
      offMode?.();
      offBounds?.();
      clearInterval(t);
      document.body.classList.remove("island");
    };
  }, [reduceMotion]);

  // Vision durumu ("ekrana bakıyorum" / sonuç özeti) gösterilirken pencere görünür ve üstte kalsın.
  useEffect(() => {
    if (visionStatus) window.yaren?.islandKeepVisible();
  }, [visionStatus]);

  // SSE aboneliği tek: boot() idempotent; burada bir kez açılır, unmount'ta bırakılır.
  useEffect(() => actions.boot(), []);

  // Bekleyen izinleri düzenli aralıkla yokla; daemon kapalıysa sessizce boş kal.
  useEffect(() => {
    const watcher = createPermissionWatcher({
      fetchPending: () => fetchPendingPermission(api),
      decide: (id, decision) => sendPermissionDecision(id, decision, api),
      onChange: (card) => setPendingPermission(card),
    });
    permissionWatcherRef.current = watcher;
    watcher.start();
    return () => {
      watcher.stop();
      if (permissionWatcherRef.current === watcher) permissionWatcherRef.current = null;
    };
  }, []);

  const decidePermission = useCallback((decision: "allow" | "deny") => {
    void permissionWatcherRef.current?.decide(decision);
  }, []);

  useEffect(() => {
    if (reduceMotion) return;
    const raf = requestAnimationFrame(() => setPhase((p) => p + 0.12));
    return () => cancelAnimationFrame(raf);
  }, [tick, reduceMotion]);

  const close = useCallback(() => {
    setMode(null);
    setText("");
    window.yaren?.islandComposer(false);
  }, []);

  const openComposer = useCallback(() => {
    setMode("composer");
    window.yaren?.islandComposer(true);
    setTimeout(() => areaRef.current?.focus(), 60);
  }, []);

  const openSettings = useCallback(() => {
    setMode("settings");
    window.yaren?.islandOpenSettings();
  }, []);

  // Esc her ekranda: açık ada ayarları / composer kapanır → hiçbir ekranda kilitlenme yok.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (!expanded && !mode) return;
      e.preventDefault();
      close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded, mode, close]);

  function submit() {
    const t = text.trim();
    if (!t) return;
    const parsed = parseIslandComposerMessage(t);
    setText("");
    close();
    if (parsed.kind === "vision") {
      setVisionStatus(VISION_WORKING_TEXT);
      void runIslandVision(parsed.goal, api, (status) => {
        if (aliveRef.current) setVisionStatus(status);
      });
      return;
    }
    actions.send(parsed.text).catch(() => {});
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    const act = composerKeyAction({ key: e.key, shiftKey: e.shiftKey, composing: e.nativeEvent.isComposing });
    if (act === "dismiss") {
      e.preventDefault();
      close();
    } else if (act === "submit") {
      e.preventDefault();
      submit();
    } else if (act === "newline") {
      e.preventDefault();
      setText((v) => v + "\n");
    }
  }

  /* ---- sürükleme (çökmüşte her yer; genişlemişte yalnız üst 62 şerit — ana süreç doğrular) ---- */
  function dragStart(e: React.PointerEvent<HTMLElement>) {
    if (e.button !== 0) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const localY = e.clientY - rect.top + (expanded ? 0 : 90);
    window.yaren?.islandDragStart(localY);
    dragRef.current = { sx: e.clientX, sy: e.clientY, wx: window.screenX || 0, wy: window.screenY || 0 };
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch { /* pointer capture desteklenmiyorsa sürükleme yine çalışır */ }
  }
  function dragMove(e: React.PointerEvent<HTMLElement>) {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.sx;
    const dy = e.clientY - d.sy;
    window.yaren?.islandDragMove(d.wx + dx, d.wy + dy, dx, dy);
  }
  function dragEnd() {
    if (!dragRef.current) return;
    dragRef.current = null;
    window.yaren?.islandDragEnd();
  }
  function onDragKey(e: React.KeyboardEvent<HTMLElement>) {
    if (e.key === "Escape" && dragRef.current) {
      dragRef.current = null;
      window.yaren?.islandDragCancel();
      e.stopPropagation();
    }
  }

  const openForMark = presence === "idle" ? 0.62 : 1;
  const geo = glideMarkGeometry(openForMark, reduceMotion ? 0 : phase);
  const paths = glideMarkPaths(openForMark, null);
  const paletteSwatch = PRESENCE_PALETTES[palette]?.swatch ?? PRESENCE_PALETTES.Graphite.swatch;
  const activity = visionStatus ?? agentActivityText(agentTask);

  return (
    <div className="island-root" data-expanded={expanded ? "true" : "false"} onKeyDown={onDragKey} tabIndex={-1}>
      {pendingPermission && <IslandPermissionCard card={pendingPermission} onDecide={decidePermission} />}
      {!expanded && (
        <div
          className="island-pill"
          role="button"
          aria-label="Yaren Ada"
          title="Tıkla: yaz · Sağ tık: Ayarlar · Sürükle: taşı"
          onClick={openComposer}
          onContextMenu={(e) => {
            e.preventDefault();
            openSettings();
          }}
          onPointerDown={dragStart}
          onPointerMove={dragMove}
          onPointerUp={dragEnd}
          onPointerCancel={dragEnd}
        >
          <span className="island-surface" aria-hidden="true" style={{ background: ISLAND_SURFACE.fill }} />
          <span className={`island-icon left ${presence !== "idle" ? "live" : ""}`} aria-hidden="true">
            ●
          </span>
          <svg
            className="island-mark"
            viewBox="0 0 100 80"
            width={64}
            height={40}
            aria-hidden="true"
            style={{ transform: `scale(${geo.scale})`, transformOrigin: "50% 50%" }}
          >
            {paths.map((d, i) => (
              <path key={i} d={d} stroke={paletteSwatch} strokeWidth={1.9} strokeLinecap="round" fill="none" opacity={presence === "idle" ? 0.72 : 1} />
            ))}
          </svg>
          <span className={`island-icon right ${presence !== "idle" ? "live" : ""}`} aria-hidden="true">
            ■
          </span>
        </div>
      )}

      {/* FAZ C: küçük durum satırı — agent:task SSE ile sayfa yenilemeden güncellenir */}
      {!expanded && activity && (
        <div className="island-activity" role="status" aria-live="polite" title={activity}>
          {activity}
        </div>
      )}

      {expanded && mode !== "settings" && (
        <div className="island-panel" onPointerDown={dragStart} onPointerMove={dragMove} onPointerUp={dragEnd} onPointerCancel={dragEnd}>
          <div className="island-drag-strip" aria-hidden="true" />
          <div className="island-composer" style={{ width: COMPOSER_WIDTH }}>
            <textarea
              ref={areaRef}
              className="island-composer-field"
              aria-label={COMPOSER_LABEL}
              title={COMPOSER_HELP}
              placeholder="Message Yaren"
              value={text}
              autoFocus
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
              onKeyDown={onKeyDown}
              onChange={(e) => setText(e.target.value)}
              rows={1}
              style={{
                height: Math.max(COMPOSER_MIN_HEIGHT, Math.min(COMPOSER_MAX_HEIGHT, composerHeightForText(text))),
                fontSize: 17,
                lineHeight: "17px",
                color: "white",
                caretColor: "white",
                paddingLeft: 4,
              }}
            />
          </div>
        </div>
      )}

      {expanded && mode === "settings" && (
        <div className="island-panel settings" onPointerDown={dragStart} onPointerMove={dragMove} onPointerUp={dragEnd} onPointerCancel={dragEnd}>
          <div className="island-drag-strip" aria-hidden="true" />
          <div className="island-settings">
            <SettingsPanel initialTab="general" onClose={close} />
          </div>
        </div>
      )}
    </div>
  );
}
