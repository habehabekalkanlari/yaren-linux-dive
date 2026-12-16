/**
 * Onboarding — Cloudglide OnboardingState.swift + README/PERMISSIONS_REA.md birebir (Yaren karşılığı).
 * Adımlar: Agent (0), Permissions (1), Voice (2).
 * Akış A: yerel brain + Earlybird kulak tespit edilirse 1 tık onay; Akış B: manuel kurulum.
 * canCompleteOnboarding(sttAvailable): STT hazır olmadan kurulum tamamlanamaz.
 * sanitizeCredentialFreeStatus: API anahtarı / token / JWT / e-posta içeren durum yazısı gösterilmez.
 * "Keep setup on the Permissions step when opening settings" kuralı aynen.
 */

export const ONBOARDING_STEPS = ["Agent", "Permissions", "Voice"] as const;
export type OnboardingStepName = "agent" | "permissions" | "voice";
export const ONBOARDING_STEP_NAMES: OnboardingStepName[] = ["agent", "permissions", "voice"];
export const ONBOARDING_STEP_INDEX: Record<OnboardingStepName, number> = { agent: 0, permissions: 1, voice: 2 };

export type OnboardingFlow = "A" | "B";
export type OnboardingSnapshot = {
  flow: OnboardingFlow;
  oneClickApprove: boolean;
  stepOnOpen: OnboardingStepName;
  steps: string[];
  completed: boolean;
};

/** Akış A (yerel brain + kulak hazır) → 1 tık onay; yoksa Akış B manuel kurulum. */
export function detectOnboardingFlow(cap: { brainOk?: boolean; earReady?: boolean }): OnboardingFlow {
  return cap.brainOk === true && cap.earReady === true ? "A" : "B";
}

/** canCompleteOnboarding(sttAvailable): STT hazır olmadan tamamlanamaz. */
export function canCompleteOnboarding(sttAvailable: boolean): boolean {
  return sttAvailable === true;
}

/** Ayarlar açılırken kurulum Permissions adımında kalır (adım atlanmaz). */
export function onboardingStepOnSettingsOpen(): OnboardingStepName {
  return "permissions";
}

const SECRET_IN_STATUS = [
  /\bsk-[A-Za-z0-9_-]{4,}/,
  /\bghp_[A-Za-z0-9]{4,}/,
  /\bAIza[0-9A-Za-z_-]{6,}/,
  /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{4,}/, // JWT
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(token|api[_-]?key|password)\s*[:=]\s*\S+/i,
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, // e-posta
];

/** API anahtarı / token / JWT / e-posta içeren durum yazısı gösterilmez → "Bu makinede bağlı". */
export function sanitizeCredentialFreeStatus(status: string): string {
  const s = String(status ?? "");
  if (SECRET_IN_STATUS.some((re) => re.test(s))) return "Bu makinede bağlı";
  return s;
}

/** Üç ayrı izin kararı (PERMISSIONS_REA.md birebir, Yaren karşılığı). */
export const PERMISSION_DECISIONS = [
  "1) İşletim sistemi izni (mikrofon / ekran / erişilebilirlik) — imza değişirse izin geçersiz olabilir.",
  "2) Kişinin, seçili sağlayıcının görüntü + bağlam almasına izin vermesi — uygulama açmak / kontrol etmek görüntü göndermeyi gerektirmez.",
  "3) Sonucu olan eylemler için inceleme — mesaj gönderme / veri silme gibi.",
] as const;

export const PERMISSION_ITEMS = [
  { id: "screen", label: "Ekran Kaydı" },
  { id: "accessibility", label: "Erişilebilirlik (AT-SPI)" },
  { id: "microphone", label: "Mikrofon" },
] as const;

export function evaluateOnboarding(cap: { brainOk?: boolean; earReady?: boolean; sttAvailable?: boolean; completed?: boolean }): OnboardingSnapshot {
  const flow = detectOnboardingFlow(cap);
  return {
    flow,
    oneClickApprove: flow === "A",
    stepOnOpen: onboardingStepOnSettingsOpen(),
    steps: [...ONBOARDING_STEPS],
    completed: cap.completed === true && canCompleteOnboarding(cap.sttAvailable === true),
  };
}
