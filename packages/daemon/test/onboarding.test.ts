import { describe, expect, test } from "bun:test";
import {
  ONBOARDING_STEPS,
  ONBOARDING_STEP_INDEX,
  PERMISSION_DECISIONS,
  PERMISSION_ITEMS,
  canCompleteOnboarding,
  detectOnboardingFlow,
  evaluateOnboarding,
  onboardingStepOnSettingsOpen,
  sanitizeCredentialFreeStatus,
} from "../src/onboarding";

describe("Tasarım — Onboarding + izinler (OnboardingState birebir)", () => {
  test("adımlar: Agent (0), Permissions (1), Voice (2); 3 izin: Ekran Kaydı, Erişilebilirlik (AT-SPI), Mikrofon", () => {
    expect(ONBOARDING_STEPS).toEqual(["Agent", "Permissions", "Voice"]);
    expect(ONBOARDING_STEP_INDEX).toEqual({ agent: 0, permissions: 1, voice: 2 });
    expect(PERMISSION_ITEMS.map((p) => p.label)).toEqual(["Ekran Kaydı", "Erişilebilirlik (AT-SPI)", "Mikrofon"]);
    expect(PERMISSION_DECISIONS).toHaveLength(3);
    expect(PERMISSION_DECISIONS[0]).toContain("İşletim sistemi izni");
    expect(PERMISSION_DECISIONS[1]).toContain("görüntü + bağlam");
    expect(PERMISSION_DECISIONS[2]).toContain("Sonucu olan eylemler");
  });

  test("akış A (brain + kulak hazır) 1 tık onay; yoksa akış B manuel", () => {
    expect(detectOnboardingFlow({ brainOk: true, earReady: true })).toBe("A");
    expect(detectOnboardingFlow({ brainOk: true, earReady: false })).toBe("B");
    expect(detectOnboardingFlow({})).toBe("B");
    const a = evaluateOnboarding({ brainOk: true, earReady: true, sttAvailable: true });
    expect(a).toMatchObject({ flow: "A", oneClickApprove: true, steps: ["Agent", "Permissions", "Voice"] });
    const b = evaluateOnboarding({ brainOk: false, earReady: false });
    expect(b).toMatchObject({ flow: "B", oneClickApprove: false, completed: false });
  });

  test("STT hazır olmadan kurulum tamamlanamaz; ayarlar Permissions adımında kalır", () => {
    expect(canCompleteOnboarding(false)).toBe(false);
    expect(canCompleteOnboarding(true)).toBe(true);
    expect(evaluateOnboarding({ sttAvailable: false, completed: true }).completed).toBe(false);
    expect(evaluateOnboarding({ sttAvailable: true, completed: true }).completed).toBe(true);
    expect(onboardingStepOnSettingsOpen()).toBe("permissions");
    expect(evaluateOnboarding({}).stepOnOpen).toBe("permissions");
  });

  test("durum yazısında sır/token/JWT/e-posta gösterilmez → 'Bu makinede bağlı'", () => {
    expect(sanitizeCredentialFreeStatus("Signed in on this Mac")).toBe("Signed in on this Mac");
    expect(sanitizeCredentialFreeStatus("Bağlı: sk-abc123456789")).toBe("Bu makinede bağlı");
    expect(sanitizeCredentialFreeStatus("token=abc123")).toBe("Bu makinede bağlı");
    expect(sanitizeCredentialFreeStatus("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefgh")).toBe("Bu makinede bağlı");
    expect(sanitizeCredentialFreeStatus("kullanici@example.com bağlı")).toBe("Bu makinede bağlı");
    expect(sanitizeCredentialFreeStatus("Yerel Brain hazır")).toBe("Yerel Brain hazır");
  });
});
