import { describe, expect, test } from "bun:test";
import {
  COMPOSER_WIDTH,
  COMPOSER_MIN_HEIGHT,
  COMPOSER_MAX_HEIGHT,
  COMPOSER_FONT_PT,
  COMPOSER_LABEL,
  COMPOSER_HELP,
  COMPOSER_AUTOMATIC,
  composerHeight,
  composerHeightForText,
  composerKeyAction,
} from "../../ui/src/composerLogic";

describe("Tasarım — Composer (ComposerField birebir)", () => {
  test("ölçüler: genişlik 504, font 17, yükseklik min 126 / max 30 / ceil+8", () => {
    expect(COMPOSER_WIDTH).toBe(504);
    expect(COMPOSER_FONT_PT).toBe(17);
    expect(COMPOSER_MIN_HEIGHT).toBe(30);
    expect(COMPOSER_MAX_HEIGHT).toBe(126);
    expect(composerHeight(0)).toBe(30);
    expect(composerHeight(17)).toBe(30);
    expect(composerHeight(34)).toBe(42); // ceil(34)+8
    expect(composerHeight(500)).toBe(126);
    expect(composerHeightForText("")).toBe(30);
    expect(composerHeightForText("merhaba")).toBe(30);
    const many = composerHeightForText("a\nb\nc\nd\ne\nf\ng\nh");
    expect(many).toBeGreaterThan(30);
    expect(many).toBeLessThanOrEqual(COMPOSER_MAX_HEIGHT);
  });

  test("tuş davranışı: Return gönder, Shift+Return yeni satır, Esc kapat, IME composing → komut yok", () => {
    expect(composerKeyAction({ key: "Enter" })).toBe("submit");
    expect(composerKeyAction({ key: "Enter", shiftKey: true })).toBe("newline");
    expect(composerKeyAction({ key: "Escape" })).toBe("dismiss");
    expect(composerKeyAction({ key: "Enter", composing: true })).toBe("none");
    expect(composerKeyAction({ key: "Escape", composing: true })).toBe("none");
    expect(composerKeyAction({ key: "a" })).toBe("none");
  });

  test("etiket/yardım ve otomatik değiştirmeler KAPALI", () => {
    expect(COMPOSER_LABEL).toBe("Message Yaren");
    expect(COMPOSER_HELP).toBe("Return sends. Shift Return inserts a new line. Escape closes the editor.");
    expect(COMPOSER_AUTOMATIC).toEqual({ quote: false, dash: false, textReplacement: false });
  });
});
