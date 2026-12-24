import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, setSetting } from "../src/db";
import { createSettings, DEFAULT_SETTINGS, islandSettings, onboardingSettings } from "../src/settings-store";

const freshDb = () => openDb(join(mkdtempSync(join(tmpdir(), "yaren-settings-")), "t.db"));

describe("settings-store — varsayılanlar, okuma ve yazma regresyonu", () => {
  test("kayıt yoksa varsayılan değerler döner", () => {
    const db = freshDb();
    const settings = createSettings(db);
    expect(settings()).toEqual(DEFAULT_SETTINGS);
    expect(settings()).toMatchObject({
      hotkey: "Super+Space",
      captureMaxEdge: 1280,
      snapEnabled: false,
      agentMode: "fast",
      island: { preset: "bottomCenter", palette: "Graphite", reduceMotion: false, reduceTransparency: false, launchAtStartup: false, trayVisible: true },
      onboarding: { completed: false, step: "permissions" },
    });
  });

  test("kısmi kayıt varsayılanlarla birleşir; yazma sonrası okuma tazedir (cache yok)", () => {
    const db = freshDb();
    const settings = createSettings(db);

    setSetting(db, "app", { hotkey: "Ctrl+Alt+K" });
    expect(settings()).toMatchObject({ hotkey: "Ctrl+Alt+K", captureMaxEdge: 1280, snapEnabled: false });

    setSetting(db, "app", {
      hotkey: "Ctrl+Alt+K",
      captureMaxEdge: 2000,
      snapEnabled: true,
      agentMode: "plan",
      island: { preset: "topCenter", palette: "Dusk", reduceMotion: true, reduceTransparency: true, launchAtStartup: true, trayVisible: false },
      onboarding: { completed: true, step: "voice" },
    });
    expect(settings()).toMatchObject({
      hotkey: "Ctrl+Alt+K",
      captureMaxEdge: 2000,
      snapEnabled: true,
      agentMode: "plan",
      island: { preset: "topCenter", palette: "Dusk", reduceMotion: true, reduceTransparency: true, launchAtStartup: true, trayVisible: false },
      onboarding: { completed: true, step: "voice" },
    });

    // ikinci yazma hemen görünür (okuma her çağrıda DB'den)
    setSetting(db, "app", { hotkey: "Super+X" });
    expect(settings().hotkey).toBe("Super+X");
  });

  test("geçersiz/eksik alanlar güvenli varsayılana düşer", () => {
    const db = freshDb();
    const settings = createSettings(db);
    setSetting(db, "app", {
      hotkey: "X",
      agentMode: "geçersiz",
      island: { preset: "left", palette: "Neon", reduceMotion: "evet", trayVisible: "hayır" },
      onboarding: { completed: "true", step: "bilinmeyen" },
    });
    const s = settings();
    expect(s.agentMode).toBe("fast");
    expect(s.island).toEqual({
      preset: "bottomCenter",
      palette: "Graphite",
      reduceMotion: false,
      reduceTransparency: false,
      launchAtStartup: false,
      trayVisible: true, // trayVisible: sadece false ise kapanır
    });
    expect(s.onboarding).toEqual({ completed: false, step: "permissions" });
  });

  test("bozuk JSON kaydı varsayılanlara düşer (çökmez)", () => {
    const db = freshDb();
    db.run("INSERT INTO settings(key, value) VALUES(?, ?)", ["app", "{bozuk-json"]);
    const settings = createSettings(db);
    expect(settings()).toEqual(DEFAULT_SETTINGS);
  });

  test("islandSettings / onboardingSettings null ve ilkel değerlerde güvenli", () => {
    expect(islandSettings(null)).toEqual(DEFAULT_SETTINGS.island);
    expect(islandSettings("metin")).toEqual(DEFAULT_SETTINGS.island);
    expect(islandSettings({ palette: "Mist" }).palette).toBe("Mist");
    expect(islandSettings({ trayVisible: false }).trayVisible).toBe(false);
    expect(onboardingSettings(undefined)).toEqual({ completed: false, step: "permissions" });
    expect(onboardingSettings({ step: "agent", completed: true })).toEqual({ completed: true, step: "agent" });
  });
});
