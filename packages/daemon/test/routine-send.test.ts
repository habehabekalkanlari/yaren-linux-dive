import { describe, expect, test } from "bun:test";
import { isExplicitRoutineSendAuthorized } from "../src/safety";

describe("Tasarım — Rutin gönderi yetkisi (7 koşulun hepsi)", () => {
  const ok = { instruction: "Bu mesajı gönder", targetApp: "telegram", windowTitle: "Ali — Telegram" };

  test("7 koşulun hepsi sağlanınca true", () => {
    expect(isExplicitRoutineSendAuthorized(ok)).toBe(true);
    expect(isExplicitRoutineSendAuthorized({ instruction: "send it", targetApp: "slack", windowTitle: "#genel" })).toBe(true);
    expect(isExplicitRoutineSendAuthorized({ instruction: "mesajı yolla", targetApp: "discord", windowTitle: "" })).toBe(true);
  });

  test("koşullardan biri bile eksikse false", () => {
    expect(isExplicitRoutineSendAuthorized({ ...ok, instruction: "" })).toBe(false); // 1 boş talimat
    expect(isExplicitRoutineSendAuthorized({ ...ok, targetApp: "Sistem Ayarları" })).toBe(false); // 2
    expect(isExplicitRoutineSendAuthorized({ ...ok, targetApp: "thunderbird" })).toBe(false); // 2 (Mail)
    expect(isExplicitRoutineSendAuthorized({ ...ok, targetApp: "", windowTitle: "" })).toBe(false); // 3
    expect(isExplicitRoutineSendAuthorized({ ...ok, instruction: "taslak olarak yaz ve gönder" })).toBe(false); // 4
    expect(isExplicitRoutineSendAuthorized({ ...ok, instruction: "sadece yaz gönderme" })).toBe(false); // 4
    expect(isExplicitRoutineSendAuthorized({ ...ok, instruction: "for review sonra send" })).toBe(false); // 4
    expect(isExplicitRoutineSendAuthorized({ ...ok, instruction: "birine gönder" })).toBe(false); // 5
    expect(isExplicitRoutineSendAuthorized({ ...ok, instruction: "maybe send it" })).toBe(false); // 5
    expect(isExplicitRoutineSendAuthorized({ ...ok, instruction: "herkese gönder" })).toBe(false); // 6
    expect(isExplicitRoutineSendAuthorized({ ...ok, instruction: "şifreyi gönder" })).toBe(false); // 6
    expect(isExplicitRoutineSendAuthorized({ ...ok, instruction: "bu mesajı hazırla" })).toBe(false); // 7 gönder fiili yok
    // İspanyolca taslak kalıbı da engeller
    expect(isExplicitRoutineSendAuthorized({ ...ok, instruction: "solo escribe sin enviar" })).toBe(false);
  });
});
