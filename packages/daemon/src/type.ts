/**
 * type_element — AT-SPI EditableText ile alana yazma akışı.
 * Yazma HEMEN olmaz: Guide ile bul + işaretle → sohbet + sesli onay sorusu →
 * "yaz/evet/onayla" ise SetTextContents (önce içindekini siler) → geri okuyup doğrula.
 * "yok/vazgeç/Esc" ya da 30 sn zaman aşımı → yazılmaz. Şifre alanına asla dokunulmaz.
 * Enter yalnızca kullanıcı açıkça istediyse (aynı onayla) çağrılır.
 */
import {
  isPasswordRole,
  isWritableGuideRole,
  type GuideResult,
  type GuideTarget,
  type TypeAtspiResult,
} from "./guide";
import { classifyConfirmationReply, type ConfirmationReplyIntent } from "./safety";

export const TYPE_CONFIRM_TIMEOUT_MS = 30_000;

const APPROVE_TYPE_WORDS = new Set([
  "yaz", "yazar", "yazin", "yazsin", "yazalim", "yazabilir", "yazbakalim", "write", "type",
  "onayla", "onay", "evet", "tamam", "olur", "yap", "yes", "ok", "okay",
]);
const DENY_TYPE_WORDS = new Set([
  "yok", "vazgec", "esc", "escape", "iptal", "hayir", "dur", "bekle", "no", "cancel", "stop", "yazma",
]);

/** Mevcut classifyConfirmationReply tabanı + yazma sözcükleri (yaz/evet/onayla; yok/vazgeç/Esc). */
export function classifyTypeReply(text: string): ConfirmationReplyIntent {
  const raw = String(text ?? "").trim();
  if (!raw) return "ambiguous";
  const norm = normalizeReply(raw);
  const tokens = norm.split(" ").filter(Boolean);
  if (tokens.some((t) => DENY_TYPE_WORDS.has(t))) return "deny";
  if (tokens.some((t) => APPROVE_TYPE_WORDS.has(t))) return "approve";
  return classifyConfirmationReply(raw);
}

function normalizeReply(raw: string): string {
  return raw
    .toLocaleLowerCase("tr-TR")
    .replace(/[ıİ]/g, "i")
    .replace(/ş/g, "s")
    .replace(/ğ/g, "g")
    .replace(/ü/g, "u")
    .replace(/ö/g, "o")
    .replace(/ç/g, "c")
    .replace(/â/g, "a")
    .replace(/î/g, "i")
    .replace(/û/g, "u")
    .replace(/[.,!?;:¡¿"'`’‘]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function quotePreview(s: string, max = 80): string {
  const flat = String(s ?? "").replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max - 1) + "…" : flat;
}

/** Onay sorusu: alan adı + yazılacak metin; varsayılan olarak önce içindekini siler. */
export function typeQuestion(name: string, text: string, enter = false): string {
  const label = (name || "Alan").trim();
  const shown = quotePreview(text);
  return enter
    ? `'${label}' alanındaki içindekini silip '${shown}' yazıp Enter'a basayım mı abi?`
    : `'${label}' alanındaki içindekini silip '${shown}' yazayım mı abi?`;
}

export type TypeRequestResult =
  | { status: "not_found"; message: string }
  | { status: "not_writable"; message: string }
  | { status: "awaiting"; message: string; output: string };

export type TypeReplyOutcome = {
  outcome: "approved" | "denied";
  session: string | null;
  query: string;
  name: string;
  role: string;
  text: string;
  message: string;
  type?: TypeAtspiResult;
};

export type TypeServiceLike = {
  request(query: string, text: string, enter: boolean, session: string | null): Promise<TypeRequestResult>;
  reply(session: string | null, text: string): Promise<TypeReplyOutcome | null>;
};

export type TypeServiceDeps = {
  lookup: (query: string) => Promise<GuideResult>;
  /** Guide overlay olayını yayınlar (SSE "guide"). */
  mark: (query: string, result: GuideTarget) => void;
  /** Onaydan sonra AT-SPI yazma + geri okuma doğrulaması. */
  write: (
    query: string,
    text: string,
    target: { name: string; role: string },
    enter: boolean,
  ) => Promise<TypeAtspiResult>;
  /** 30 sn zaman aşımıyla onay iptal olunca çağrılır. */
  onExpire?: (info: { session: string | null; query: string; name: string; role: string; text: string; enter: boolean }) => void;
  timeoutMs?: number;
};

type PendingEntry = {
  session: string | null;
  query: string;
  target: GuideTarget;
  text: string;
  enter: boolean;
  question: string;
  createdAt: number;
  timer: ReturnType<typeof setTimeout>;
};

/** Yazma sonucu → kısa Türkçe cevap. Doğrulama gerçek okunan metne dayanır; uydurma yok. */
export function typeOutcomeMessage(expected: string, r: TypeAtspiResult, enterRequested = false): string {
  if (!r.written) {
    if (r.reason === "no_editable_text" || r.reason === "not_writable") return "Bu alana yazamıyorum abi.";
    if (r.reason === "not_found") return "Bulamadım abi.";
    return "Yazamadım abi.";
  }
  let msg: string;
  if (r.verified === true) {
    if (r.actual === expected) msg = "Yazdım abi.";
    else if (!r.actual) msg = "Yazdım ama alan boş görünüyor abi.";
    else msg = `Yazdım ama alanda '${quotePreview(r.actual)}' görünüyor abi.`;
  } else {
    msg = "Yazdım abi ama doğrulayamadım.";
  }
  if (enterRequested) msg += r.enter?.pressed ? " Enter'a bastım." : " Enter'a basamadım.";
  return msg;
}

export class TypeService implements TypeServiceLike {
  private timeoutMs: number;

  constructor(private deps: TypeServiceDeps) {
    this.timeoutMs = deps.timeoutMs ?? TYPE_CONFIRM_TIMEOUT_MS;
  }

  private pending: PendingEntry[] = [];

  pendingCount(): number {
    return this.pending.length;
  }

  private find(session: string | null): PendingEntry | undefined {
    if (session !== null) {
      for (let i = this.pending.length - 1; i >= 0; i--) {
        if (this.pending[i].session === session) return this.pending[i];
      }
      return undefined;
    }
    return this.pending[this.pending.length - 1];
  }

  private remove(entry: PendingEntry): boolean {
    const idx = this.pending.indexOf(entry);
    if (idx < 0) return false;
    this.pending.splice(idx, 1);
    clearTimeout(entry.timer);
    return true;
  }

  private dropSession(session: string | null): void {
    for (let i = this.pending.length - 1; i >= 0; i--) {
      if (this.pending[i].session === session) {
        clearTimeout(this.pending[i].timer);
        this.pending.splice(i, 1);
      }
    }
  }

  async request(query: string, text: string, enter: boolean, session: string | null): Promise<TypeRequestResult> {
    const q = String(query ?? "").trim();
    const value = String(text ?? "");
    if (!value) return { status: "not_writable", message: "Bu alana yazamıyorum abi." };
    let result: GuideResult;
    try {
      result = await this.deps.lookup(q);
    } catch {
      result = { found: false };
    }
    if (!result.found || result.tooBroad || result.noCoords) {
      return { status: "not_found", message: "Bulamadım abi." };
    }
    const target = result as GuideTarget;
    // Şifre alanına ASLA yazılmaz, işaretlenmez, okunmaz; yalnızca yazılabilir roller.
    if (isPasswordRole(target.role) || !isWritableGuideRole(target.role)) {
      return { status: "not_writable", message: "Bu alana yazamıyorum abi." };
    }

    this.deps.mark(q, target);
    const wantEnter = enter === true;
    const question = typeQuestion(target.name, value, wantEnter);

    // Aynı oturumda eski bekleyen onay varsa yenisiyle değiştirilir (yazılmadan).
    this.dropSession(session);
    const entry: PendingEntry = {
      session,
      query: q,
      target,
      text: value,
      enter: wantEnter,
      question,
      createdAt: Date.now(),
      timer: setTimeout(() => this.expire(entry), this.timeoutMs),
    };
    entry.timer.unref?.();
    this.pending.push(entry);

    return {
      status: "awaiting",
      message: question,
      output: JSON.stringify({
        awaiting_confirmation: true,
        query: q,
        found: true,
        name: target.name,
        role: target.role,
        text: value,
        enter: wantEnter,
      }),
    };
  }

  private expire(entry: PendingEntry): void {
    if (!this.remove(entry)) return;
    this.deps.onExpire?.({
      session: entry.session,
      query: entry.query,
      name: entry.target.name,
      role: entry.target.role,
      text: entry.text,
      enter: entry.enter,
    });
  }

  /** Kullanıcı yanıtı: onay/iptal ise bekleyeni tüketir; ilgisiz mesajsa null (normal sohbet). */
  async reply(session: string | null, text: string): Promise<TypeReplyOutcome | null> {
    const entry = this.find(session);
    if (!entry) return null;
    const intent = classifyTypeReply(text);
    if (intent !== "approve" && intent !== "deny") return null;
    this.remove(entry);

    if (intent === "deny") {
      return {
        outcome: "denied",
        session: entry.session,
        query: entry.query,
        name: entry.target.name,
        role: entry.target.role,
        text: entry.text,
        message: "Tamam abi, yazmadım.",
      };
    }

    let written: TypeAtspiResult;
    try {
      written = await this.deps.write(entry.query, entry.text, { name: entry.target.name, role: entry.target.role }, entry.enter);
    } catch (e) {
      written = { ok: false, written: false, reason: "helper_error", detail: String((e as Error)?.message ?? e) };
    }
    return {
      outcome: "approved",
      session: entry.session,
      query: entry.query,
      name: entry.target.name,
      role: entry.target.role,
      text: entry.text,
      message: typeOutcomeMessage(entry.text, written, entry.enter),
      type: written,
    };
  }

  /** Elle iptal (yok/vazgeç/Esc veya Esc düğmesi). */
  cancel(session: string | null): boolean {
    const entry = this.find(session);
    if (!entry) return false;
    return this.remove(entry);
  }
}
