import type { SelectedStatus } from "./providers-status";

/**
 * Üç izin + yerel brain/kulak durumu (Permissions sekmesi ve onboarding bunu okur).
 * Tek örnek createCapabilities() ile kurulur; capability route'ları aynı fonksiyonu kullanır.
 */
export type CapabilitySummary = {
  brain: { ok: boolean; label: string; address: string; provider: string; error?: string };
  ear: { ok: boolean; model: string | null; reason?: string };
  screen: { ok: boolean; source: string };
  microphone: { ok: boolean; reason?: string };
  accessibility: { ok: boolean; reason?: string };
  sttAvailable: boolean;
};

export type CapabilitiesDeps = {
  earStatus: () => { ok: boolean; model?: string | null; reason?: string };
  selectedStatus: (timeoutMs?: number) => Promise<SelectedStatus>;
  readScreenGeometry: () => Promise<{ ok: boolean; source: string }>;
  snap: { status(): { mic: { available: boolean; reason?: string } } };
  which: (bin: string) => boolean;
  voiceStatus: () => { ok: boolean };
};

export function createCapabilities(deps: CapabilitiesDeps): () => Promise<CapabilitySummary> {
  const { earStatus, selectedStatus, readScreenGeometry, snap, which, voiceStatus } = deps;

  return async function capabilities(): Promise<CapabilitySummary> {
    const ear = earStatus();
    const sel = await selectedStatus(800);
    const geo = await readScreenGeometry();
    const mic = snap.status().mic;
    const a11yOk = !!process.env.AT_SPI_BUS_ADDRESS || !!which("at-spi2-registryd");
    return {
      brain: { ok: sel.up && sel.models.length > 0, label: "Yerel Brain", address: "127.0.0.1:8080", provider: sel.label, error: sel.error },
      ear: { ok: ear.ok, model: ear.model ?? null, reason: ear.reason },
      screen: { ok: geo.ok, source: geo.source },
      microphone: { ok: mic.available, reason: mic.reason },
      accessibility: { ok: a11yOk, reason: a11yOk ? undefined : "AT-SPI bulunamadı (erişilebilirlik ağacı okunamıyor)" },
      sttAvailable: ear.ok || voiceStatus().ok,
    };
  };
}
