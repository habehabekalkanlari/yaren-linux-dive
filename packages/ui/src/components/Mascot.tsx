import { useCallback, useEffect, useRef, useState } from "react";
import { api, subscribe } from "../api";
import {
  GREETING,
  MASCOT_STATE,
  SUBTITLE_MS,
  headPose,
  isDoubleEsc,
  isMascotState,
  pausedByPointer,
  shortenSubtitle,
  type MascotState,
  type Pose,
} from "../mascotLogic";

type Bounds = { x: number; y: number; width: number; height: number };
type Cursor = { x: number; y: number; at: number };

/**
 * Kask maskotu — tasarım ~/Yaren-mascot/index.html'deki robot kafası korunur (anten, kask, kulaklar,
 * LED gözler, ağız). Cam efektli yuvarlak kare çerçeve: zemin #202020, yüzey #2c2c2c, kenarlık #383838,
 * vurgu #ff7b00; parlak beyaz/neon yok. LED durumları: Listening yeşil yanıp söner, Working turuncu
 * döner, Completed yeşil sabit, Error kırmızı, Sleep sönük + gözler kapalı. Knight Rider taraması boşta.
 */
function RobotSvg({ pose }: { pose: Pose }) {
  return (
    <svg className="robot-svg" viewBox="0 0 260 300" preserveAspectRatio="xMidYMid meet" aria-hidden="true" style={{ transform: `rotate(${pose.tilt}deg)` }}>
      {/* anten (var olan tasarım) */}
      <g className="robot-antenna" style={{ transformBox: "fill-box", transformOrigin: "50% 100%" }}>
        <line x1="130" y1="58" x2="130" y2="26" stroke="#9a9a9a" strokeWidth="4" strokeLinecap="round" />
        <circle cx="130" cy="20" r="8" fill="#ff7b00" />
      </g>
      {/* kask baş */}
      <rect x="30" y="58" width="200" height="180" rx="48" fill="#2c2c2c" stroke="#383838" strokeWidth="2" />
      <rect x="46" y="78" width="168" height="130" rx="36" fill="#202020" />
      {/* kulaklar */}
      <rect x="14" y="120" width="16" height="50" rx="8" fill="#383838" />
      <rect x="230" y="120" width="16" height="50" rx="8" fill="#383838" />
      {/* LED gözler — durum rengi; fare yönünde hafif kayar */}
      <g className="robot-eyes" style={{ transform: `translate(${pose.eyeX * 7}px, ${pose.eyeY * 5}px)` }}>
        <circle className="robot-glow" cx="92" cy="128" r="24" />
        <circle className="robot-glow" cx="168" cy="128" r="24" />
        <circle className="robot-led" cx="92" cy="128" r="12" />
        <circle className="robot-led" cx="168" cy="128" r="12" />
      </g>
      {/* Sleep: gözler kapalı */}
      <g className="robot-sleep-eyes">
        <line x1="74" y1="128" x2="110" y2="128" stroke="#9a9a9a" strokeWidth="5" strokeLinecap="round" />
        <line x1="150" y1="128" x2="186" y2="128" stroke="#9a9a9a" strokeWidth="5" strokeLinecap="round" />
      </g>
      {/* ağız — konuşurken açılıp kapanır */}
      <g className="robot-mouth">
        <rect className="robot-mouth-closed" x="98" y="170" width="64" height="8" rx="4" />
        <ellipse className="robot-mouth-open" cx="130" cy="176" rx="30" ry="14" />
      </g>
    </svg>
  );
}

export function Mascot() {
  const [state, setState] = useState<MascotState>("idle");
  const [speech, setSpeech] = useState(""); // balon: kısa konuşma (Merhaba abi) ya da durum etiketi
  const [subtitle, setSubtitle] = useState(""); // maskotun altındaki altyazı (3 sn)
  const [cursor, setCursor] = useState<Cursor | null>(null);
  const [bounds, setBounds] = useState<Bounds | null>(null);
  const [settings, setSettings] = useState({ sound: true, size: 96 });
  const [waiting, setWaiting] = useState(false); // izin kartı bekleniyor → sakin
  const [dragging, setDragging] = useState(false);
  const [, setTick] = useState(0);
  const speechTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const subTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const escAt = useRef<number | null>(null);
  const suppressClick = useRef(false);
  const drag = useRef<{
    startClientX: number;
    startClientY: number;
    startBounds: Bounds;
    startCursor: Cursor | null;
    accumX: number;
    accumY: number;
    moved: boolean;
    lastSent: number;
  } | null>(null);

  /** Üstteki balon: yalnızca kısa konuşma (merhaba) — 3 saniye görünür. */
  const showSpeech = useCallback((text: string) => {
    const s = shortenSubtitle(text);
    if (!s) return;
    setSpeech(s);
    if (speechTimer.current) clearTimeout(speechTimer.current);
    speechTimer.current = setTimeout(() => setSpeech(""), SUBTITLE_MS);
  }, []);

  /** Alttaki altyazı: cevaplar (uzun metin kısaltılır; tam hali logda) — 3 saniye görünür. */
  const showSubtitle = useCallback((text: string) => {
    const s = shortenSubtitle(text);
    if (!s) return;
    setSubtitle(s);
    if (subTimer.current) clearTimeout(subTimer.current);
    subTimer.current = setTimeout(() => setSubtitle(""), SUBTITLE_MS);
  }, []);

  // Durum + SSE olayları + pencere konumu
  useEffect(() => {
    document.body.classList.add("mascot");
    let alive = true;
    api<{ state?: MascotState; cursor?: { ok: boolean; x: number; y: number; at: number }; settings?: { size: number; sound: boolean } }>("/mascot/status")
      .then((s) => {
        if (!alive) return;
        if (isMascotState(s.state)) setState(s.state);
        if (s.cursor?.ok) setCursor({ x: s.cursor.x, y: s.cursor.y, at: s.cursor.at });
        if (s.settings) setSettings({ sound: s.settings.sound !== false, size: s.settings.size || 96 });
      })
      .catch(() => {});
    const un = subscribe(
      (ev, d) => {
        if (ev === "mascot:state" && isMascotState(d?.state)) setState(d.state);
        else if (ev === "mascot:say" && typeof d?.text === "string") showSubtitle(d.text);
        else if (ev === "mascot:cursor" && typeof d?.x === "number" && typeof d?.y === "number")
          setCursor({ x: d.x, y: d.y, at: Number(d.at) || Date.now() });
        else if (ev === "settings" && d?.mascot) setSettings({ sound: d.mascot.sound !== false, size: d.mascot.size || 96 });
        else if (ev === "hello") setWaiting(Array.isArray(d?.pending) && d.pending.length > 0);
        else if (ev === "permission") setWaiting(true);
        else if (ev === "permission_resolved") setWaiting(false);
      },
      () => {},
    );
    window.yaren?.mascotBounds();
    const offBounds = window.yaren?.onMascotBounds((b) => {
      if (b) setBounds(b);
    });
    const t = setInterval(() => setTick((x) => x + 1), 250); // fare durunca animasyon devam etsin
    return () => {
      alive = false;
      un();
      offBounds?.(); // IPC dinleyicisi remount'ta birikmesin
      clearInterval(t);
      if (speechTimer.current) clearTimeout(speechTimer.current);
      if (subTimer.current) clearTimeout(subTimer.current);
      if (clickTimer.current) clearTimeout(clickTimer.current);
      document.body.classList.remove("mascot");
    };
  }, [showSubtitle]);

  // Esc Esc → Sleep (killswitch)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      const now = performance.now();
      if (isDoubleEsc(escAt.current, now)) {
        escAt.current = null;
        window.yaren?.mascotStop();
        setState("sleep");
      } else escAt.current = now;
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const st = MASCOT_STATE[state];
  const center = bounds
    ? { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
    : { x: window.screenX + window.innerWidth / 2, y: window.screenY + window.innerHeight / 2 };
  const pose = headPose(cursor, center);
  const paused = pausedByPointer(cursor?.at, Date.now()) || waiting || dragging;
  const bubble = speech || st.label || "";
  const talking = !!speech;

  function greet() {
    // Ses: Piper TTS (tek kuyruk). "Merhaba abi" tek cümle → tek sentez + tek oynatım, kesilmeden.
    // UI thread bloklanmaz (ses daemon'da ayrı süreçte üretilir/oynatılır).
    if (settings.sound) {
      api("/tts/say", { body: { text: GREETING } }).catch(() => {});
    }
    showSpeech(GREETING); // tek yerde: balonda (altta altyazı tekrarı yok)
  }

  function onClick() {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    if (clickTimer.current) clearTimeout(clickTimer.current);
    clickTimer.current = setTimeout(() => {
      clickTimer.current = null;
      greet();
    }, 260); // çift tıkla karışmasın
  }

  function onDoubleClick() {
    if (clickTimer.current) {
      clearTimeout(clickTimer.current);
      clickTimer.current = null;
    }
    window.yaren?.mascotHide(); // çift tık: gizle (tray'den geri aç)
  }

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    const b = bounds ?? { x: window.screenX, y: window.screenY, width: window.innerWidth, height: window.innerHeight };
    drag.current = {
      startClientX: e.clientX,
      startClientY: e.clientY,
      startBounds: b,
      startCursor: cursor,
      accumX: 0,
      accumY: 0,
      moved: false,
      lastSent: 0,
    };
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d) return;
    let nx: number;
    let ny: number;
    if (cursor && d.startCursor) {
      // KWin imleç akışı (mantıksal ekran px) — pencere taşınınca referans bozulmaz
      nx = d.startBounds.x + (cursor.x - d.startCursor.x);
      ny = d.startBounds.y + (cursor.y - d.startCursor.y);
    } else {
      d.accumX += e.movementX || 0;
      d.accumY += e.movementY || 0;
      nx = d.startBounds.x + d.accumX;
      ny = d.startBounds.y + d.accumY;
    }
    if (!d.moved && Math.hypot(e.clientX - d.startClientX, e.clientY - d.startClientY) > 4) {
      d.moved = true;
      setDragging(true);
      if (clickTimer.current) {
        clearTimeout(clickTimer.current);
        clickTimer.current = null;
      }
    }
    if (!d.moved) return;
    const nowMs = performance.now();
    if (nowMs - d.lastSent < 30) return;
    d.lastSent = nowMs;
    setBounds({ ...d.startBounds, x: nx, y: ny });
    window.yaren?.mascotMove(nx, ny);
  }

  function onPointerUp() {
    const d = drag.current;
    drag.current = null;
    if (d?.moved) {
      suppressClick.current = true;
      setTimeout(() => (suppressClick.current = false), 80);
      setDragging(false);
      window.yaren?.mascotBounds();
    }
  }

  const frameSize = Math.max(56, Math.min(160, settings.size));

  return (
    <div className="mascot-root" data-state={state}>
      <div className={`mascot-bubble ${bubble ? "show" : ""}`} role="status">
        {bubble}
      </div>
      <div
        className={`mascot-frame ${paused ? "paused" : ""} ${talking ? "talking" : ""} ${dragging ? "dragging" : ""}`}
        data-led={st.mode}
        data-state={state}
        style={{ width: frameSize, height: frameSize, ["--led" as string]: st.led } as React.CSSProperties}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
        onContextMenu={(e) => {
          e.preventDefault();
          window.yaren?.mascotMenu();
        }}
        role="button"
        aria-label="Yaren maskot"
        title="Tıkla: Merhaba abi · Sürükle: taşı · Sağ tık: menü · Çift tık: gizle · Esc Esc: durdur"
      >
        <div className="mascot-glass" aria-hidden="true" />
        <RobotSvg pose={pose} />
        <div className="led-scan" aria-hidden="true" />
        <div className="led-orbit" aria-hidden="true" />
      </div>
      <div className={`mascot-subtitle ${subtitle ? "show" : ""}`} role="status">
        {subtitle}
      </div>
    </div>
  );
}
