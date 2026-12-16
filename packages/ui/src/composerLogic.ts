/**
 * Composer — Cloudglide ComposerField.swift'ün birebir saf mantığı.
 * Genişlik 504, yükseklik min 126 / max 30 mantığı `min(126, max(30, ceil(lines.height)+8))`,
 * font 17, Return gönder / Shift+Return satır / Esc kapat, otomatik değiştirmeler KAPALI.
 */

export const COMPOSER_WIDTH = 504;
export const COMPOSER_MIN_HEIGHT = 30;
export const COMPOSER_MAX_HEIGHT = 126;
export const COMPOSER_FONT_PT = 17;
export const COMPOSER_LINE_HEIGHT_PT = 17;
export const COMPOSER_INSET = { top: 0, left: 4 } as const;
export const COMPOSER_LINE_FRAGMENT_PADDING = 0;
export const COMPOSER_TEXT_COLOR = "white";
export const COMPOSER_CARET_COLOR = "white";

/** Erişilebilirlik: "Message Cloudglide" → Yaren karşılığı (sadece isim). */
export const COMPOSER_LABEL = "Message Yaren";
export const COMPOSER_HELP = "Return sends. Shift Return inserts a new line. Escape closes the editor.";

/** Otomatik tırnak / tire / metin değiştirme KAPALI (birebir). */
export const COMPOSER_AUTOMATIC = { quote: false, dash: false, textReplacement: false } as const;

/** height(text) — dosyadaki formül: min(126, max(30, ceil(lines.height) + 8)). */
export function composerHeight(linesHeight: number): number {
  const h = Number.isFinite(linesHeight) ? linesHeight : 0;
  return Math.min(COMPOSER_MAX_HEIGHT, Math.max(COMPOSER_MIN_HEIGHT, Math.ceil(h) + 8));
}

/** Metnin satır yüksekliği: satır kırılmaları (17pt font) + satır sonları. */
export function composerLinesHeight(text: string, width = COMPOSER_WIDTH): number {
  const usable = Math.max(1, width - 8); // containerSize width 504 + inset (0,4)
  const approxCharPx = 8.6; // 17pt sistem fontu için kaba ölçü (test/otomatik yükseklik)
  const perLine = Math.max(1, Math.floor(usable / approxCharPx));
  const lines = String(text ?? "")
    .split("\n")
    .reduce((n, line) => n + Math.max(1, Math.ceil((line.length || 1) / perLine)), 0);
  return Math.max(1, lines) * COMPOSER_LINE_HEIGHT_PT;
}

/** Metne göre composer yüksekliği (30..126). */
export function composerHeightForText(text: string, width = COMPOSER_WIDTH): number {
  return composerHeight(composerLinesHeight(text, width));
}

export type ComposerKeyAction = "submit" | "newline" | "dismiss" | "none";

/**
 * Klavye davranışı (birebir):
 *  - Return (Shift yok) = gönder
 *  - Shift+Return = yeni satır
 *  - Escape = kapat
 *  - İşaretli metin (IME marked text) varken komut çalışmaz (`composing: true` → "none")
 */
export function composerKeyAction(e: { key: string; shiftKey?: boolean; composing?: boolean }): ComposerKeyAction {
  if (e.composing) return "none";
  if (e.key === "Escape") return "dismiss";
  if (e.key === "Enter") return e.shiftKey ? "newline" : "submit";
  return "none";
}
