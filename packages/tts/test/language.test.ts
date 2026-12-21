import { describe, expect, test } from "bun:test";
import { detectLanguage } from "../language.ts";

describe("detectLanguage", () => {
  test("empty text is Turkish (offline Piper default)", () => {
    expect(detectLanguage("")).toBe("tr");
    expect(detectLanguage("   ")).toBe("tr");
  });

  test("Turkish characters decide Turkish", () => {
    for (const t of ["çok güzel", "İstanbul", "değil", "teşekkürler", "ılık", "öpücük", "şimdi"]) {
      expect(detectLanguage(t)).toBe("tr");
    }
  });

  test("Turkish words decide Turkish even without Turkish characters", () => {
    for (const t of ["merhaba", "Merhaba abi", "nasıl", "evet", "hayır", "tamam", "neden", "için", "değil", "TAMAM"]) {
      expect(detectLanguage(t)).toBe("tr");
    }
  });

  test("very short text and a bare 'abi' fall back to Turkish", () => {
    expect(detectLanguage("abi")).toBe("tr");
    expect(detectLanguage("ab")).toBe("tr");
    expect(detectLanguage("ABI")).toBe("tr");
    expect(detectLanguage("  abi ")).toBe("tr");
    expect(detectLanguage("ok")).toBe("tr");
  });

  test("uyandırma cevapları Türkçe kalır: 'efendim' ve 'dinliyorum' (Türkçe karakter yok)", () => {
    // server.ts uyandırmada "efendim abi" der; /voice/ear/stream çift başlatmada "Zaten dinliyorum" der.
    // İkisi de Türkçe karakter içermez → sözlük olmadan 'en' sanılıp Chotu ile okunurdu.
    for (const t of ["efendim", "Efendim abi", "EFENDİM", "dinliyorum", "Dinliyorum, buyrun"]) {
      expect(detectLanguage(t)).toBe("tr");
    }
  });

  test("'abi' inside a longer English sentence does not decide Turkish", () => {
    expect(detectLanguage("Hello abi")).toBe("en");
    expect(detectLanguage("thanks abi")).toBe("en");
  });

  test("Turkish greeting still wins with 'abi'", () => {
    expect(detectLanguage("Merhaba abi")).toBe("tr");
  });

  test("plain English is English", () => {
    for (const t of ["Hello world", "what is the weather like?", "open the terminal", "for you"]) {
      expect(detectLanguage(t)).toBe("en");
    }
  });
});
