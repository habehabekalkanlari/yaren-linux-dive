/**
 * SafetyPolicy — Cloudglide SafetyPolicy.swift birebir (Linux karşılıklarıyla):
 * risk kademeleri (safe / reversible / consequential / forbidden), yasak güvenlik uygulamaları,
 * sonucu olan uygulamalar, rutin gönderi yetkisi (7 koşulun hepsi), onay yanıtı sınıflandırıcısı,
 * tutulan girdi defteri (InputStateLedger). Yeni yasak eklenmez; macOS paket ID'leri Linux adlarına çevrildi.
 */

export type ActionRiskTier = "safe" | "reversible" | "consequential" | "forbidden";
export const ACTION_RISK_TIERS: ActionRiskTier[] = ["safe", "reversible", "consequential", "forbidden"];

/** Kimlik / güvenlik uygulamaları — açmak/kontrol etmek YASAK (Linux adları). */
export const FORBIDDEN_APPS = ["keepassxc", "1password", "gnome-keyring", "seahorse", "kwallet"];
export const FORBIDDEN_APP_RE = /(keepass|1password|gnome-keyring|seahorse|kwallet|password|keychain)/i;

/** Sonucu olan uygulamalar: Return / yeni satır / gönderi önce onay ister. */
export const CONSEQUENTIAL_APPS = ["systemsettings", "sistem ayarları", "thunderbird", "mail", "mesajlar", "messages", "discord", "slack"];
const CONSEQUENTIAL_APP_RE = /(systemsettings|sistem ayarlar[ıi]|system settings|thunderbird|\bmail\b|mesajlar|\bmessages\b|discord|slack)/i;

function rx(words: readonly string[]): RegExp {
  const esc = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return new RegExp(`(?<![\\p{L}\\p{N}])(${esc})(?![\\p{L}\\p{N}])`, "iu");
}
/** Türkçe ek alabilen kökler: baş harf sınırı yeter (şifreyi, göndermeden, sildim…). */
function rxPrefix(words: readonly string[]): RegExp {
  const esc = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return new RegExp(`(?<![\\p{L}\\p{N}])(${esc})`, "iu");
}

/** Yüksek etkili / yıkıcı eylem sözcükleri (EN + ES birebir; TR kökler ayrı, ek toleranslı). */
export const HIGH_IMPACT_TERMS = [
  "delete", "remove", "erase", "trash", "uninstall", "format",
  "eliminar", "borrar", "pay", "payment", "purchase", "checkout", "buy", "transfer", "wire", "invoice",
  "pagar", "pago", "compra", "transferir", "factura", "dinero", "dolares", "dólares", "euros", "usd",
  "password", "token", "secret", "api key", "credential", "contraseña", "contrasena", "clave",
  "@everyone", "@channel", "@here", "broadcast", "all channels", "publish publicly", "publicar", "a todos", "masivo", "tweet", "post publicly",
] as const;
export const HIGH_IMPACT_TR = ["sil", "kaldır", "ödeme", "öde", "satın al", "şifre", "herkese", "yayınla"] as const;
export const HIGH_IMPACT_RE = rx(HIGH_IMPACT_TERMS);
const HIGH_IMPACT_TR_RE = rxPrefix(HIGH_IMPACT_TR);
export function hasHighImpact(text: string): boolean {
  return HIGH_IMPACT_RE.test(text) || HIGH_IMPACT_TR_RE.test(text);
}

/** Yıkıcı komut/sözcükler (spec 10.2). */
export const DESTRUCTIVE_TERMS = ["rm -rf", "rm -fr", "sudo", "mkfs", "dd if=", "shutdown", "reboot", "diskutil erase", "sil", "kaldır", "boşalt", "satın al", "ödeme", "onayla", "diski biçimlendir", "eliminar", "borrar", "pagar", "comprar"] as const;
export const DESTRUCTIVE_RE = /(\brm\s+-[a-z]*[rf]|\bsudo\b|\bmkfs|\bdd\s+if=|\bshutdown\b|\breboot\b|\bdiskutil\s+erase\b|\bwipefs\b)/i;

export function isForbiddenApp(app?: string | null, windowTitle?: string | null): boolean {
  const a = String(app ?? "");
  const t = String(windowTitle ?? "");
  if (FORBIDDEN_APP_RE.test(a)) return true;
  return FORBIDDEN_APP_RE.test(t) && !/\b(yaren|freefall)\b/i.test(a);
}

export function isConsequentialApp(app?: string | null, windowTitle?: string | null): boolean {
  return CONSEQUENTIAL_APP_RE.test(String(app ?? "")) || CONSEQUENTIAL_APP_RE.test(String(windowTitle ?? ""));
}

export type RiskInput = {
  action: string;
  command?: string;
  text?: string;
  key?: string;
  target?: string;
  app?: string | null;
  windowTitle?: string | null;
  instruction?: string;
  focusedField?: string;
  routineSendAuthorized?: boolean;
};

const SAFE_ACTIONS = new Set(["mouse_move", "scroll", "wait", "note", "clear_notes", "notify", "finish"]);
const SEND_HINT_RE = /(send|submit|gönder|enviar|manda|envia)/i;

/** Eylem + bağlam → risk kademesi (sıra: forbidden > consequential > safe > reversible). */
export function classifyActionRisk(input: RiskInput): ActionRiskTier {
  const action = String(input.action ?? "").toLowerCase();
  if (isForbiddenApp(input.app, input.windowTitle)) return "forbidden";

  const text = `${input.command ?? ""}\n${input.text ?? ""}\n${input.target ?? ""}`;
  const key = String(input.key ?? "").toLowerCase().replace(/\s+/g, " ").trim();

  // Ctrl+Delete (çöp) ve Ctrl+Q (uygulama kapat) → consequential
  if (/(ctrl|cmd|command)\+(delete|del|backspace)/.test(key) || /(ctrl|cmd|command)\+q\b/.test(key)) return "consequential";
  // iletişim / hassas uygulamada Return / yeni satır / gönderi → onay
  if (isConsequentialApp(input.app, input.windowTitle)) {
    if (/^(return|enter|shift\+return|shift\+enter)$/.test(key)) return "consequential";
    if (action === "type" && /(\n|return|enter)/i.test(String(input.text ?? ""))) return "consequential";
  }
  if ((action === "click" || action === "shortcut") && SEND_HINT_RE.test(`${input.target ?? ""} ${input.instruction ?? ""}`) && input.routineSendAuthorized !== true) return "consequential";
  if (DESTRUCTIVE_RE.test(text) || DESTRUCTIVE_RE.test(String(input.command ?? ""))) return "consequential";
  if (action === "exec" || action === "type") {
    if (hasHighImpact(text)) return "consequential";
  }

  if (SAFE_ACTIONS.has(action)) return "safe";
  if (action === "open_app" || action === "shortcut" || action === "key" || action === "type" || action === "click" || action === "mcp" || action === "file_write" || action === "exec") return "reversible";
  return "reversible";
}

/* ------------------------------ Rutin gönderi yetkisi (7 koşul) ------------------------------ */

export const DRAFT_TERMS = [
  "draft", "borrador", "prepare", "prepara", "redacta", "dicta", "dictate", "only type", "solo escribe", "solo dicta",
  "don't send", "dont send", "do not send", "no envies", "no mandes", "without sending", "sin enviar", "before sending",
  "antes de enviar", "for review", "para revisar", "let me review",
] as const;
export const DRAFT_TR = ["taslak", "sadece yaz", "gönderme", "göndermeden", "incelemem için"] as const;
export const DRAFT_RE = rx(DRAFT_TERMS);
const DRAFT_TR_RE = rxPrefix(DRAFT_TR);
export function hasDraftTerm(text: string): boolean {
  return DRAFT_RE.test(text) || DRAFT_TR_RE.test(text);
}

export const AMBIGUOUS_TARGET_TERMS = [
  "someone", "anybody", "anyone", "whichever", "whatever chat", "which chat", "not sure", "maybe", "perhaps", "might",
  "alguien", "algun chat", "algún chat", "cualquier chat", "a cual chat", "no se a quien", "quizas", "quizás", "tal vez",
] as const;
export const AMBIGUOUS_TARGET_TR = ["birine", "hangi sohbet", "emin değilim", "belki"] as const;
export const AMBIGUOUS_TARGET_RE = rx(AMBIGUOUS_TARGET_TERMS);
const AMBIGUOUS_TR_RE = rxPrefix(AMBIGUOUS_TARGET_TR);
export function hasAmbiguousTarget(text: string): boolean {
  return AMBIGUOUS_TARGET_RE.test(text) || AMBIGUOUS_TR_RE.test(text);
}

export const SEND_VERB_TERMS = [
  "send", "submit", "dispatch", "hit enter", "press enter", "hit return", "press return", "hit/press enter",
  "manda", "mandar", "mandalo", "mandala", "envia", "envía", "enviar", "envialo", "envíalo", "enviala", "envíala",
  "dale", "presiona", "pulsa",
] as const;
export const SEND_VERB_TR = ["gönder", "yolla", "enter'a bas", "enter a bas"] as const;
export const SEND_VERB_RE = rx(SEND_VERB_TERMS);
const SEND_VERB_TR_RE = rxPrefix(SEND_VERB_TR);
export function hasSendVerb(text: string): boolean {
  return SEND_VERB_RE.test(text) || SEND_VERB_TR_RE.test(text);
}

/** Sistem Ayarları / Mail her zaman onay ister (rutin gönderi yetkisi verilmez). */
const ROUTINE_BLOCKED_APP_RE = /(systemsettings|sistem ayarlar[ıi]|system settings|thunderbird|\bmail\b)/i;

/**
 * isExplicitRoutineSendAuthorized — YALNIZCA 7 koşulun HEPSİ sağlanınca true (spec 10.3):
 *  1) kullanıcı talimatı boş değil
 *  2) hedef uygulama Sistem Ayarları / Mail DEĞİL
 *  3) hedef uygulama veya pencere başlığı boş değil
 *  4) taslak / bekletme kalıbı YOK
 *  5) belirsiz hedef YOK
 *  6) yüksek etkili / yayın / finans / kimlik / yıkıcı gönderi YOK
 *  7) talimatta açık gönder / ilet fiili VAR
 */
export function isExplicitRoutineSendAuthorized(input: { instruction?: string | null; targetApp?: string | null; windowTitle?: string | null }): boolean {
  const instruction = String(input.instruction ?? "").trim();
  const app = String(input.targetApp ?? "");
  const title = String(input.windowTitle ?? "");
  if (!instruction) return false; // 1
  if (ROUTINE_BLOCKED_APP_RE.test(app)) return false; // 2
  if (!app.trim() && !title.trim()) return false; // 3
  if (hasDraftTerm(instruction)) return false; // 4
  if (hasAmbiguousTarget(instruction)) return false; // 5
  if (hasHighImpact(instruction)) return false; // 6
  if (!hasSendVerb(instruction)) return false; // 7
  return true;
}

/* ------------------------------ Onay yanıtı sınıflandırıcısı ------------------------------ */

export type ConfirmationReplyIntent = "approve" | "deny" | "ambiguous" | "newInstruction";

export const APPROVE_REPLIES = [
  "yes", "go ahead", "do it", "sounds good", "sure thing", "send it", "ok", "okay",
  "dale", "dale hazlo", "si", "sí", "hagale de una", "envialo", "envíalo",
  "evet", "evet yap", "olur", "gönder", "tamam", "onayla",
] as const;
export const DENY_REPLIES = [
  "no", "cancel", "not yet", "mejor no", "wait a second", "stop", "don't", "dont",
  "hayır", "iptal", "dur", "bekle", "henüz değil",
] as const;

const normReply = (s: string) => s.toLowerCase().replace(/[.,!?;:¡¿"']/g, "").replace(/\s+/g, " ").trim();

/** Sıfır token, iki dilli (EN + ES + TR) onay sınıflandırıcısı. */
export function classifyConfirmationReply(text: string): ConfirmationReplyIntent {
  const t = normReply(String(text ?? ""));
  if (!t) return "ambiguous";
  const deny = rx(DENY_REPLIES);
  const approve = rx(APPROVE_REPLIES);
  if (DENY_REPLIES.includes(t as (typeof DENY_REPLIES)[number]) || deny.test(t)) return "deny";
  if (APPROVE_REPLIES.includes(t as (typeof APPROVE_REPLIES)[number]) || approve.test(t)) return "approve";
  const words = t.split(" ").length;
  if (words >= 3) return "newInstruction";
  return "ambiguous";
}

/* ------------------------------ InputStateLedger ------------------------------ */

export type HeldKind = "key" | "button";

/** Tutulan tuş / değiştirici / fare butonu defteri: kesinti/hata durumunda asla takılı kalmaz. */
export class InputStateLedger {
  private held = new Map<string, HeldKind>();

  pressKey(key: string) {
    this.held.set(`key:${key}`, "key");
  }
  releaseKey(key: string) {
    this.held.delete(`key:${key}`);
  }
  pressButton(button: string) {
    this.held.set(`button:${button}`, "button");
  }
  releaseButton(button: string) {
    this.held.delete(`button:${button}`);
  }
  hasHeldInputs(): boolean {
    return this.held.size > 0;
  }
  /** Tutulan her şeyi tüketir + temizler; bırakılması gereken tuş/değiştirici/buton listesini döner. */
  drainReleasePlan(): { kind: HeldKind; id: string }[] {
    const plan: { kind: HeldKind; id: string }[] = [];
    for (const [k, kind] of this.held) plan.push({ kind, id: k.slice(kind === "key" ? 4 : 7) });
    plan.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "key" ? -1 : 1)); // önce tuşlar, sonra butonlar
    this.held.clear();
    return plan;
  }
  reset() {
    this.held.clear();
  }
  size(): number {
    return this.held.size;
  }
}
