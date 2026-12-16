/**
 * Speculation + ses zamanlaması — ARCHITECTURE.md birebir (Earlybird-29M kalır, yeni STT modeli yok).
 * Sayılar değiştirilmez: 10 ms mono PCM, 16 kHz, 120 ms konuşma başlangıcı, 300 ms pre-roll,
 * 420/560 ms kısa/uzun söz, 25 sn klip sonu, ~950 ms kısmi transkript, 200 ms endpointCandidate,
 * 60 sn uygulama dizini TTL'i. Speculation ASLA tıklamaz/yazmaz/uygulama etkinleştirmez/URL açmaz.
 */

export const SPEC_TIMING = {
  pcmChunkMs: 10,
  sampleRate: 16000,
  speechStartMs: 120,
  preRollMs: 300,
  shortUtteranceMs: 420,
  longUtteranceMs: 560,
  maxClipMs: 25000,
  partialEveryMs: 950,
  endpointCandidateMs: 200,
  appIndexTtlMs: 60000,
} as const;

/** Yaren karşılığı: `defaults write ... speculativePrewarm -bool false` → `YAREN_SPECULATIVE_PREWARM=0`. */
export function speculativePrewarmEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.YAREN_SPECULATIVE_PREWARM !== "0";
}

/* ------------------------------ bilinen uygulama / site sözlüğü (EN + ES) ------------------------------ */

export const KNOWN_APPS: Record<string, string> = {
  youtube: "youtube",
  spotify: "spotify",
  chrome: "google-chrome",
  chromium: "chromium",
  firefox: "firefox",
  vscode: "code",
  "vs code": "code",
  code: "code",
  telegram: "telegram",
  discord: "discord",
  slack: "slack",
  dolphin: "dolphin",
  kate: "kate",
  terminal: "konsole",
  konsole: "konsole",
};
export const KNOWN_SITES: Record<string, string> = {
  youtube: "youtube.com",
  google: "google.com",
  gmail: "mail.google.com",
  github: "github.com",
  spotify: "open.spotify.com",
  twitter: "x.com",
  x: "x.com",
};

const OPEN_VERBS = ["open", "launch", "start", "show", "abre", "abrir", "inicia", "muestra"];
const QUESTION_RE = /(\?\s*$|^(what|where|who|how|why|when|cuando|cuándo|que|qué|como|cómo|donde|dónde|cuál|cual|por que|por qué)\b)/i;
const NEGATIVE_RE = /\b(no abras|no abrir|don't open|dont open|do not open|not now|cuando termine|maybe later|later|todavía no|todavia no)\b/i;
const CANCEL_RE = /\b(never mind|nevermind|forget it|olvídalo|olvidalo|da igual|cancel that|cancelar eso)\b/i;
const SELF_CORRECT_RE = /\b(no,\s*mejor|no mejor|no,\s*better|actually|mejor)\s+([\p{L}][\p{L}\d ]{0,30})/iu;

export type SpecIntent = { intent: "none"; reason: string } | { intent: "openApp" | "openSite"; target: string; prepareOnly: true; confidence: number };

/**
 * SpeculativeIntentPredictor — eylem fiili + bilinen uygulama/site.
 * Sorular, olumsuz/ertelenmiş istekler, vazgeçmeler ve kendini düzeltmeler eşleştirmeden ÖNCE ele alınır.
 * Çıktı yalnızca "hazırlık" önerir; eylem/tıklama/URL açma ASLA yoktur.
 */
export function predictSpeculativeIntent(text: string): SpecIntent {
  const t = String(text ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  if (!t) return { intent: "none", reason: "empty" };
  if (CANCEL_RE.test(t)) return { intent: "none", reason: "cancelled" };
  if (NEGATIVE_RE.test(t)) return { intent: "none", reason: "negative" };
  if (QUESTION_RE.test(t)) return { intent: "none", reason: "question" };
  let body = t;
  const sc = SELF_CORRECT_RE.exec(t);
  const hadVerb = t.split(" ").some((w) => OPEN_VERBS.includes(w));
  if (sc) body = sc[2].trim(); // kendini düzeltme: son söylenen hedef geçerli (fiil önceki cümleden gelir)
  const words = body.split(" ");
  const verbIdx = words.findIndex((w) => OPEN_VERBS.includes(w));
  let rest: string;
  if (verbIdx >= 0) rest = words.slice(verbIdx + 1).join(" ").trim();
  else if (hadVerb) rest = body; // "abre YouTube, no, mejor Spotify" → fiil "abre", hedef "spotify"
  else return { intent: "none", reason: "no-verb" };
  if (!rest) return { intent: "none", reason: "no-target" };
  const matches = (name: string) => rest === name || rest.startsWith(name + " ") || rest.endsWith(" " + name);
  for (const [name, app] of Object.entries(KNOWN_APPS)) {
    if (matches(name)) return { intent: "openApp", target: app, prepareOnly: true, confidence: 0.9 };
  }
  for (const [name, host] of Object.entries(KNOWN_SITES)) {
    if (matches(name)) return { intent: "openSite", target: host, prepareOnly: true, confidence: 0.85 };
  }
  return { intent: "none", reason: "unknown-target" }; // bilinmeyen hedef: hazırlık yok (uydurma yok)
}

/* ------------------------------ hazırlık (ekranı değiştirmeyen) ------------------------------ */

export type PreparePlan = { kind: "warmAppIndex" | "resolveHost" | "none"; target?: string };

/** Güven yeterliyse yalnızca ekranı değiştirmeyen hazırlık planı (tıklama/yazma/açma YOK). */
export function preparePlan(intent: SpecIntent): PreparePlan {
  if (intent.intent === "openApp") return { kind: "warmAppIndex", target: intent.target };
  if (intent.intent === "openSite") return { kind: "resolveHost", target: intent.target };
  return { kind: "none" };
}

export class InstalledApplicationIndex {
  private at = 0;
  private apps: Map<string, string> | null = null;
  constructor(private loader: () => Record<string, string>, private ttlMs = SPEC_TIMING.appIndexTtlMs) {}
  /** Söylenen adı çöz; TTL (60 sn) içinde önbellekten döner. */
  resolve(name: string, now = Date.now()): string | null {
    if (!this.apps || now - this.at > this.ttlMs) {
      this.apps = new Map(Object.entries(this.loader()).map(([k, v]) => [k.toLowerCase(), v]));
      this.at = now;
    }
    const key = String(name ?? "").trim().toLowerCase();
    for (const [k, v] of this.apps) if (key === k || key.startsWith(k + " ") || key.endsWith(" " + k)) return v;
    return null;
  }
  ageMs(now = Date.now()): number {
    return now - this.at;
  }
}

/* ------------------------------ endpointCandidate + sıra koruması ------------------------------ */

export type SpecEvent =
  | { ev: "partialAccepted"; utteranceId: number }
  | { ev: "partialRejected"; utteranceId: number; reason: "stale" | "finished" }
  | { ev: "endpointCandidate"; utteranceId: number; clip: string }
  | { ev: "endpointCandidateRevoked"; utteranceId: number; clip: string }
  | { ev: "final"; utteranceId: number; text: string };

/**
 * Sıralama: söz kimlikleri yalnızca artar; sonlandırılan/iptal edilen söze artık kısmi transkript kabul edilmez.
 * Geç gelen eski söz iş başlatamaz.
 * endpointCandidate == 200 ms sessizlik sonrası; klip final kliple aynıysa transkripsiyon yeniden kullanılır,
 * konuşma devam ederse endpointCandidateRevoked ile atılır. Aday yalnızca sessizlik bitişi gürültü kilit
 * kırıcıdan ÖNCE gelecekse verilir (`noiseLockBeforeSilenceEnd` → aday verilmez).
 */
export class SpeculationCoordinator {
  private nextId = 0;
  private active = 0;
  private finished = new Set<number>();
  private cancelled = new Set<number>();
  private candidates = new Map<number, string>(); // utteranceId -> clip hash (geçerli aday)
  readonly events: SpecEvent[] = [];

  beginUtterance(): number {
    this.nextId += 1;
    this.active = this.nextId;
    return this.active;
  }

  /** Yeni söz başlayınca önceki söz geçersiz olur (iptal edilen söze kısmi kabul edilmez). */
  cancelUtterance(id: number): boolean {
    this.cancelled.add(id);
    this.candidates.delete(id);
    if (this.active === id) this.active = 0;
    return true;
  }

  acceptPartial(utteranceId: number, text: string): boolean {
    void text;
    if (this.finished.has(utteranceId) || this.cancelled.has(utteranceId)) {
      this.events.push({ ev: "partialRejected", utteranceId, reason: "finished" });
      return false;
    }
    if (utteranceId !== this.active) {
      this.events.push({ ev: "partialRejected", utteranceId, reason: "stale" });
      return false;
    }
    this.events.push({ ev: "partialAccepted", utteranceId });
    return true;
  }

  /** Aday yalnızca sessizlik bitişi gürültü kilit kırıcıdan önce gelecekse verilir. */
  offerEndpointCandidate(utteranceId: number, clip: string, opts: { noiseLockBeforeSilenceEnd?: boolean } = {}): boolean {
    if (utteranceId !== this.active || this.finished.has(utteranceId) || this.cancelled.has(utteranceId)) return false;
    if (opts.noiseLockBeforeSilenceEnd) return false;
    this.candidates.set(utteranceId, clip);
    this.events.push({ ev: "endpointCandidate", utteranceId, clip });
    return true;
  }

  /** Konuşma devam ederse aday iptal edilir. */
  revokeEndpointCandidate(utteranceId: number): boolean {
    const clip = this.candidates.get(utteranceId);
    if (clip === undefined) return false;
    this.candidates.delete(utteranceId);
    this.events.push({ ev: "endpointCandidateRevoked", utteranceId, clip });
    return true;
  }

  /** Final klip adayla aynıysa transkripsiyon yeniden kullanılabilir. */
  finalClipReusable(utteranceId: number, finalClip: string): boolean {
    return this.candidates.get(utteranceId) === finalClip;
  }

  finishUtterance(utteranceId: number, text: string): boolean {
    if (utteranceId !== this.active || this.cancelled.has(utteranceId)) return false;
    this.finished.add(utteranceId);
    this.candidates.delete(utteranceId);
    this.active = 0;
    this.events.push({ ev: "final", utteranceId, text });
    return true;
  }

  get activeUtterance(): number {
    return this.active;
  }
}
