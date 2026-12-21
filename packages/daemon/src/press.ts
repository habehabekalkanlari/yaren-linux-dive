/**
 * press_element — AT-SPI Action ile düğmeye basma akışı.
 * Basma HEMEN olmaz: Guide ile bul + işaretle → sohbet + sesli onay sorusu →
 * "bas/evet/onayla" ise AT-SPI DoAction (press/click/activate) → tekrar tara.
 * "yok/vazgeç/Esc" ya da 30 sn zaman aşımı → basılmaz.
 */
import {
  isPasswordRole,
  isPressableGuideRole,
  normalizeGuideText,
  type GuideResult,
  type GuideTarget,
  type PressAtspiResult,
} from "./guide";
import { classifyConfirmationReply, type ConfirmationReplyIntent } from "./safety";

export const PRESS_CONFIRM_TIMEOUT_MS = 30_000;

const DANGEROUS_PRESS_ROOTS = [
  "sil", "kaldir", "kapat", "cikis", "gonder", "delete", "remove", "close", "quit", "exit", "send", "buy",
];

export function isDangerousPressLabel(name: string): boolean {
  const n = normalizeGuideText(name);
  if (!n) return false;
  if (n.includes("satin al")) return true;
  const tokens = n.split(" ").filter(Boolean);
  return tokens.some((tok) => DANGEROUS_PRESS_ROOTS.some((root) => tok === root || tok.startsWith(root)));
}

/** Onay sorusu: tehlikeli etikette etiket aynen söylenir ve "emin misin?" eklenir. */
export function pressQuestion(name: string, _role?: string): string {
  const label = (name || "Öğe").trim();
  if (isDangerousPressLabel(label)) return `'${label}' düğmesine basayım mı abi, emin misin?`;
  return `${label} düğmesine basayım mı abi?`;
}

const APPROVE_PRESS_WORDS = new Set([
  "bas", "basar", "basin", "basalim", "basabilir", "basbakalim", "press", "tikla", "onayla", "onay", "evet", "tamam", "olur", "yap", "yes", "ok", "okay",
]);
const DENY_PRESS_WORDS = new Set([
  "yok", "vazgec", "esc", "escape", "iptal", "hayir", "dur", "bekle", "no", "cancel", "stop",
]);

/** Mevcut classifyConfirmationReply tabanı + basma sözcükleri (bas/vazgeç/Esc/yok). */
export function classifyPressReply(text: string): ConfirmationReplyIntent {
  const raw = String(text ?? "").trim();
  if (!raw) return "ambiguous";
  const norm = normalizeGuideText(raw.replace(/[.,!?;:¡¿"'`]+/g, " "));
  const tokens = norm.split(" ").filter(Boolean);
  if (tokens.some((t) => DENY_PRESS_WORDS.has(t))) return "deny";
  if (tokens.some((t) => APPROVE_PRESS_WORDS.has(t))) return "approve";
  return classifyConfirmationReply(raw);
}

export type PressRequestResult =
  | { status: "not_found"; message: string }
  | { status: "not_pressable"; message: string }
  | { status: "awaiting"; message: string; output: string };

export type PressReplyOutcome = {
  outcome: "approved" | "denied";
  session: string | null;
  query: string;
  name: string;
  role: string;
  message: string;
  press?: PressAtspiResult;
};

export type PressServiceLike = {
  request(query: string, session: string | null): Promise<PressRequestResult>;
  reply(session: string | null, text: string): Promise<PressReplyOutcome | null>;
};

export type PressServiceDeps = {
  lookup: (query: string) => Promise<GuideResult>;
  /** Guide overlay olayını yayınlar (SSE "guide"). */
  mark: (query: string, result: GuideTarget) => void;
  press: (query: string, target: { name: string; role: string }) => Promise<PressAtspiResult>;
  /** 30 sn zaman aşımıyla onay iptal olunca çağrılır. */
  onExpire?: (info: { session: string | null; query: string; name: string; role: string }) => void;
  timeoutMs?: number;
};

type PendingEntry = {
  session: string | null;
  query: string;
  target: GuideTarget;
  question: string;
  dangerous: boolean;
  createdAt: number;
  timer: ReturnType<typeof setTimeout>;
};

/** Basma sonucu → kısa Türkçe cevap. Değişiklik görülmezse uydurmadan "Bastım abi." */
export function pressOutcomeMessage(name: string, r: PressAtspiResult): string {
  if (!r.pressed) {
    if (r.reason === "no_action" || r.reason === "not_pressable") return "Bu düğmeye basamıyorum abi.";
    if (r.reason === "not_found") return "Bulamadım abi.";
    return "Basamadım abi.";
  }
  if (!r.changed) return "Bastım abi.";
  switch (r.change) {
    case "checked":
      return `${name} işaretlendi abi.`;
    case "unchecked":
      return `${name} işareti kaldırıldı abi.`;
    case "window_opened":
      return "Pencere açıldı abi.";
    case "window_closed":
      return "Pencere kapandı abi.";
    case "state_changed":
      return `${name} değişti abi.`;
    case "target_gone":
      return "Ekran değişti abi.";
    case "windows_changed":
      return "Pencere listesi değişti abi.";
    default:
      return "Ekranda değişiklik var abi.";
  }
}

export class PressService implements PressServiceLike {
  private timeoutMs: number;

  constructor(private deps: PressServiceDeps) {
    this.timeoutMs = deps.timeoutMs ?? PRESS_CONFIRM_TIMEOUT_MS;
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

  async request(query: string, session: string | null): Promise<PressRequestResult> {
    const q = String(query ?? "").trim();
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
    // Şifre alanına ASLA basılmaz; yalnızca basılabilir roller.
    if (isPasswordRole(target.role) || !isPressableGuideRole(target.role)) {
      return { status: "not_pressable", message: "Bu düğmeye basamıyorum abi." };
    }

    this.deps.mark(q, target);
    const question = pressQuestion(target.name, target.role);
    const dangerous = isDangerousPressLabel(target.name);

    // Aynı oturumda eski bekleyen onay varsa yenisiyle değiştirilir (basılmadan).
    this.dropSession(session);
    const entry: PendingEntry = {
      session,
      query: q,
      target,
      question,
      dangerous,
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
    });
  }

  /** Kullanıcı yanıtı: onay/iptal ise bekleyeni tüketir; ilgisiz mesajsa null (normal sohbet). */
  async reply(session: string | null, text: string): Promise<PressReplyOutcome | null> {
    const entry = this.find(session);
    if (!entry) return null;
    const intent = classifyPressReply(text);
    if (intent !== "approve" && intent !== "deny") return null;
    this.remove(entry);

    if (intent === "deny") {
      return {
        outcome: "denied",
        session: entry.session,
        query: entry.query,
        name: entry.target.name,
        role: entry.target.role,
        message: "Tamam abi, basmadım.",
      };
    }

    let press: PressAtspiResult;
    try {
      press = await this.deps.press(entry.query, { name: entry.target.name, role: entry.target.role });
    } catch (e) {
      press = { ok: false, pressed: false, reason: "helper_error", detail: String((e as Error)?.message ?? e) };
    }
    return {
      outcome: "approved",
      session: entry.session,
      query: entry.query,
      name: entry.target.name,
      role: entry.target.role,
      message: pressOutcomeMessage(entry.target.name, press),
      press,
    };
  }

  /** Elle iptal (yok/vazgeç/Esc veya Esc düğmesi). */
  cancel(session: string | null): boolean {
    const entry = this.find(session);
    if (!entry) return false;
    return this.remove(entry);
  }
}
