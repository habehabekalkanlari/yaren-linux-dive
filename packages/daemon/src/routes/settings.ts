import type { Db } from "../db";
import { islandSettings, onboardingSettings } from "../settings-store";
import type { createSettings } from "../settings-store";

/**
 * Uygulama ayarları route'ları: GET/POST /settings.
 * Auth, x-request-id ve body/guard kontrolleri server.ts (composition root) tarafındadır.
 */
export type Route = (req: Request, url: URL, params: string[]) => Promise<Response> | Response;
export type OnRoute = (method: string, path: string, h: Route) => unknown;

type Settings = ReturnType<ReturnType<typeof createSettings>>;

export type SettingsRouteDeps = {
  settings: () => Settings;
  db: Db;
  setSetting: (db: Db, key: string, value: unknown) => void;
  snap: { applySetting(enabled: boolean): void };
  broadcast: (ev: string, data: unknown) => void;
  json: (data: unknown, status?: number, extraHeaders?: Record<string, string>) => Response;
  bad: (message: string, status?: number) => Response;
  body: <T = any>(req: Request) => Promise<T>;
};

export function registerSettingsRoutes(on: OnRoute, deps: SettingsRouteDeps) {
  const { settings, db, setSetting, snap, broadcast, json, bad, body } = deps;

  on("GET", "/settings", () => json(settings()));
  on("POST", "/settings", async (req) => {
    const b = await body(req);
    const next = { ...settings() };
    if (typeof b.hotkey === "string" && /^[A-Za-z0-9+ ]{3,40}$/.test(b.hotkey)) next.hotkey = b.hotkey;
    if (typeof b.captureMaxEdge === "number") next.captureMaxEdge = Math.max(640, Math.min(2880, b.captureMaxEdge));
    if (typeof b.snapEnabled === "boolean") next.snapEnabled = b.snapEnabled;
    if (b.island && typeof b.island === "object") {
      next.island = islandSettings({ ...settings().island, ...(b.island as Record<string, unknown>) });
    }
    if (b.agentMode === "fast" || b.agentMode === "plan") next.agentMode = b.agentMode;
    if (b.onboarding && typeof b.onboarding === "object") {
      next.onboarding = onboardingSettings({ ...settings().onboarding, ...(b.onboarding as Record<string, unknown>) });
    }
    setSetting(db, "app", next);
    if (typeof b.snapEnabled === "boolean") snap.applySetting(next.snapEnabled === true);
    broadcast("settings", next);
    return json(next);
  });
}
