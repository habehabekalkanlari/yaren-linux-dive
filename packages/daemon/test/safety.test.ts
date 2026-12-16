import { describe, expect, test } from "bun:test";
import {
  ACTION_RISK_TIERS,
  InputStateLedger,
  classifyActionRisk,
  classifyConfirmationReply,
  isConsequentialApp,
  isForbiddenApp,
} from "../src/safety";

describe("Tasarım — Güvenlik (SafetyPolicy birebir)", () => {
  test("risk kademeleri: safe / reversible / consequential / forbidden", () => {
    expect(ACTION_RISK_TIERS).toEqual(["safe", "reversible", "consequential", "forbidden"]);
    expect(classifyActionRisk({ action: "mouse_move" })).toBe("safe");
    expect(classifyActionRisk({ action: "scroll" })).toBe("safe");
    expect(classifyActionRisk({ action: "wait" })).toBe("safe");
    expect(classifyActionRisk({ action: "note", text: "not" })).toBe("safe");
    expect(classifyActionRisk({ action: "clear_notes" })).toBe("safe");
    expect(classifyActionRisk({ action: "notify" })).toBe("safe");
    expect(classifyActionRisk({ action: "finish" })).toBe("safe");
    expect(classifyActionRisk({ action: "open_app", app: "kate" })).toBe("reversible");
    expect(classifyActionRisk({ action: "key", key: "a" })).toBe("reversible");
    expect(classifyActionRisk({ action: "type", text: "merhaba", app: "kate" })).toBe("reversible");
    expect(classifyActionRisk({ action: "click", app: "kate", target: "Kaydet" })).toBe("reversible");
  });

  test("forbidden: kimlik / güvenlik uygulamaları (Linux adları) — yeni yasak yok", () => {
    for (const app of ["keepassxc", "KeePassXC", "1password", "gnome-keyring", "seahorse", "kwallet"]) {
      expect(isForbiddenApp(app)).toBe(true);
      expect(classifyActionRisk({ action: "open_app", app })).toBe("forbidden");
    }
    expect(isForbiddenApp("kate")).toBe(false);
    expect(isForbiddenApp("yaren", "Password Manager notları")).toBe(false);
    expect(classifyActionRisk({ action: "open_app", app: "kate", windowTitle: "kwallet notları" })).toBe("forbidden");
  });

  test("consequential: Ctrl+Delete / Ctrl+Q, iletişim uygulamasında Return, yıkıcı komut/sözcükler", () => {
    expect(classifyActionRisk({ action: "shortcut", key: "Ctrl+Delete" })).toBe("consequential");
    expect(classifyActionRisk({ action: "shortcut", key: "Ctrl+Q" })).toBe("consequential");
    for (const app of ["discord", "slack", "thunderbird", "mail", "mesajlar", "systemsettings"]) {
      expect(isConsequentialApp(app)).toBe(true);
      expect(classifyActionRisk({ action: "key", key: "Return", app })).toBe("consequential");
    }
    expect(classifyActionRisk({ action: "key", key: "Return", app: "kate" })).toBe("reversible");
    expect(classifyActionRisk({ action: "exec", command: "rm -rf /tmp/x" })).toBe("consequential");
    expect(classifyActionRisk({ action: "exec", command: "sudo ls" })).toBe("consequential");
    expect(classifyActionRisk({ action: "exec", command: "mkfs.ext4 /dev/sda1" })).toBe("consequential");
    expect(classifyActionRisk({ action: "exec", command: "dd if=/dev/zero of=/dev/sda" })).toBe("consequential");
    expect(classifyActionRisk({ action: "exec", command: "shutdown -h now" })).toBe("consequential");
    expect(classifyActionRisk({ action: "exec", command: "reboot" })).toBe("consequential");
    expect(classifyActionRisk({ action: "exec", command: "git status" })).toBe("reversible");
    expect(classifyActionRisk({ action: "type", text: "bu dosyayı sil" })).toBe("consequential");
    expect(classifyActionRisk({ action: "type", text: "ödeme bilgisi" })).toBe("consequential");
    expect(classifyActionRisk({ action: "click", target: "Gönder" })).toBe("consequential");
    expect(classifyActionRisk({ action: "click", target: "Gönder", routineSendAuthorized: true })).toBe("reversible");
  });
});

describe("Tasarım — Onay yanıtı sınıflandırıcısı + InputStateLedger", () => {
  test("approve / deny / ambiguous / newInstruction (EN + ES + TR)", () => {
    for (const t of ["evet", "evet yap", "olur", "gönder", "yes", "go ahead", "send it", "dale hazlo", "sí", "si"]) {
      expect(classifyConfirmationReply(t)).toBe("approve");
    }
    for (const t of ["hayır", "iptal", "dur", "bekle", "henüz değil", "no", "not yet", "mejor no", "wait a second"]) {
      expect(classifyConfirmationReply(t)).toBe("deny");
    }
    expect(classifyConfirmationReply("")).toBe("ambiguous");
    expect(classifyConfirmationReply("hmm olabilir")).toBe("ambiguous");
    expect(classifyConfirmationReply("ekranı temizle ve yeniden başlat")).toBe("newInstruction");
  });

  test("InputStateLedger: tutulanlar kesintide takılı kalmaz, drain tüketir + temizler", () => {
    const l = new InputStateLedger();
    expect(l.hasHeldInputs()).toBe(false);
    l.pressKey("Shift");
    l.pressKey("a");
    l.pressButton("left");
    expect(l.hasHeldInputs()).toBe(true);
    expect(l.size()).toBe(3);
    l.releaseKey("a");
    expect(l.size()).toBe(2);
    expect(l.drainReleasePlan()).toEqual([
      { kind: "key", id: "Shift" },
      { kind: "button", id: "left" },
    ]);
    expect(l.hasHeldInputs()).toBe(false);
    expect(l.drainReleasePlan()).toEqual([]);
    l.pressKey("Control");
    l.reset();
    expect(l.hasHeldInputs()).toBe(false);
  });
});
