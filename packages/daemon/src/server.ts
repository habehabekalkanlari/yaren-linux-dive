/**
 * Yaren Linux Dive daemon — 127.0.0.1:4096
 * HTTP + SSE + WS. Sadece yerel. Bulut / auth / relay / senkron YOK.
 */
import { existsSync } from "node:fs";
import { join, normalize } from "node:path";
import { runAction, validateAction } from "./actions";
import { TicketStore, ensureToken, safeEqual } from "./auth";
import { installLogCapture } from "./logging";
import { AgentTasks, runChat } from "./agent";
import { BriefingService } from "./briefing";
import { audit, tailAudit } from "./audit";
import { listSkills, SLASH_COMMANDS } from "./composer";
import { ALLOWED_HOSTS, ALLOWED_ORIGINS, AUDIT_PATH, CONTEXT_WARN_TOKENS, DATA_DIR, HOST, PORT, UI_DIST, WORKTREE_ROOT } from "./config";
import { getSetting, openDb, setSetting } from "./db";
import { activeWindow, captureScreen, lastPointerPosition, readScreenGeometry, rememberForeignWindow, screenScale, which, ydotoolStatus } from "./desktop";
import { cachedActiveWindowTitle, sniffContext, startWindowWatcher, stopWindowWatcher } from "./context-sniffer";
import { status as gitStatus } from "./git";
import { listAllTools, stopAllMcp } from "./mcp";
import { describeError, listModels } from "./models";
import { testConnection } from "./model_test";
import { activeProvider, getModelConfig, mergeConfig, publicConfig, saveModelConfig } from "./providers";
import { registerSecret } from "./redact";
import { decisionText, isAllowed, MODE_LABEL, MODES, Security, type Mode } from "./security";
import { Sessions } from "./sessions";
import { Proposals } from "./proposals";
import { MultiRuns } from "./multirun";
import { Scheduler } from "./scheduler";
import { matchAndRunSkill, stripWakeWord, transcribe, voiceStatus } from "./voice";
import { earStatus, EarSession, logEarUnavailable, prewarmEar, stopEar } from "./voice-ear";
import { startWake, stopWake } from "./voice-wake";
import { pty } from "./pty-manager";
import { SnapFeature } from "./snap";
import { MemoryStore, NOTE_SCOPES, TASK_STATES, memoryPath, type NoteScope, type TaskState } from "./memory";
import {
  ONBOARDING_STEPS,
  PERMISSION_DECISIONS,
  PERMISSION_ITEMS,
  canCompleteOnboarding,
  detectOnboardingFlow,
  onboardingStepOnSettingsOpen,
  sanitizeCredentialFreeStatus,
} from "./onboarding";
import { SPEC_TIMING, predictSpeculativeIntent, preparePlan, speculativePrewarmEnabled } from "./speculation";
import { classifyConfirmationReply } from "./safety";
import { cancelTts, getEchoState, setTtsEmitter, speakTts, tts, ttsStatus } from "./tts";
import { DEFAULT_ECHO_GRACE_MS, shouldDropTranscript } from "./echo-guard";
import { guideAgentSpeechText, listAtspiWindows, lookupGuide, pressAtspiNode, readAtspiNode, readAtspiWindow, runGuideFlow, typeAtspiNode } from "./guide";
import { PressService, type PressReplyOutcome } from "./press";
import { ReadService } from "./read";
import { TypeService, type TypeReplyOutcome } from "./type";
import { TaskService } from "./task";
import { WorkflowService, WorkflowStore } from "./workflows";

const VERSION = "0.1.0";
/** Yerel token dosyadan okunur/üretilir; süreç yaşamı boyunca sabit kalır. */
const TOKEN = ensureToken(DATA_DIR);
registerSecret(TOKEN); // log/audit/chat redact'inde birebir maskelenir
const tickets = new TicketStore(Number(process.env.YAREN_EVENT_TICKET_TTL_MS) || undefined);
const db = openDb();
const memory = new MemoryStore(memoryPath());
/** İş akışı hafızası: başarılı run_task zincirlerinden öğrenilen tarifler (DATA_DIR/workflows.json). */
const workflows = new WorkflowService(new WorkflowStore(join(DATA_DIR, "workflows.json")));

/* ---------- olay yayını (UI'nın /events SSE aboneleri) ---------- */
const subscribers = new Set<(ev: string, data: unknown) => void>();
const broadcast = (ev: string, data: unknown) => {
  for (const s of subscribers) s(ev, data);
};
setTtsEmitter(broadcast); // Piper TTS olayları (tts:start / sentence / done / cancel / error) /events'e gider

/** Ada (Floating Island) göstergesi için sade durum: idle | listen | voice. */
type PresenceMode = "idle" | "listen" | "voice";
let presenceMode: PresenceMode = "idle";
function setPresence(mode: PresenceMode) {
  if (presenceMode === mode) return;
  presenceMode = mode;
  broadcast("presence", { mode, at: Date.now() });
}

/** Guide sesi: TTS kapalı/hazır değilse sessizce geç; hata üretmez. */
function sayGuide(text: string) {
  if (process.env.YAREN_TTS === "0" || tts.isMuted()) return;
  try {
    if (!ttsStatus().ok) return;
    speakTts(text);
  } catch {}
}

/** Ses: Piper TTS (eSpeak yok). Testlerde YAREN_TTS=0 otomatik konuşmayı kapatır. */
function sayOut(text: string) {
  const t = String(text ?? "").trim();
  if (!t || process.env.YAREN_TTS === "0") return;
  try {
    speakTts(t);
  } catch {}
}
let lastWakeAt = 0;
function onWake(): void {
  const now = Date.now();
  const echo = getEchoState();
  if (tts.isSpeaking() || now - lastWakeAt < 20000) return;
  if (echo.endedAt && now - echo.endedAt < 3000) return;
  lastWakeAt = now;
  broadcast("wake", { at: now });
  setPresence("listen");
  sayOut("efendim abi");
}
startWake(onWake);

/** Sohbet cevabı: token'ları biriktir; bitince/hatada Piper ile oku + ada durumunu güncelle. */
let chatSpeakBuf = "";
let chatSpeakActive = false;
function chatSpeakStart() {
  chatSpeakBuf = "";
  chatSpeakActive = true;
  setPresence("voice");
}
function chatSpeakEvent(ev: string, data: unknown) {
  if (!chatSpeakActive) return;
  const d = (data ?? {}) as { text?: string; message?: string };
  if (ev === "token" && typeof d.text === "string") chatSpeakBuf += d.text;
  else if (ev === "error") {
    chatSpeakActive = false;
    setPresence("idle");
    sayOut(String(d.message ?? "olmadı abi, bak"));
  } else if (ev === "no_model") {
    chatSpeakActive = false;
    setPresence("idle");
    sayOut("Model yok");
  } else if (ev === "done") {
    chatSpeakActive = false;
    setPresence("idle");
    const text = chatSpeakBuf.trim();
    if (text) sayOut(text);
  }
}
const sec = new Security(db, broadcast);
const sessions = new Sessions(db, broadcast);
const proposals = new Proposals(db, broadcast);

/** Guide akışı: lookup + overlay + ses — /guide, press/type ve run_task zinciri aynı fonksiyonu kullanır. */
const guideFlow = (query: string) => runGuideFlow(query, { broadcast, speak: sayGuide, speechText: guideAgentSpeechText });

/** run_task zinciri (pressService/typeService'ten sonra atanır; onExpire closure'ı çağrı anında görür). */
let taskService: TaskService | null = null;

function expiredMessage(base: string, stepNo: number | null): string {
  return stepNo ? `${stepNo}. adımda durdum abi: ${base}` : base;
}

/** press_element: Guide ile bul/işaretle → onay sorusu → AT-SPI DoAction → doğrula. */
const pressService = new PressService({
  lookup: (query) => lookupGuide(query),
  mark: (query, result) => broadcast("guide", { query, ...result }),
  press: (query, target) => pressAtspiNode(query, { target }),
  onExpire: (info) => {
    const stepNo = taskService?.confirmationExpired(info.session, "press") ?? null;
    const msg = expiredMessage("Onay süresi doldu, basmadım abi.", stepNo);
    if (info.session && sessions.get(info.session)) {
      const id = sessions.addMessage(info.session, "step", msg, { kind: "deny" });
      broadcast("step", { session: info.session, id, text: msg, kind: "deny", at: Date.now() });
      sessions.touch(info.session, true);
      sessions.changed();
    }
    sayOut(msg);
  },
});

/** type_element: Guide ile bul/işaretle → onay sorusu → AT-SPI EditableText yaz → geri oku. */
const typeService = new TypeService({
  lookup: (query) => lookupGuide(query),
  mark: (query, result) => broadcast("guide", { query, ...result }),
  write: (query, text, target, enter) => typeAtspiNode(query, text, { target, enter }),
  onExpire: (info) => {
    const stepNo = taskService?.confirmationExpired(info.session, "type") ?? null;
    const msg = expiredMessage("Onay süresi doldu, yazmadım abi.", stepNo);
    if (info.session && sessions.get(info.session)) {
      const id = sessions.addMessage(info.session, "step", msg, { kind: "deny" });
      broadcast("step", { session: info.session, id, text: msg, kind: "deny", at: Date.now() });
      sessions.touch(info.session, true);
      sessions.changed();
    }
    sayOut(msg);
  },
});

/** read_element/read_window: Guide ile bul/işaretle → AT-SPI Text.GetText (onay yok, şifre okunmaz). */
const readService = new ReadService({
  lookup: (query) => lookupGuide(query),
  mark: (query, result) => broadcast("guide", { query, ...result }),
  read: (query, target) => readAtspiNode(query, { target }),
  readWindow: (title) => readAtspiWindow(title),
});

/** run_task: guide/press/type/read adımlarını sırayla çalıştırır; onay beklerken durur. */
const taskServiceRef = new TaskService({
  guide: guideFlow,
  press: pressService,
  type: typeService,
  read: readService,
  settle: {
    probe: async () => {
      const snap = await listAtspiWindows();
      if (!snap || snap.active) return snap;
      // KDE Wayland: AT-SPI pencere rolü ACTIVE/FOCUSED vermez; watcher'daki aktif başlık yedek.
      return { ...snap, active: cachedActiveWindowTitle() };
    },
  },
});
taskService = taskServiceRef;

/** Zincir adımlarını sohbete yaz + SSE'ye yayınla (sesli komut / /task/cancel yolu). */
function presentTaskStep(session: string | null, text: string, kind = "info") {
  const ev = { session, id: 0, text, kind, at: Date.now() };
  if (session && sessions.get(session)) {
    ev.id = sessions.addMessage(session, "step", text, { kind });
    sessions.touch(session, true);
    sessions.changed();
  }
  broadcast("step", ev);
}

function presentPressReply(r: PressReplyOutcome) {
  const kind = r.outcome === "approved" ? "action" : "deny";
  if (r.session && sessions.get(r.session)) {
    const id = sessions.addMessage(r.session, "step", r.message, { kind });
    broadcast("step", { session: r.session, id, text: r.message, kind, at: Date.now() });
    sessions.touch(r.session, true);
    sessions.changed();
  }
  sayOut(r.message);
}

function presentTypeReply(r: TypeReplyOutcome) {
  const kind = r.outcome === "approved" ? "action" : "deny";
  if (r.session && sessions.get(r.session)) {
    const id = sessions.addMessage(r.session, "step", r.message, { kind });
    broadcast("step", { session: r.session, id, text: r.message, kind, at: Date.now() });
    sessions.touch(r.session, true);
    sessions.changed();
  }
  sayOut(r.message);
}

const deps = {
  sessions,
  sec,
  broadcast,
  db,
  proposals,
  guide: guideFlow,
  press: pressService,
  type: typeService,
  read: readService,
  task: taskServiceRef,
  workflows,
  speak: sayOut,
};
const multiruns = new MultiRuns(deps);
/** FAZ A: yerel ajan görev çekirdeği (dry-run plan → onay → adımlar). */
const agentTasks = new AgentTasks(broadcast);
/** FAZ B: sabah brifingi (açılışta veya 08:00'de günde 1 kez; en fazla 3 proaktif mesaj). */
const briefing = new BriefingService(
  {
    getTasks: () => memory.listTasks(),
    getAgentTasks: () => agentTasks.list(),
    getPendingApprovals: () => sec.pending().length,
  },
  { statePath: join(DATA_DIR, "briefing.json"), broadcast },
);

/**
 * Sesli final metni bir skill'e uyuyorsa: açıksa çalıştır, spoken'ı seslendir, metni sohbete düşür.
 * Kapalıysa sessiz hata yok: log bas ve normal akış aynen devam etsin.
 */
async function handleVoiceSkill(text: string) {
  // Sesli onay/iptal/dur: bekleyen run_task zincirini sürdür veya durdur.
  const voiceIo = {
    session: null,
    step: (msg: string, kind?: string, session?: string | null) => presentTaskStep(session ?? null, msg, kind),
    speak: sayOut,
  };
  const taskReply = await taskServiceRef.reply(null, text, voiceIo);
  if (taskReply) {
    workflows.finishTask(null, taskReply.outcome, { step: voiceIo.step, speak: sayOut });
    return;
  }
  // Sesli "yaz/evet/onayla" ya da "yok/vazgeç/Esc": bekleyen type_element onayını çöz.
  const typeReply = await typeService.reply(null, text);
  if (typeReply) {
    presentTypeReply(typeReply);
    return;
  }
  // Sesli "bas/evet/onayla" ya da "yok/vazgeç/Esc": bekleyen press_element onayını çöz.
  const pressReply = await pressService.reply(null, text);
  if (pressReply) {
    presentPressReply(pressReply);
    return;
  }
  const m = await matchAndRunSkill(text);
  if (!m.matched) {
    sayOut(text);
    return;
  }
  if (!m.enabled) {
    console.log(`[skill] matched=${m.skillId} enabled=false`);
    sayOut(text);
    return;
  }
  if ("error" in m) {
    console.log(`[skill] matched=${m.skillId} error=${m.error}`);
    sayOut(m.error);
    return;
  }
  console.log(`[skill] matched=${m.skillId} enabled=true`);
  sayOut(m.result.spoken?.trim() || m.result.text);
  try {
    const s = await sessions.create({ title: `🎙 ${text}`.slice(0, 80) });
    sessions.addMessage(s.id, "user", text, { origin: "voice" });
    sessions.addMessage(s.id, "assistant", m.result.text, { skill: m.skillId });
    sessions.touch(s.id);
    sessions.changed();
    broadcast("chat:done", { session: s.id, reason: "skill", skill: m.skillId });
  } catch (e) {
    console.log(`[skill] chat error=${(e as Error).message}`);
  }
}

/**
 * Arka planda sohbet başlat (zamanlanmış görev, sesli komut). /chat/stream ile aynı yol:
 * aynı izin kartları, aynı dry-run. Olaylar /events'e yayınlanır.
 */
async function runInBackground(sessionId: string, text: string, origin: "voice" | "schedule") {
  if (sessions.running.has(sessionId)) throw new Error("Bu oturumda zaten çalışan bir istek var");
  const ctrl = new AbortController();
  sessions.running.set(sessionId, ctrl);
  sessions.changed();
  chatSpeakStart();
  try {
    await runChat(
      deps,
      { session: sessionId, text, origin },
      (ev, data) => {
        broadcast(`chat:${ev}`, { session: sessionId, ...(data as object) });
        chatSpeakEvent(ev, data);
      },
      ctrl.signal,
    );
  } finally {
    if (sessions.running.get(sessionId) === ctrl) sessions.running.delete(sessionId);
    await sessions.snapshot(sessionId).catch(() => {});
    sessions.changed();
  }
}

const scheduler = new Scheduler(
  db,
  async (s) => {
    // Her zamanlama kendi oturumunu kullanır; yoksa açılır. Canlı mod AÇILMAZ.
    let sid = s.session_id && sessions.get(s.session_id) ? s.session_id : null;
    if (!sid) {
      sid = (await sessions.create({ title: `⏰ ${s.time} ${s.text}`.slice(0, 80) })).id;
      db.run("UPDATE schedules SET session_id = ? WHERE id = ?", [sid, s.id]);
    }
    sessions.reopen(sid);
    void runInBackground(sid, s.text, "schedule").catch((e) => console.error(`[zamanlama] ${(e as Error).message}`));
  },
  broadcast,
);

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const bad = (message: string, status = 400) => json({ error: message }, status);

async function body<T = any>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    return {} as T;
  }
}

/**
 * SSE yanıtı. persistent=false ise run() bitince akış kapanır (/chat/stream).
 * İstemci bağlantıyı keserse (Durdur / sekme kapandı) onClose çağrılır → AbortController.abort().
 */
function sse(
  run: (emit: (ev: string, data: unknown) => void) => Promise<void> | void,
  opts: { persistent?: boolean; onClose?: () => void } = {},
) {
  const enc = new TextEncoder();
  let closed = false;
  let ping: ReturnType<typeof setInterval> | undefined;
  const close = (ctrl?: ReadableStreamDefaultController<Uint8Array>) => {
    if (closed) return;
    closed = true;
    if (ping) clearInterval(ping);
    opts.onClose?.();
    try { ctrl?.close(); } catch {}
  };
  const stream = new ReadableStream<Uint8Array>({
    start(ctrl) {
      const emit = (ev: string, data: unknown) => {
        if (closed) return;
        try {
          ctrl.enqueue(enc.encode(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          close();
        }
      };
      ping = setInterval(() => emit("ping", {}), 15_000);
      emit("open", {});
      void (async () => {
        try {
          await run(emit);
        } catch (e) {
          emit("error", { message: (e as Error).message });
          emit("done", { reason: "error" });
        }
        if (!opts.persistent) close(ctrl);
      })();
    },
    cancel() {
      close();
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" },
  });
}

/* ---------- güvenlik: köken / host kontrolü (DNS rebinding + CSRF) ---------- */
function guard(req: Request): Response | null {
  const host = req.headers.get("host") ?? "";
  if (!ALLOWED_HOSTS.has(host)) return bad("Yerel olmayan host reddedildi", 403);
  const origin = req.headers.get("origin");
  if (origin && !ALLOWED_ORIGINS.has(origin)) return bad("Köken reddedildi", 403);
  return null;
}

/** Gövdeli istekler JSON olmalı (basit cross-origin form POST'u engellenir). Auth'tan sonra çağrılır. */
function guardBody(req: Request): Response | null {
  if (!["GET", "HEAD", "OPTIONS", "DELETE"].includes(req.method)) {
    const ct = req.headers.get("content-type") ?? "";
    // Tek istisna: ses kaydı ham ikili gelir.
    const isVoice = new URL(req.url).pathname === "/voice/transcribe" && ct === "application/octet-stream";
    if (!ct.includes("application/json") && !isVoice) return bad("Content-Type application/json olmalı", 415);
  }
  return null;
}

/* ---------- kimlik doğrulama: Authorization: Bearer <token> (tek istisna GET /health) ---------- */
const yetkiYok = () =>
  new Response(JSON.stringify({ error: "yetki yok" }), {
    status: 401,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

function bearerToken(req: Request): string | null {
  const h = (req.headers.get("authorization") ?? "").trim();
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : null;
}

function authorized(req: Request, url: URL, ticketAllowed: boolean): boolean {
  const b = bearerToken(req);
  if (b && safeEqual(b, TOKEN)) return true;
  if (ticketAllowed) {
    const t = url.searchParams.get("ticket");
    if (t && tickets.consume(t)) return true;
  }
  return false;
}

/* ---------- ayarlar ---------- */
const DEFAULT_SETTINGS = {
  hotkey: "Super+Space",
  captureMaxEdge: 1280,
  snapEnabled: false,
  /** Ada (Floating Island): konum presetleri bottomCenter/topCenter, palet Dusk/Mist/Graphite. */
  island: { preset: "bottomCenter", palette: "Graphite", reduceMotion: false, reduceTransparency: false, launchAtStartup: false, trayVisible: true },
  /** Agent: Hızlı / Planlama model seçimi (Cloudglide'daki model satırı karşılığı). */
  agentMode: "fast",
  onboarding: { completed: false, step: "permissions" },
};

function islandSettings(raw: unknown) {
  const i = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_SETTINGS.island;
  return {
    preset: i.preset === "topCenter" ? "topCenter" : "bottomCenter",
    palette: i.palette === "Dusk" || i.palette === "Mist" || i.palette === "Graphite" ? i.palette : d.palette,
    reduceMotion: i.reduceMotion === true,
    reduceTransparency: i.reduceTransparency === true,
    launchAtStartup: i.launchAtStartup === true,
    trayVisible: i.trayVisible !== false,
  };
}

function onboardingSettings(raw: unknown) {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    completed: o.completed === true,
    step: o.step === "agent" || o.step === "voice" ? o.step : "permissions",
  };
}

const settings = () => {
  const saved = getSetting<Record<string, unknown>>(db, "app", {});
  return {
    ...DEFAULT_SETTINGS,
    ...saved,
    island: islandSettings(saved.island),
    onboarding: onboardingSettings(saved.onboarding),
    agentMode: saved.agentMode === "plan" ? "plan" : "fast",
  };
};

/** Parmak şıklatma: ayar açıksa mikrofon dinlenir; varsayılan KAPALI. */
const snap = new SnapFeature({ sec, enabled: () => settings().snapEnabled === true });

export type Route = (req: Request, url: URL, params: string[]) => Promise<Response> | Response;
const routes: [string, RegExp, Route][] = [];
const on = (method: string, path: string, h: Route) =>
  routes.push([method, new RegExp("^" + path.replace(/:[a-z]+/g, "([^/]+)") + "$"), h]);

/** Seçili sağlayıcının durumu — sadece o yoklanır, diğerlerine hiç istek gitmez. */
async function selectedStatus(timeoutMs = 1500) {
  const cfg = getModelConfig(db);
  const p = activeProvider(cfg);
  if ("error" in p) return { id: cfg.provider, label: cfg.provider, up: false, models: [] as string[], error: p.error, remote: false };
  if (p.id === "custom") {
    // Uzak sağlayıcıyı arka planda yoklamayız (her açılışta dışarı istek atılmasın). Test Et ile denenir.
    return { id: p.id, label: p.label, up: !!cfg.custom.model, models: cfg.custom.model ? [cfg.custom.model] : [], error: cfg.custom.model ? undefined : "Model adı girilmedi", remote: p.remote };
  }
  try {
    const models = await listModels(p, timeoutMs);
    return { id: p.id, label: p.label, up: true, models, error: models.length ? undefined : "Yüklü model yok", remote: false };
  } catch (e) {
    return { id: p.id, label: p.label, up: false, models: [] as string[], error: describeError(e), remote: false };
  }
}

on("GET", "/health", () => json({ ok: true }));

/** Ayrıntılı durum (token ister): eski /health gövdesi. */
on("GET", "/status", async () => {
  const [sel, ydo] = await Promise.all([selectedStatus(800), ydotoolStatus()]);
  const anyModel = sel.up && sel.models.length > 0;
  const providers = [{ id: sel.id, label: sel.label, up: sel.up, models: sel.models.length, error: sel.error, selected: true, remote: sel.remote }];
  return json({
    ok: true,
    name: "yaren-linux-dive",
    version: VERSION,
    pid: process.pid,
    rss_mb: Math.round(process.memoryUsage().rss / 1048576),
    session_type: process.env.XDG_SESSION_TYPE ?? null,
    desktop: process.env.XDG_CURRENT_DESKTOP ?? null,
    model: anyModel ? "var" : "Model yok",
    providers,
    ydotool: ydo,
    live: sec.liveMode,
    mode: sec.mode,
    data_dir: DATA_DIR,
    worktree_root: WORKTREE_ROOT,
  });
});

/* ---- SSE ticket: EventSource/başlık gönderemeyen istemciler için 30 sn geçerli, tek kullanımlık ---- */
on("POST", "/events/ticket", () => json(tickets.issue()));

on("GET", "/events", () => {
  let sub: ((ev: string, data: unknown) => void) | null = null;
  return sse(
    (emit) => {
      sub = emit;
      subscribers.add(emit);
      emit("hello", { mode: sec.mode, live: sec.liveMode, pending: sec.pending(), running: [...sessions.running.keys()] });
    },
    { persistent: true, onClose: () => void (sub && subscribers.delete(sub)) },
  );
});

on("GET", "/models", async () => {
  const sel = await selectedStatus();
  const cfg = getModelConfig(db);
  const models = sel.models.map((m) => ({ id: m, provider: sel.label, name: m }));
  const active = sel.id === "custom" ? cfg.custom.model || null : (cfg.model ?? sel.models[0] ?? null);
  return json({ selected: sel, models, active, empty: !sel.up || models.length === 0, contextWarn: CONTEXT_WARN_TOKENS });
});

/**
 * Çoklu çalıştırma için seçilebilir modeller: sadece YEREL sağlayıcılar yoklanır (kısa zaman aşımı).
 * Özel sağlayıcı yoklanmaz (dışarı istek yok); kullanıcının kayıtlı model adı + elle yazabileceği alan.
 */
on("GET", "/models/all", async () => {
  const cfg = getModelConfig(db);
  const local = await Promise.all(
    (["ollama", "lmstudio", "llama"] as const).map(async (id) => {
      const p = activeProvider({ ...cfg, provider: id });
      if ("error" in p) return { id, label: id, up: false, models: [] as string[], error: p.error };
      try {
        return { id, label: p.label, up: true, models: await listModels(p, 1200) };
      } catch (e) {
        return { id, label: p.label, up: false, models: [] as string[], error: describeError(e) };
      }
    }),
  );
  const custom = { id: "custom", label: cfg.custom.name || "Özel", up: !!cfg.custom.baseUrl, models: cfg.custom.model ? [cfg.custom.model] : [], remote: !!cfg.custom.baseUrl && !cfg.custom.baseUrl.includes("127.0.0.1") && !cfg.custom.baseUrl.includes("localhost"), error: cfg.custom.baseUrl ? undefined : "Ayarlar > Model'de tanımlı değil" };
  return json({ providers: [...local, custom] });
});

/* ---- Ayarlar > Model ---- */
on("GET", "/settings/model", () => json(publicConfig(db)));
on("POST", "/settings/model", async (req) => {
  const b = await body(req);
  const r = saveModelConfig(db, { provider: b.provider, model: b.model, custom: b.custom, apiKey: b.apiKey });
  if (!r.ok) return bad(r.error);
  const pc = publicConfig(db);
  // audit: sağlayıcı değişimi (anahtar ASLA; sadece var/yok)
  audit({ model: null, action: "model_ayari", command: `${pc.provider} ${pc.provider === "custom" ? pc.custom.baseUrl + " " + pc.custom.model : (pc.model ?? "otomatik")}`, result: `kaydedildi (anahtar: ${pc.custom.hasApiKey ? "var" : "yok"})` });
  broadcast("model_config", { provider: pc.provider });
  return json(pc);
});
on("POST", "/settings/model/test", async (req) => {
  const b = await body(req);
  // Formdaki (kaydedilmemiş) değerlerle test; anahtar verilmediyse .env'deki kullanılır
  const m = mergeConfig(getModelConfig(db), { provider: b.provider, model: b.model, custom: b.custom });
  if (!m.ok) return json({ ok: false, provider: b.provider ?? "?", address: "—", stage: "ayar", error: m.error, ms: 0 });
  const key = typeof b.apiKey === "string" && b.apiKey.trim() ? b.apiKey.trim() : undefined;
  if (key) registerSecret(key);
  const r = await testConnection(m.config, key);
  audit({ model: null, action: "baglanti_testi", command: `${r.provider} ${r.address}`, result: r.ok ? `bağlandı (${r.ms} ms)` : `bağlanamadı: ${r.error}` });
  return json(r);
});

/* ---- oturumlar ---- */
on("GET", "/sessions", () => json({ sessions: sessions.list() }));
on("POST", "/sessions", async (req) => {
  const b = await body(req);
  try {
    return json({ session: await sessions.create({ title: b.title, goal: b.goal, project: b.project || null, task: b.task || null }) });
  } catch (e) {
    return bad((e as Error).message);
  }
});
on("GET", "/sessions/:id", (_r, _u, [id]) => {
  const s = sessions.get(id);
  if (!s) return bad("Oturum yok", 404);
  if (s.unread) sessions.update(id, { unread: 0 });
  return json({
    session: s,
    messages: sessions.messages(id),
    notes: sessions.notes(id),
    savedDiff: sessions.savedDiff(id),
    running: sessions.running.has(id),
    pendingProposals: proposals.pendingCount(id),
  });
});
/* ---- Geçmiş: bitmiş görevler ---- */
on("GET", "/history", () => json({ sessions: sessions.history() }));
on("POST", "/sessions/:id/finish", async (_r, _u, [id]) => {
  if (!sessions.get(id)) return bad("Oturum yok", 404);
  await sessions.finish(id);
  audit({ model: null, action: "gorev", command: id, result: "bitti → Geçmiş", session: id });
  return json({ ok: true });
});
on("POST", "/sessions/:id/reopen", (_r, _u, [id]) => {
  if (!sessions.get(id)) return bad("Oturum yok", 404);
  sessions.reopen(id);
  return json({ ok: true });
});
on("PATCH", "/sessions/:id", async (req, _u, [id]) => {
  if (!sessions.get(id)) return bad("Oturum yok", 404);
  const b = await body(req);
  const pinned = b.pinned === undefined ? undefined : b.pinned ? 1 : 0;
  return json({ session: sessions.update(id, { title: b.title, goal: b.goal, pinned, model: b.model }) });
});
on("DELETE", "/sessions/:id", (_r, _u, [id]) => {
  if (!sessions.get(id)) return bad("Oturum yok", 404);
  sessions.remove(id);
  audit({ model: null, action: "gorev", command: id, result: "silindi (yalnızca bu oturum + diff'i)", session: id });
  return json({ ok: true });
});

/* ---- Öneriler: Kabul Et / Reddet (Kabul/Reddet olmadan dosya yazılmaz) ---- */
on("GET", "/sessions/:id/proposals", (_r, url, [id]) => json({ proposals: proposals.list(id, url.searchParams.get("all") === "1") }));
on("POST", "/proposals/:id/reject", (_r, _u, [id]) => {
  const r = proposals.reject(id);
  return r.ok ? json(r) : bad(r.error, 409);
});
on("POST", "/proposals/:id/accept", async (req, _u, [id]) => {
  const p = proposals.get(id);
  if (!p || p.status !== "pending") return bad("Öneri yok ya da zaten karara bağlandı", 409);
  const s = sessions.get(p.session_id);
  if (!s?.worktree) return bad("Bu görevin worktree'si yok", 409);
  // Canlı yazma izni = izin kartı (moda göre) + kullanıcının Kabul Et tıklaması
  const decision = await sec.request({ action: "file_write", summary: `Dosyaya yaz: ${p.path}`, detail: p.diff, session: p.session_id, signal: req.signal });
  if (!isAllowed(decision)) {
    proposals.auditDenied(p, decision);
    return json({ ok: false, error: `İzin kartı: ${decisionText(decision)} — dosya değişmedi` }, 403);
  }
  const r = proposals.apply(id, s.worktree, decision);
  if (r.ok) await sessions.snapshot(p.session_id).catch(() => {});
  return r.ok ? json(r) : json(r, 409);
});

/* ---- Çoklu çalıştırma ---- */
on("POST", "/multirun", async (req) => {
  const b = await body(req);
  const r = multiruns.start(String(b.session ?? ""), String(b.text ?? ""), b.runs);
  return r.ok ? json(r) : bad(r.error);
});
on("GET", "/multirun/:id", (_r, _u, [id]) => {
  const m = multiruns.get(id);
  if (!m) return bad("Yok", 404);
  return json({ ...m, diffs: Object.fromEntries(m.runs.map((r) => [r.key, proposals.runDiffs(r.key)])) });
});
on("GET", "/sessions/:id/multiruns", (_r, _u, [id]) => json({ multiruns: multiruns.listFor(id) }));
on("POST", "/multirun/:id/choose", async (req, _u, [id]) => {
  const b = await body(req);
  const r = multiruns.choose(id, String(b.key ?? ""));
  return r.ok ? json(r) : bad(r.error, 409);
});
on("POST", "/multirun/:id/stop", (_r, _u, [id]) => json({ stopped: multiruns.stop(id) }));

/* ---- Zamanlanmış görevler ---- */
on("GET", "/schedules", () => json({ schedules: scheduler.list() }));
on("POST", "/schedules", async (req) => {
  const r = scheduler.create(await body(req));
  return r.ok ? json(r) : bad(r.error);
});
on("PATCH", "/schedules/:id", async (req, _u, [id]) => {
  const r = scheduler.update(id, await body(req));
  return r.ok ? json(r) : bad(r.error);
});
on("DELETE", "/schedules/:id", (_r, _u, [id]) => (scheduler.remove(id), json({ ok: true })));

/* ---- Sesli komut (yerel whisper.cpp) ---- */
on("GET", "/voice/status", () => json({ ...voiceStatus(), ear: earStatus() }));
on("POST", "/voice/transcribe", async (req) => {
  // Ses gövdesi ham ikili gönderilir (JSON değil); köken guard'ı zaten uygulandı
  const mime = req.headers.get("x-audio-type") ?? "audio/webm";
  const audio = new Uint8Array(await req.arrayBuffer());
  const r = await transcribe(audio, mime);
  if (!r.ok) return json(r, 422);
  const text = stripWakeWord(r.text);
  return json({ ok: true, raw: r.text, text });
});

/* ---- Yerel kulak (Earlybird-29M, canlı): mikrofon (parec) → worker → SSE ---- */
let earSess: EarSession | null = null;
on("GET", "/voice/ear/status", () => json(earStatus()));
on("POST", "/voice/ear/prewarm", () => json({ ok: prewarmEar() }));
on("POST", "/voice/ear/stop", () => {
  const e = earSess;
  if (!e) return json({ ok: true, stopping: false });
  void e.finish().catch(() => {});
  return json({ ok: true, stopping: true });
});
on("POST", "/voice/ear/stream", () => {
  if (earSess?.active) return bad("Zaten dinliyorum — önce bitir", 409);
  const st = earStatus();
  if (!st.ok) {
    logEarUnavailable(st);
    return bad([st.reason, st.hint].filter(Boolean).join(" — "), 503);
  }
  let sess: EarSession | null = null;
  let bargeAt: number | null = null;
  return sse(
    async (emit) => {
      sess = new EarSession(
        (e) => {
        if (e.ev === "barge") {
          // Kullanıcı TTS konuşurken sesli kesiyor: sadece konuşuyorsa durdur.
          console.log("[ear] barge");
          bargeAt = Date.now();
          if (tts.isSpeaking()) cancelTts("barge-in");
        } else if (e.ev === "update") {
          const text = stripWakeWord(e.text);
          console.log(`[ear] update text="${text}"`);
          emit("update", { t: e.t, text, raw: e.text, words: e.words, guess: e.guess });
          if (text.trim()) setPresence("voice");
        } else if (e.ev === "final") {
          const text = stripWakeWord(e.text);
          console.log(`[ear] final text="${text}"`);
          if (text.trim() && process.env.YAREN_ECHO_GUARD !== "0") {
            const state = getEchoState();
            const rawGrace = Number(process.env.YAREN_ECHO_GRACE_MS);
            const graceMs = Number.isFinite(rawGrace) && rawGrace >= 0 ? rawGrace : DEFAULT_ECHO_GRACE_MS;
            const verdict = shouldDropTranscript(
              {
                now: Date.now(),
                transcript: text,
                ttsSpeaking: state.speaking,
                ttsStartedAt: state.startedAt,
                ttsEndedAt: state.endedAt,
                bargeAt,
                lastTtsText: state.lastText,
              },
              graceMs,
            );
            if (verdict.drop) {
              console.log(`[echo-guard] drop reason=${verdict.reason} text=${text}`);
              return;
            }
          }
          emit("final", { t: e.t, text, raw: e.text, words: e.words, guess: e.guess });
          setPresence("idle");
          if (text.trim()) void handleVoiceSkill(text);
        } else if (e.ev === "error") {
          emit("error", { message: e.message });
          setPresence("idle");
          sayOut(e.message || "olmadı abi, bak");
        } else {
          emit(e.ev, e);
          if (e.ev === "ready") {
            console.log("[ear] ready");
            setPresence("listen");
          }
        }
        },
        { isTtsSpeaking: () => tts.isSpeaking() },
      );
      earSess = sess;
      stopWake();
      const r = sess.start();
      if (!r.ok) {
        if (earSess === sess) earSess = null;
        startWake(onWake);
        return;
      }
      await sess.done;
      if (earSess === sess) earSess = null;
      startWake(onWake);
    },
    {
      onClose: () => {
        // İstemci akış ortasında koptuysa süreçleri hemen öldür; normal bitişte (final) etkisizdir.
        if (sess?.active) sess.cancel();
      },
    },
  );
});

/* ---- Ada (Floating Island) göstergesi: idle | listen | voice ---- */
on("GET", "/presence/status", () => json({ mode: presenceMode }));

/* ---- Guide: öğeyi bul, işaretle (overlay SSE), kısa Türkçe söyle — asla tıklama yok ---- */
on("POST", "/guide", async (req) => {
  const b = await body(req);
  const query = typeof b.query === "string" ? b.query.trim() : "";
  if (!query) return bad("query gerekli");
  const { result } = await runGuideFlow(query, { broadcast, speak: sayGuide });
  return json(result);
});

/* ---- Piper TTS (tek ses motoru; eSpeak yok, model yoksa hata) ---- */
on("GET", "/tts/status", () => json(ttsStatus()));
on("POST", "/tts/say", async (req) => {
  const b = await body(req);
  const text = typeof b.text === "string" ? b.text : "";
  if (!text.trim()) return bad("Metin boş");
  const r = speakTts(text);
  if (!r.ok) return json({ ok: false, error: r.error }, 503);
  return json(r);
});
on("POST", "/tts/stop", () => {
  cancelTts("kullanıcı");
  return json({ ok: true });
});

/* ---- sohbet ---- */
on("POST", "/chat/stream", async (req) => {
  const b = await body(req);
  if (!b.session || typeof b.text !== "string") return bad("session ve text gerekli");
  if (!sessions.get(b.session)) return bad("Oturum yok", 404);
  if (sessions.running.has(b.session)) return bad("Bu oturumda zaten çalışan bir istek var", 409);
  const ctrl = new AbortController();
  sessions.running.set(b.session, ctrl);
  sessions.changed();
  chatSpeakStart();
  return sse(
    async (emit) => {
      try {
        const origin = b.origin === "voice" ? "voice" : undefined;
        await runChat(
          deps,
          { session: b.session, text: b.text, capture: !!b.capture, origin, reasoning: b.reasoning },
          (ev, data) => {
            emit(ev, data);
            chatSpeakEvent(ev, data);
          },
          ctrl.signal,
        );
      } finally {
        if (sessions.running.get(b.session) === ctrl) sessions.running.delete(b.session);
        // Her durumda (bitti / Durdur / model yok / hata) session.json + diff.patch diske yazılır
        await sessions.snapshot(b.session).catch((e) => console.error(`[daemon] snapshot: ${(e as Error).message}`));
        sessions.changed();
      }
    },
    { onClose: () => ctrl.abort() }, // istemci bağlantıyı keserse (Durdur) model akışı da kesilir
  );
});
on("POST", "/chat/stop", async (req) => {
  const b = await body(req);
  const c = b.session ? sessions.running.get(b.session) : undefined;
  c?.abort();
  return json({ stopped: !!c });
});

/* ---- ekran / pencere ---- */
on("POST", "/screen/capture", async (req) => {
  const b = await body(req);
  const r = await captureScreen({ maxEdge: b.maxEdge ?? (settings().captureMaxEdge as number) });
  return json(r, r.ok ? 200 : 503);
});
// Context-sniffer: 4 veri tek çağrıda (pencere + cwd + seçili metin + git), sıcak yol <30ms
on("GET", "/context/sniff", async () => json(await sniffContext()));
on("GET", "/window/active", async () => json(await activeWindow()));
on("POST", "/window/remember", async () => (await rememberForeignWindow(), json({ ok: true })));
// Ekran geometrisi otomatik okunur (kscreen-doctor -o → okunamazsa 2304x1296 / merkez 1152,648)
on("GET", "/screen/info", async () => json({ scale: await screenScale(), geometry: await readScreenGeometry() }));

/* ---- girdi: dry-run + izin kartı + audit runAction içinde ---- */
const inputRoute =
  (kind: "mouse_move" | "click" | "type"): Route =>
  async (req) => {
    const b = await body(req);
    // API koordinatı MANTIKSAL ekran pikselidir. Görüntü uzayı yalnızca ajan akışında (ekran görüntüsü + mapToScreen) anlamlıdır.
    if (b.coord !== undefined && b.coord !== "logical")
      return bad('API koordinatı mantıksaldır; "coord":"image" yalnızca ajan akışında (ekran görüntüsüyle) desteklenir', 400);
    const a = validateAction({ ...b, action: kind });
    if (!a) return bad("Geçersiz parametre");
    const r = await runAction(a, { sec, session: b.session ?? null, model: b.model ?? "kullanıcı", cwd: null, signal: req.signal });
    return json(r, r.status === "denied" ? 403 : r.status === "error" ? 500 : 200);
  };
on("POST", "/input/mouse_move", inputRoute("mouse_move"));
on("POST", "/input/click", inputRoute("click"));
on("POST", "/input/type", inputRoute("type"));
on("GET", "/input/status", async () => json({ ydotool: await ydotoolStatus(), live: sec.liveMode, pointer: lastPointerPosition() }));

/* ---- izinler / mod / canlı ---- */
on("GET", "/permissions", () => json({ pending: sec.pending(), history: sec.history() }));
on("POST", "/permissions/:id", async (req, _u, [id]) => {
  const b = await body(req);
  if (b.decision !== "allow" && b.decision !== "deny") return bad("decision: allow | deny");
  return sec.decide(id, b.decision) ? json({ ok: true }) : bad("İzin bulunamadı ya da zaten karara bağlandı", 404);
});
on("GET", "/mode", () => json({ mode: sec.mode, label: MODE_LABEL[sec.mode], modes: MODES.map((m) => ({ id: m, label: MODE_LABEL[m] })) }));
on("POST", "/mode", async (req) => {
  const b = await body(req);
  if (b.cycle) sec.cycleMode();
  else if ((MODES as readonly string[]).includes(b.mode)) sec.setMode(b.mode as Mode);
  else return bad("Geçersiz mod");
  return json({ mode: sec.mode, label: MODE_LABEL[sec.mode] });
});
on("POST", "/live", async (req) => {
  const b = await body(req);
  if (b.on === true) {
    if (b.confirm !== "CANLI") return bad("Canlı mod için açık onay gerekli", 403);
    const st = await ydotoolStatus();
    if (!st.ok) return bad(`Canlı mod açılamadı: ${st.reason}`, 409);
    sec.setLive(true);
  } else sec.setLive(false);
  return json({ live: sec.liveMode });
});

/* ---- terminal (WS /terminal/:id) — pty-manager ---- */
on("GET", "/terminal", () => json({ terminals: pty.list() }));
on("POST", "/terminal/create", async (req) => {
  const b = await body(req);
  return json(pty.create({ cwd: b.cwd, cols: b.cols, rows: b.rows }));
});
on("DELETE", "/terminal/:id", (_r, _u, [id]) => (pty.kill(id), json({ ok: true })));

/* ---- git ---- */
on("GET", "/git/status", async (_r, url) => {
  const sid = url.searchParams.get("session");
  const s = sid ? sessions.get(sid) : null;
  const path = url.searchParams.get("path") || s?.worktree || s?.project;
  if (!path) return json({ ok: false, error: "Bu oturumda proje/worktree yok", files: [], diff: s ? (sessions.savedDiff(s.id) ?? "") : "" });
  const st = await gitStatus(path);
  if (!st.ok && s) return json({ ...st, diff: sessions.savedDiff(s.id) ?? "", restored: true }); // worktree silinmişse son diff.patch
  if (s && st.ok) await sessions.snapshot(s.id).catch(() => {}); // görülen diff her zaman diske de yazılır
  return json(st);
});

/* ---- MCP / composer / audit / ayarlar ---- */
on("GET", "/mcp/tools", async () => json(await listAllTools()));
on("GET", "/composer", () => json({ commands: SLASH_COMMANDS, skills: listSkills() }));
on("GET", "/audit", (_r, url) => json({ path: AUDIT_PATH, entries: tailAudit(Number(url.searchParams.get("limit") || 100)) }));
on("GET", "/settings", () => json(settings()));
on("POST", "/settings", async (req) => {
  const b = await body(req);
  const next = { ...settings() };
  if (typeof b.hotkey === "string" && /^[A-Za-z0-9+ ]{3,40}$/.test(b.hotkey)) next.hotkey = b.hotkey;
  if (typeof b.captureMaxEdge === "number") next.captureMaxEdge = Math.max(640, Math.min(2880, b.captureMaxEdge));
  if (typeof b.snapEnabled === "boolean") next.snapEnabled = b.snapEnabled;
  if (b.island && typeof b.island === "object") {
    next.island = islandSettings({ ...settings().island, ...(b.island as Record<string, unknown>) });
  }
  if (b.agentMode === "fast" || b.agentMode === "plan") next.agentMode = b.agentMode;
  if (b.onboarding && typeof b.onboarding === "object") {
    next.onboarding = onboardingSettings({ ...settings().onboarding, ...(b.onboarding as Record<string, unknown>) });
  }
  setSetting(db, "app", next);
  if (typeof b.snapEnabled === "boolean") snap.applySetting(next.snapEnabled === true);
  broadcast("settings", next);
  return json(next);
});

/* ---- Yetenekler / Onboarding / Onay yanıtı / Speculation (tasarım entegrasyonu) ---- */

/** Üç izin + yerel brain/kulak durumu (Permissions sekmesi ve onboarding bunu okur). */
async function capabilities() {
  const ear = earStatus();
  const sel = await selectedStatus(800);
  const geo = await readScreenGeometry();
  const mic = snap.status().mic;
  const a11yOk = !!process.env.AT_SPI_BUS_ADDRESS || !!which("at-spi2-registryd");
  return {
    brain: { ok: sel.up && sel.models.length > 0, label: "Yerel Brain", address: "127.0.0.1:8080", provider: sel.label, error: sel.error },
    ear: { ok: ear.ok, model: ear.model ?? null, reason: ear.reason },
    screen: { ok: geo.ok, source: geo.source },
    microphone: { ok: mic.available, reason: mic.reason },
    accessibility: { ok: a11yOk, reason: a11yOk ? undefined : "AT-SPI bulunamadı (erişilebilirlik ağacı okunamıyor)" },
    sttAvailable: ear.ok || voiceStatus().ok,
  };
}

on("GET", "/capabilities", async () => json(await capabilities()));
on("GET", "/onboarding", async () => {
  const cap = await capabilities();
  const saved = settings().onboarding;
  const flow = detectOnboardingFlow({ brainOk: cap.brain.ok, earReady: cap.ear.ok });
  const status = sanitizeCredentialFreeStatus(cap.brain.ok ? "Yerel Brain — 127.0.0.1:8080 bağlı" : `Yerel Brain: ${cap.brain.error ?? "bağlantı yok"}`);
  return json({
    flow,
    oneClickApprove: flow === "A",
    steps: ONBOARDING_STEPS,
    step: saved.step,
    stepOnOpen: onboardingStepOnSettingsOpen(),
    permissions: PERMISSION_ITEMS,
    decisions: PERMISSION_DECISIONS,
    status,
    completed: saved.completed && canCompleteOnboarding(cap.sttAvailable),
    canComplete: canCompleteOnboarding(cap.sttAvailable),
    capabilities: cap,
  });
});
on("POST", "/onboarding", async (req) => {
  const b = await body(req);
  const nextOnb = onboardingSettings({
    ...settings().onboarding,
    ...(typeof b.step === "string" ? { step: b.step } : {}),
    ...(b.completed !== undefined ? { completed: b.completed === true } : {}),
  });
  if (nextOnb.completed) {
    const cap = await capabilities();
    if (!canCompleteOnboarding(cap.sttAvailable)) return bad("Kurulum tamamlanamaz: STT hazır değil (Earlybird kulak / whisper.cpp)", 409);
  }
  const next = { ...settings(), onboarding: nextOnb };
  setSetting(db, "app", next);
  broadcast("settings", next);
  return json(next.onboarding);
});

on("POST", "/confirm/reply", async (req) => {
  const b = await body(req);
  return json({ intent: classifyConfirmationReply(String(b.text ?? "")) });
});
/* ---- press_element: bekleyen basma onayı ---- */
/* ---- run_task: bekleyen görev zinciri ---- */
on("GET", "/workflows", () => json({ workflows: workflows.list() }));
on("DELETE", "/workflows/:id", (_r, _u, [id]) => (workflows.remove(id) ? json({ ok: true }) : bad("Tarif yok", 404)));
on("GET", "/task/pending", () => json({ pending: taskServiceRef.pendingCount() }));
on("POST", "/task/cancel", async (req) => {
  const b = await body(req);
  const session = typeof b.session === "string" && b.session ? b.session : null;
  const cancelled = taskServiceRef.cancel(session, {
    session,
    step: (msg, kind, sid) => presentTaskStep(sid ?? session, msg, kind),
    speak: sayOut,
  });
  return json({ cancelled });
});
on("GET", "/press/pending", () => json({ pending: pressService.pendingCount() }));
on("POST", "/press/cancel", async (req) => {
  const b = await body(req);
  const session = typeof b.session === "string" && b.session ? b.session : null;
  return json({ cancelled: pressService.cancel(session) });
});
/* ---- type_element: bekleyen yazma onayı ---- */
on("GET", "/type/pending", () => json({ pending: typeService.pendingCount() }));
on("POST", "/type/cancel", async (req) => {
  const b = await body(req);
  const session = typeof b.session === "string" && b.session ? b.session : null;
  return json({ cancelled: typeService.cancel(session) });
});
on("GET", "/speculation/status", () => json({ timing: SPEC_TIMING, prewarm: speculativePrewarmEnabled(), note: "Speculation yalnızca hazırlık yapar; tıklamaz, yazmaz, açmaz" }));
on("POST", "/speculation/predict", async (req) => {
  const b = await body(req);
  const intent = predictSpeculativeIntent(String(b.text ?? ""));
  return json({ intent, prepare: preparePlan(intent) });
});

/* ---- Hafıza (MemoryStore): görevler + notlar + geçmiş ---- */
on("GET", "/memory/tasks", () => json({ tasks: memory.listTasks(), states: TASK_STATES }));
on("POST", "/memory/tasks", async (req) => {
  const b = await body(req);
  const title = typeof b.title === "string" ? b.title.trim() : "";
  if (!title) return bad("title gerekli");
  return json({ task: memory.createTask(title) });
});
on("PATCH", "/memory/tasks/:id", async (req, _u, [id]) => {
  const b = await body(req);
  const state = typeof b.state === "string" ? (b.state as TaskState) : undefined;
  if (state && !TASK_STATES.includes(state)) return bad("state: active | paused | interrupted | completed");
  const t = memory.updateTask(Number(id), {
    title: typeof b.title === "string" ? b.title : undefined,
    state,
    lastSummary: typeof b.lastSummary === "string" ? b.lastSummary : undefined,
  });
  return t ? json({ task: t }) : bad("Görev yok", 404);
});
on("GET", "/memory/notes", (_r, url) => {
  const scope = url.searchParams.get("scope") as NoteScope | null;
  const task = url.searchParams.get("task");
  if (scope && !NOTE_SCOPES.includes(scope)) return bad("scope: preference | global | task");
  return json({ notes: memory.notes({ scope: scope ?? undefined, taskId: task ? Number(task) : undefined }) });
});
on("POST", "/memory/notes", async (req) => {
  const b = await body(req);
  if (!NOTE_SCOPES.includes(b.scope)) return bad("scope: preference | global | task");
  const r = memory.setNote(b.scope, String(b.keyPath ?? ""), String(b.content ?? ""), Number(b.taskId ?? 0));
  if (!r.ok) return bad(r.error === "secretRejected" ? "Gizli bilgi içeren içerik reddedildi (secretRejected)" : "Kapsam/anahtar geçersiz", r.error === "secretRejected" ? 422 : 400);
  return json(r);
});
on("PATCH", "/memory/notes/:id", async (req, _u, [id]) => {
  const b = await body(req);
  const r = memory.updateNote(Number(id), String(b.content ?? ""));
  if (!r.ok) return bad(r.error === "secretRejected" ? "Gizli bilgi içeren içerik reddedildi (secretRejected)" : "Not yok", r.error === "secretRejected" ? 422 : 404);
  return json(r);
});
on("DELETE", "/memory/notes/:id", (_r, _u, [id]) => (memory.forgetNote(Number(id)) ? json({ ok: true }) : bad("Not yok", 404)));
on("POST", "/memory/notes/clear", async (req) => {
  const b = await body(req);
  if (!NOTE_SCOPES.includes(b.scope)) return bad("scope: preference | global | task");
  return json({ cleared: memory.clearScope(b.scope, Number(b.taskId ?? 0)) });
});
on("GET", "/memory/search", (_r, url) => json({ notes: memory.searchNotes(String(url.searchParams.get("q") ?? "")) }));
on("GET", "/memory/history", (_r, url) => {
  const task = url.searchParams.get("task");
  return json({ entries: memory.history(task ? Number(task) : undefined) });
});
on("POST", "/memory/history", async (req) => {
  const b = await body(req);
  const r = memory.addHistory({ taskId: Number(b.taskId ?? 0), role: String(b.role ?? "user"), text: String(b.text ?? "") });
  if (!r.ok) return bad(r.error === "secretRejected" ? "Gizli bilgi reddedildi (secretRejected)" : "Ekran görüntüsü verisi geçmişe yazılmaz", 422);
  return json(r);
});
on("DELETE", "/memory/history/:id", (_r, _u, [id]) => (memory.forgetHistory(Number(id)) ? json({ ok: true }) : bad("Kayıt yok", 404)));
on("POST", "/memory/history/clear", async (req) => {
  const b = await body(req);
  return json({ cleared: memory.clearHistory(b.taskId === undefined ? undefined : Number(b.taskId)) });
});

/* ---- parmak şıklatma (snap) ---- */
on("GET", "/snap/status", () => json(snap.status()));
on("POST", "/snap/test", async (req) => {
  let b: any = {};
  try {
    b = await body(req);
  } catch {}
  const r = await snap.simulate({ silence: b?.silence === true });
  return json(r, r.status === "ignored" ? 409 : r.status === "error" ? 500 : 200);
});

/* ---- Ajan görev çekirdeği (FAZ A): dry-run plan → onay → güvenli adımlar ---- */
on("GET", "/agent/briefing", () => json(briefing.get()));
on("GET", "/agent/tasks", () => json({ tasks: agentTasks.list() }));
on("GET", "/agent/tasks/:id", (_r, _u, [id]) => {
  const task = agentTasks.get(id);
  return task ? json({ task }) : bad("Görev yok", 404);
});
on("POST", "/agent/tasks", async (req) => {
  const b = await body(req);
  const sessionId = typeof b.session === "string" ? b.session : typeof b.sessionId === "string" ? b.sessionId : null;
  const s = sessionId ? sessions.get(sessionId) : null;
  if (sessionId && !s) return bad("Oturum yok", 404);
  const wt =
    typeof b.worktree === "string" ? b.worktree : typeof b.root === "string" ? b.root : typeof b.cwd === "string" ? b.cwd : (s?.worktree ?? null);
  const r = agentTasks.create({
    title: typeof b.title === "string" ? b.title : undefined,
    text: typeof b.text === "string" ? b.text : typeof b.goal === "string" ? b.goal : undefined,
    steps: b.steps,
    session: sessionId,
    worktree: wt,
  });
  return r.ok ? json({ task: r.task }) : bad(r.error, 400);
});
on("POST", "/agent/tasks/:id/confirm", async (_r, _u, [id]) => {
  const r = await agentTasks.confirm(id);
  return r.ok ? json({ task: r.task }) : bad(r.error, r.code ?? 400);
});
on("POST", "/agent/tasks/:id/pause", (_r, _u, [id]) => {
  const r = agentTasks.pause(id);
  return r.ok ? json({ task: r.task }) : bad(r.error, r.code ?? 400);
});
on("POST", "/agent/tasks/:id/resume", async (_r, _u, [id]) => {
  const r = await agentTasks.resume(id);
  return r.ok ? json({ task: r.task }) : bad(r.error, r.code ?? 400);
});
on("POST", "/agent/tasks/:id/cancel", (_r, _u, [id]) => {
  const r = agentTasks.cancel(id);
  return r.ok ? json({ task: r.task }) : bad(r.error, r.code ?? 400);
});

/* ---------- statik UI ---------- */
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".wav": "audio/wav",
};
const CSP = [
  "default-src 'self'",
  `connect-src 'self' ws://${HOST}:${PORT}`,
  "img-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:", // Vite küçük font dosyalarını data: olarak gömer
  "script-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

function serveStatic(pathname: string): Response {
  const rel = normalize(decodeURIComponent(pathname)).replace(/^(\.\.(\/|$))+/, "");
  let file = join(UI_DIST, rel === "/" ? "index.html" : rel);
  if (!file.startsWith(UI_DIST + "/") || !existsSync(file) || file.endsWith("/")) file = join(UI_DIST, "index.html");
  if (!existsSync(file)) return new Response("UI derlenmedi: bun run build:ui", { status: 503 });
  const ext = file.slice(file.lastIndexOf("."));
  const headers: Record<string, string> = { "content-type": MIME[ext] ?? "application/octet-stream", "x-content-type-options": "nosniff" };
  if (ext === ".html") headers["content-security-policy"] = CSP;
  if (file.includes("/assets/")) headers["cache-control"] = "public, max-age=31536000, immutable";
  return new Response(Bun.file(file), { headers });
}

/* ---------- sunucu ---------- */
type WsData = { term: string; detach?: () => void };

export function start(port = PORT) {
  // Tüm daemon konsol çıktısı tek dosyaya: <veri>/logs/yaren.log (audit.log ayrı kalır)
  installLogCapture("daemon");
  const server = Bun.serve<WsData>({
    hostname: HOST, // ASLA 0.0.0.0
    port,
    idleTimeout: 0, // SSE akışları uzun sürebilir
    async fetch(req, srv) {
      const url = new URL(req.url);
      const denied = guard(req);
      if (denied) return denied;
      const wsm = url.pathname.match(/^\/terminal\/([^/]+)$/);
      const isWs = !!wsm && req.headers.get("upgrade")?.toLowerCase() === "websocket";
      const isHealth = req.method === "GET" && url.pathname === "/health";
      // Ticket yalnızca SSE (/events) ve WebSocket yükseltmesinde kabul edilir; diğer uçlar Bearer ister.
      const ticketAllowed = (req.method === "GET" && url.pathname === "/events") || isWs;
      if (!isHealth && !authorized(req, url, ticketAllowed)) return yetkiYok();
      const bodyDenied = guardBody(req);
      if (bodyDenied) return bodyDenied;
      if (isWs) {
        if (!pty.has(wsm[1])) return bad("Terminal yok", 404);
        return srv.upgrade(req, { data: { term: wsm[1] } }) ? undefined : bad("WS yükseltme başarısız", 400);
      }
      for (const [method, re, h] of routes) {
        if (method !== req.method) continue;
        const m = url.pathname.match(re);
        if (!m) continue;
        try {
          return await h(req, url, m.slice(1).map(decodeURIComponent));
        } catch (e) {
          console.error(`[daemon] ${req.method} ${url.pathname}: ${(e as Error).message}`);
          return bad("İç hata", 500);
        }
      }
      if (req.method === "GET") return serveStatic(url.pathname);
      return bad("Bulunamadı", 404);
    },
    websocket: {
      maxPayloadLength: 1 << 20,
      open(ws) {
        ws.data.detach =
          pty.attach(ws.data.term, (chunk) => {
            if (chunk === null) ws.close(1000, "çıkış");
            else ws.send(chunk);
          }) ?? undefined;
      },
      message(ws, msg) {
        const text = typeof msg === "string" ? msg : new TextDecoder().decode(msg);
        pty.handleMessage(ws.data.term, text); // "\u0000{json}" resize; gerisi ham klavye (\x03, \x0c dahil)
      },
      close(ws) {
        ws.data.detach?.();
      },
    },
  });
  if (process.env.YAREN_SCHEDULER !== "0") scheduler.run();
  if (process.env.YAREN_BRIEFING !== "0") briefing.start();
  // Kulak modelini arka planda ısıt (Seda ~12 sn): ilk oturum hazır worker'ı kullanır.
  if (process.env.YAREN_VOICE_PREWARM === "1") prewarmEar();
  void startWindowWatcher(); // context-sniffer pencere watcher'ı (KWin betiği + journal) — arka planda ısınır
  console.log(`[daemon] yaren-linux-dive ${VERSION} → http://${HOST}:${server.port}  (veri: ${DATA_DIR})`);
  audit({ model: null, action: "daemon", command: "başlat", result: `pid ${process.pid}` });
  return server;
}

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  scheduler.stop();
  briefing.stop();
  for (const c of sessions.running.values()) c.abort();
  earSess?.cancel();
  earSess = null;
  stopWake();
  stopEar();
  pty.killAll();
  stopAllMcp();
  await stopWindowWatcher().catch(() => {}); // KWin betiğini kaldır, journalctl takipçisini kapat
  // Kapanırken worktree'li oturumların diff'ini kaydet (en fazla 3 sn)
  const snaps = sessions.list().filter((s) => s.worktree).slice(0, 20).map((s) => sessions.snapshot(s.id).catch(() => {}));
  await Promise.race([Promise.all(snaps), Bun.sleep(3000)]);
  try { memory.close(); } catch {}
  try { db.close(); } catch {}
  process.exit(0);
}

if (import.meta.main) {
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  start();
}
