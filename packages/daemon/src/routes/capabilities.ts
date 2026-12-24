import type { Db } from "../db";
import {
  ONBOARDING_STEPS,
  PERMISSION_DECISIONS,
  PERMISSION_ITEMS,
  canCompleteOnboarding,
  detectOnboardingFlow,
  onboardingStepOnSettingsOpen,
  sanitizeCredentialFreeStatus,
} from "../onboarding";
import { onboardingSettings } from "../settings-store";
import type { createSettings } from "../settings-store";

/**
 * Yetenekler ve onboarding route'ları: GET /capabilities, GET/POST /onboarding.
 * Auth, x-request-id ve body/guard kontrolleri server.ts (composition root) tarafındadır.
 */
export type Route = (req: Request, url: URL, params: string[]) => Promise<Response> | Response;
export type OnRoute = (method: string, path: string, h: Route) => unknown;

type Settings = ReturnType<ReturnType<typeof createSettings>>;

export type CapabilitySummary = {
  brain: { ok: boolean; label: string; address: string; provider: string; error?: string };
  ear: { ok: boolean; model: string | null; reason?: string };
  screen: { ok: boolean; source: string };
  microphone: { ok: boolean; reason?: string };
  accessibility: { ok: boolean; reason?: string };
  sttAvailable: boolean;
};

export type CapabilityRouteDeps = {
  capabilities: () => Promise<CapabilitySummary>;
  settings: () => Settings;
  db: Db;
  setSetting: (db: Db, key: string, value: unknown) => void;
  broadcast: (ev: string, data: unknown) => void;
  json: (data: unknown, status?: number, extraHeaders?: Record<string, string>) => Response;
  bad: (message: string, status?: number) => Response;
  body: <T = any>(req: Request) => Promise<T>;
};

export function registerCapabilityRoutes(on: OnRoute, deps: CapabilityRouteDeps) {
  const { capabilities, settings, db, setSetting, broadcast, json, bad, body } = deps;

  on("GET", "/capabilities", async () => json(await capabilities()));
  on("GET", "/onboarding", async () => {
    const cap = await capabilities();
    const saved = settings().onboarding;
    const flow = detectOnboardingFlow({ brainOk: cap.brain.ok, earReady: cap.ear.ok });
    const status = sanitizeCredentialFreeStatus(cap.brain.ok ? "Yerel Brain — 127.0.0.1:8080 bağlı" : `Yerel Brain: ${cap.brain.error ?? "bağlantı yok"}`);
    return json({
      flow,
      oneClickApprove: flow === "A",
      steps: ONBOARDING_STEPS,
      step: saved.step,
      stepOnOpen: onboardingStepOnSettingsOpen(),
      permissions: PERMISSION_ITEMS,
      decisions: PERMISSION_DECISIONS,
      status,
      completed: saved.completed && canCompleteOnboarding(cap.sttAvailable),
      canComplete: canCompleteOnboarding(cap.sttAvailable),
      capabilities: cap,
    });
  });
  on("POST", "/onboarding", async (req) => {
    const b = await body(req);
    const nextOnb = onboardingSettings({
      ...settings().onboarding,
      ...(typeof b.step === "string" ? { step: b.step } : {}),
      ...(b.completed !== undefined ? { completed: b.completed === true } : {}),
    });
    if (nextOnb.completed) {
      const cap = await capabilities();
      if (!canCompleteOnboarding(cap.sttAvailable)) return bad("Kurulum tamamlanamaz: STT hazır değil (Earlybird kulak / whisper.cpp)", 409);
    }
    const next = { ...settings(), onboarding: nextOnb };
    setSetting(db, "app", next);
    broadcast("settings", next);
    return json(next.onboarding);
  });
}
