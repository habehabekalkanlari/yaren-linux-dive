import type { Db } from "./db";
import { getSetting } from "./db";

/**
 * Uygulama ayarları (settings tablosunda "app" anahtarı).
 * Her okuma DB'den tazedir (cache yok); yazma çağıranlar tarafından setSetting(db, "app", ...) ile yapılır.
 */
export const DEFAULT_SETTINGS = {
  hotkey: "Super+Space",
  captureMaxEdge: 1280,
  snapEnabled: false,
  /** Ada (Floating Island): konum presetleri bottomCenter/topCenter, palet Dusk/Mist/Graphite. */
  island: { preset: "bottomCenter", palette: "Graphite", reduceMotion: false, reduceTransparency: false, launchAtStartup: false, trayVisible: true },
  /** Agent: Hızlı / Planlama model seçimi (Cloudglide'daki model satırı karşılığı). */
  agentMode: "fast",
  onboarding: { completed: false, step: "permissions" },
};

export function islandSettings(raw: unknown) {
  const i = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_SETTINGS.island;
  return {
    preset: i.preset === "topCenter" ? "topCenter" : "bottomCenter",
    palette: i.palette === "Dusk" || i.palette === "Mist" || i.palette === "Graphite" ? i.palette : d.palette,
    reduceMotion: i.reduceMotion === true,
    reduceTransparency: i.reduceTransparency === true,
    launchAtStartup: i.launchAtStartup === true,
    trayVisible: i.trayVisible !== false,
  };
}

export function onboardingSettings(raw: unknown) {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    completed: o.completed === true,
    step: o.step === "agent" || o.step === "voice" ? o.step : "permissions",
  };
}

/** Ayarları okuyan closure: her çağrıda DB'den okur, eksik/bozuk alanları varsayılanla doldurur. */
export function createSettings(db: Db) {
  return () => {
    const saved = getSetting<Record<string, unknown>>(db, "app", {});
    return {
      ...DEFAULT_SETTINGS,
      ...saved,
      island: islandSettings(saved.island),
      onboarding: onboardingSettings(saved.onboarding),
      agentMode: saved.agentMode === "plan" ? "plan" : "fast",
    };
  };
}
