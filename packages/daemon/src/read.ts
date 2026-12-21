/**
 * read_element / read_window — ekrandan AT-SPI Text ile okuma (onay gerekmez).
 *
 * - read_element(query): Guide ile bul + işaretle → org.a11y.atspi.Text.GetText.
 *   Şifre alanı ASLA okunmaz, işaretlenmez, metni söylenmez. Text yoksa
 *   "Bunu okuyamıyorum abi". Bulunamazsa "Bulamadım abi".
 * - read_window(title?): başlık yoksa aktif/öndeki pencere. Görünür metinler
 *   sırayla toplanır; en fazla 4000 karakter, fazlası kesilir + "devamı var abi".
 * - Araç ham metni döndürür (output JSON); özet modelin işidir, uydurma yok.
 */
import { isPasswordRole, MAX_READ_CHARS, type GuideResult, type GuideTarget, type ReadAtspiResult, type ReadWindowAtspiResult, type ReadWindowItem } from "./guide";

export type ReadStatus = "ok" | "not_found" | "unreadable";

export type ReadOutcome = {
  status: ReadStatus;
  message: string;
  output: string;
  read?: ReadAtspiResult;
};

export type ReadWindowOutcome = {
  status: ReadStatus;
  message: string;
  output: string;
  read?: ReadWindowAtspiResult;
};

export type ReadServiceLike = {
  element(query: string): Promise<ReadOutcome>;
  window(title?: string | null): Promise<ReadWindowOutcome>;
};

export type ReadServiceDeps = {
  lookup: (query: string) => Promise<GuideResult>;
  /** Guide overlay olayını yayınlar (SSE "guide"). Şifre alanında çağrılmaz. */
  mark: (query: string, result: GuideTarget) => void;
  read: (query: string, target: { name: string; role: string }) => Promise<ReadAtspiResult>;
  readWindow: (title?: string) => Promise<ReadWindowAtspiResult>;
};

export const READ_NOT_FOUND = "Bulamadım abi";
export const READ_UNREADABLE = "Bunu okuyamıyorum abi";
export const READ_CONTINUES = "devamı var abi";

function clampText(raw: unknown): { text: string; truncated: boolean } {
  const text = typeof raw === "string" ? raw : "";
  if (text.length <= MAX_READ_CHARS) return { text, truncated: false };
  return { text: text.slice(0, MAX_READ_CHARS), truncated: true };
}

export class ReadService implements ReadServiceLike {
  constructor(private deps: ReadServiceDeps) {}

  async element(query: string): Promise<ReadOutcome> {
    const q = String(query ?? "").trim();
    if (!q) return { status: "not_found", message: READ_NOT_FOUND, output: JSON.stringify({ found: false }) };
    let result: GuideResult;
    try {
      result = await this.deps.lookup(q);
    } catch {
      result = { found: false };
    }
    if (!result.found || result.tooBroad || result.noCoords) {
      return { status: "not_found", message: READ_NOT_FOUND, output: JSON.stringify({ found: false }) };
    }
    const target = result as GuideTarget;
    // Şifre alanı ASLA işaretlenmez/okunmaz.
    if (isPasswordRole(target.role)) {
      return { status: "not_found", message: READ_NOT_FOUND, output: JSON.stringify({ found: false }) };
    }

    this.deps.mark(q, target);
    let r: ReadAtspiResult;
    try {
      r = await this.deps.read(q, { name: target.name, role: target.role });
    } catch (e) {
      r = { ok: false, found: false, reason: "helper_error", detail: String((e as Error)?.message ?? e) };
    }
    if (!r.ok || !r.found || r.reason === "not_found") {
      const notFound = r.reason === "not_found" || !r.found;
      return {
        status: notFound ? "not_found" : "unreadable",
        message: notFound ? READ_NOT_FOUND : READ_UNREADABLE,
        output: JSON.stringify({ found: false, reason: r.reason ?? "not_found" }),
        read: r,
      };
    }
    if (r.reason === "no_text" || typeof r.text !== "string") {
      return {
        status: "unreadable",
        message: READ_UNREADABLE,
        output: JSON.stringify({ found: true, name: r.name ?? target.name, role: r.role ?? target.role, reason: "no_text" }),
        read: r,
      };
    }

    const clamped = clampText(r.text);
    const truncated = r.truncated === true || clamped.truncated;
    const name = (r.name || target.name || q).trim();
    const shown = clamped.text;
    const base = `'${name}' alanını okudum abi: ${shown || "boş"}`;
    const message = truncated ? `${base} ${READ_CONTINUES}` : base;
    const output = JSON.stringify({
      found: true,
      name,
      role: r.role ?? target.role,
      text: shown,
      truncated,
    });
    return {
      status: "ok",
      message,
      output,
      read: { ...r, text: shown, truncated },
    };
  }

  async window(title?: string | null): Promise<ReadWindowOutcome> {
    const t = String(title ?? "").trim();
    let r: ReadWindowAtspiResult;
    try {
      r = await this.deps.readWindow(t || undefined);
    } catch (e) {
      r = { ok: false, found: false, reason: "helper_error", detail: String((e as Error)?.message ?? e) };
    }
    if (!r.ok || !r.found) {
      return {
        status: !r.ok ? "unreadable" : "not_found",
        message: !r.ok ? READ_UNREADABLE : READ_NOT_FOUND,
        output: JSON.stringify({ found: false, reason: r.reason ?? "not_found" }),
        read: r,
      };
    }
    const clamped = clampText(r.text ?? "");
    const truncated = r.truncated === true || clamped.truncated;
    const name = (r.name || t || "Pencere").trim();
    const items: ReadWindowItem[] = Array.isArray(r.items) ? r.items : [];
    const text = clamped.text;
    const message = !text
      ? `'${name}' penceresinde okunacak metin yok abi.`
      : `'${name}' penceresini okudum abi:\n${text}${truncated ? `\n${READ_CONTINUES}` : ""}`;
    const output = JSON.stringify({
      found: true,
      name,
      role: r.role ?? "window",
      text,
      truncated,
      items,
    });
    return {
      status: "ok",
      message,
      output,
      read: { ...r, text, truncated, items },
    };
  }
}
