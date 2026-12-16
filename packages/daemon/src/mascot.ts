import { unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  drawForAction,
  drawLabel,
  isMascotState,
  normalizeDraw,
  shortenSubtitle,
  type DrawSpec,
  type MascotState,
} from "../../ui/src/mascotLogic";
import { inkDurationMs } from "../../ui/src/spatialInk";
import { run, which } from "./desktop";
import { speakTts } from "./tts";

/**
 * Maskot (FAZ 3) — daemon tarafı: durum, altyazı, çizim komutları ve KWin imleç akışı.
 *
 * - Durum (`mascot:state`) `/events` SSE'sine yayınlanır; maskot penceresi dinler.
 * - Altyazı (`mascot:say`): uzun metin kısaltılır, TAM metin loga yazılır (yaren.log).
 * - Çizim (`mascot:draw`): halka / kutu / ok — mantıksal ekran pikseli; çizim katmanı 1 sn sonra siler.
 * - İmleç (`mascot:cursor`): KDE Wayland'da KWin betiği `workspace.cursorPosChanged` sinyaliyle
 *   journal'a konum basar; burası `journalctl -f` ile okur ve en çok ~20/s yayınlar.
 *   (Electron `screen.getCursorScreenPoint()` Wayland'da 0,0 döndürür — ölçüldü.)
 * - `YAREN_MASCOT_CURSOR=0` imleç akışını, `YAREN_MASCOT_DRAW=0` otomatik çizimi kapatır (test kancası).
 */

export type { MascotState };

type Emitter = (ev: string, data: unknown) => void;
let emit: Emitter | null = null;
export function setMascotEmitter(fn: Emitter | null) {
  emit = fn;
}
function bcast(ev: string, data: unknown) {
  try {
    emit?.(ev, data);
  } catch {}
}

export const MASCOT_STATE_HOLD_MS = 3500;

let state: MascotState = "idle";
let since = Date.now();
let holdTimer: ReturnType<typeof setTimeout> | null = null;
let lastText = "";

export function mascotState(): { state: MascotState; since: number; text: string } {
  return { state, since, text: lastText };
}

/** Maskot durumunu değiştir + yayınla. Completed/Error bir süre sonra idle'a döner. */
export function setMascotState(next: MascotState, opts: { text?: string; hold?: boolean } = {}): MascotState {
  if (!isMascotState(next)) return state;
  if (holdTimer) {
    clearTimeout(holdTimer);
    holdTimer = null;
  }
  const changed = state !== next;
  state = next;
  since = Date.now();
  if (opts.text !== undefined) lastText = opts.text;
  bcast("mascot:state", { state, at: since });
  if (changed) console.log(`[mascot] durum: ${state}`);
  if ((next === "completed" || next === "error") && opts.hold !== false) {
    holdTimer = setTimeout(() => {
      holdTimer = null;
      if (state === next) setMascotState("idle", { text: "", hold: false });
    }, MASCOT_STATE_HOLD_MS);
    (holdTimer as unknown as { unref?: () => void }).unref?.();
  }
  return state;
}

/** Altyazı: kısaltılmış metin yayınlanır, tam metin loga yazılır (detay logda kalır). */
export function mascotSay(text: string): { ok: true; text: string } | { ok: false; error: string } {
  const full = String(text ?? "").trim();
  if (!full) return { ok: false, error: "Metin boş" };
  const short = shortenSubtitle(full);
  console.log(`[mascot] cevap: ${full}`);
  // Ses: Piper TTS (eSpeak yok). Yeni cevap önceki sesi iptal eder (tek kuyruk).
  // Testlerde otomatik konuşmayı kapatmak için YAREN_TTS=0.
  if (process.env.YAREN_TTS !== "0") {
    try {
      speakTts(full);
    } catch {}
  }
  lastText = short;
  bcast("mascot:say", { text: short, at: Date.now() });
  return { ok: true, text: short };
}

let drawSeq = 0;
const DRAW_TTL_MS = 1000;
const recentDraws: { id: string; at: number; spec: DrawSpec; durationMs: number }[] = [];

/** Son 1 saniyedeki çizimler (çizim katmanı açılırken kaçırmasın diye). */
export function activeDraws(): Array<Record<string, unknown>> {
  const now = Date.now();
  while (recentDraws.length && now - recentDraws[0].at > DRAW_TTL_MS) recentDraws.shift();
  return recentDraws.map((d) => ({ id: d.id, at: d.at, durationMs: d.durationMs, ...d.spec }));
}

/** Doğrulanmış çizimi yayınla (SpatialInk süre formülü; çizim katmanı süre sonunda siler). */
export function mascotDraw(spec: DrawSpec): { id: string; spec: DrawSpec } {
  drawSeq += 1;
  const id = `${Date.now().toString(36)}-${drawSeq}`;
  const durationMs = inkDurationMs(spec as { kind: string; r?: number; w?: number; h?: number; from?: { x: number; y: number }; to?: { x: number; y: number } });
  console.log(`[mascot] çizim: ${drawLabel(spec)}`);
  recentDraws.push({ id, at: Date.now(), spec, durationMs });
  if (recentDraws.length > 12) recentDraws.shift();
  bcast("mascot:draw", { id, durationMs, ...spec });
  return { id, spec };
}

/** Ham çizim isteği → doğrula + yayınla. Geçersizse null (tahmin yok). */
export function mascotDrawRaw(raw: unknown): { id: string; spec: DrawSpec } | null {
  const spec = normalizeDraw(raw);
  if (!spec) return null;
  return mascotDraw(spec);
}

/** FAZ 1 aksiyon hedefi (tıklama / fare hareketi) → çizim katmanında göster. */
export function mascotActionDraw(a: { action: string; x?: number; y?: number; target?: string; from?: { x: number; y: number } }) {
  if (process.env.YAREN_MASCOT_DRAW === "0") return;
  if (a.action !== "click" && a.action !== "mouse_move") return;
  if (typeof a.x !== "number" || typeof a.y !== "number") return;
  const spec = drawForAction({ action: a.action, x: a.x, y: a.y, target: a.target, from: a.from });
  mascotDraw(spec);
}

/* ------------------------------ FAZ 2 kulak → maskot ------------------------------ */

export function mascotEarEvent(ev: string, text = "") {
  if (ev === "ready") return setMascotState("listening");
  if (ev === "update") return text.trim() ? setMascotState("working") : state;
  if (ev === "final") {
    const s = setMascotState("completed");
    if (text.trim()) mascotSay(text);
    return s;
  }
  if (ev === "error") {
    const s = setMascotState("error");
    mascotSay(text.trim() || "olmadı abi, bak");
    return s;
  }
  return state;
}

/* ------------------------------ sohbet/ajan → maskot ------------------------------ */

let chatBuf = "";
let chatActive = false;

export function mascotChatStart() {
  chatBuf = "";
  chatActive = true;
  setMascotState("working");
}

export function mascotChatEvent(ev: string, data: unknown) {
  if (!chatActive) return;
  const d = (data ?? {}) as { text?: string; message?: string };
  if (ev === "token" && typeof d.text === "string") chatBuf += d.text;
  else if (ev === "error") {
    chatActive = false;
    setMascotState("error");
    mascotSay(String(d.message ?? "olmadı abi, bak"));
  } else if (ev === "no_model") {
    chatActive = false;
    setMascotState("error");
    mascotSay("Model yok");
  } else if (ev === "done") {
    chatActive = false;
    const text = chatBuf.trim();
    setMascotState("completed");
    if (text) mascotSay(text);
  }
}

/* ------------------------------ imleç akışı (KWin cursorPosChanged) ------------------------------ */

export type CursorInfo = { ok: boolean; x: number; y: number; at: number; moving: boolean };

let cursor: { ok: boolean; x: number; y: number; at: number } = { ok: false, x: 0, y: 0, at: 0 };
let feed: { name: string; file: string; journal: ReturnType<typeof Bun.spawn> } | null = null;
let feedStarting: Promise<{ ok: boolean; reason?: string }> | null = null;
let pendingCursor: { x: number; y: number; at: number } | null = null;
let cursorBcastTimer: ReturnType<typeof setTimeout> | null = null;
const CURSOR_BCAST_MS = 50; // en çok ~20 olay/sn
const CURSOR_MOVING_MS = 250;

export function cursorInfo(): CursorInfo {
  const moving = cursor.ok && Date.now() - cursor.at < CURSOR_MOVING_MS;
  return { ok: cursor.ok, x: cursor.x, y: cursor.y, at: cursor.at, moving };
}

export function cursorFeedActive(): boolean {
  return !!feed;
}

function onCursorUpdate(x: number, y: number) {
  cursor = { ok: true, x: Math.round(x), y: Math.round(y), at: Date.now() };
  pendingCursor = cursor;
  if (cursorBcastTimer) return;
  cursorBcastTimer = setTimeout(() => {
    cursorBcastTimer = null;
    const p = pendingCursor;
    pendingCursor = null;
    if (p) bcast("mascot:cursor", { x: p.x, y: p.y, at: p.at });
  }, CURSOR_BCAST_MS);
  (cursorBcastTimer as unknown as { unref?: () => void }).unref?.();
}

/**
 * KWin betiği `workspace.cursorPosChanged` sinyaline bağlanır ve her harekette journal'a konum basar.
 * (KWin betik çalışma ortamında setTimeout/setInterval yok — ölçüldü; sinyal tabanlı akış kullanılır.)
 */
export async function startCursorFeed(): Promise<{ ok: boolean; reason?: string }> {
  if (feed) return { ok: true };
  if (feedStarting) return feedStarting;
  if (process.env.YAREN_MASCOT_CURSOR === "0") return { ok: false, reason: "kapalı (YAREN_MASCOT_CURSOR=0)" };
  if (process.env.XDG_SESSION_TYPE !== "wayland") return { ok: false, reason: "Wayland değil (KWin imleç akışı yok)" };
  if (!(process.env.XDG_CURRENT_DESKTOP || "").toUpperCase().includes("KDE")) return { ok: false, reason: "KWin değil" };
  if (!which("gdbus") || !which("journalctl")) return { ok: false, reason: "gdbus/journalctl yok" };

  feedStarting = (async () => {
    const token = `YAREN_MCUR_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
    const name = `yaren-mcur-${process.pid}-${token.slice(-8)}`;
    const file = join(tmpdir(), `${name}.js`);
    writeFileSync(
      file,
      [
        "function yarenCurEmit() {",
        "  var p = workspace.cursorPos;",
        `  print(${JSON.stringify(token)} + JSON.stringify({ x: p.x, y: p.y }));`,
        "}",
        "workspace.cursorPosChanged.connect(yarenCurEmit);",
        "yarenCurEmit();",
      ].join("\n") + "\n",
    );
    const journal = Bun.spawn(["stdbuf", "-oL", "journalctl", "--user", "-f", "-n", "0", "-o", "cat", "--no-pager", "-g", token], {
      stdout: "pipe",
      stderr: "ignore",
    });
    const entry = { name, file, journal };
    feed = entry;
    void (async () => {
      try {
        const dec = new TextDecoder();
        let buf = "";
        for await (const chunk of journal.stdout as ReadableStream<Uint8Array>) {
          buf += dec.decode(chunk, { stream: true });
          let i: number;
          while ((i = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, i);
            buf = buf.slice(i + 1);
            const at = line.indexOf(token);
            if (at < 0) continue;
            try {
              const d = JSON.parse(line.slice(at + token.length));
              if (typeof d?.x === "number" && typeof d?.y === "number") onCursorUpdate(d.x, d.y);
            } catch {}
          }
        }
      } catch {}
    })();
    await Bun.sleep(150); // journalctl -f aboneliği otursun
    const load = await run(
      ["gdbus", "call", "--session", "--dest", "org.kde.KWin", "--object-path", "/Scripting", "--method", "org.kde.kwin.Scripting.loadScript", file, name],
      { timeoutMs: 3000 },
    );
    const id = load.stdout.match(/-?\d+/)?.[0];
    if (load.code !== 0 || !id || id === "-1") {
      stopCursorFeed();
      return { ok: false, reason: "KWin betiği yüklenemedi" };
    }
    const r = await run(
      ["gdbus", "call", "--session", "--dest", "org.kde.KWin", "--object-path", `/Scripting/Script${id}`, "--method", "org.kde.kwin.Script.run"],
      { timeoutMs: 3000 },
    );
    if (r.code !== 0) {
      stopCursorFeed();
      return { ok: false, reason: "KWin betiği çalıştırılamadı" };
    }
    for (let i = 0; i < 20 && !cursor.ok; i++) await Bun.sleep(50); // ilk konum gelsin (en çok ~1 sn)
    if (!cursor.ok) {
      stopCursorFeed();
      return { ok: false, reason: "KWin imleç sinyali gelmedi" };
    }
    console.log("[mascot] imleç akışı başladı (KWin cursorPosChanged)");
    return { ok: true };
  })().finally(() => {
    feedStarting = null;
  });
  return feedStarting;
}

export function stopCursorFeed() {
  const f = feed;
  feed = null;
  if (cursorBcastTimer) {
    clearTimeout(cursorBcastTimer);
    cursorBcastTimer = null;
  }
  pendingCursor = null;
  if (f) {
    try {
      f.journal.kill();
    } catch {}
    void run(
      ["gdbus", "call", "--session", "--dest", "org.kde.KWin", "--object-path", "/Scripting", "--method", "org.kde.kwin.Scripting.unloadScript", f.name],
      { timeoutMs: 1500 },
    ).catch(() => {});
    try {
      unlinkSync(f.file);
    } catch {}
    console.log("[mascot] imleç akışı durdu");
  }
  cursor = { ...cursor, ok: false };
}

