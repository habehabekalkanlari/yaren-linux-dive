import { describe, expect, test } from "bun:test";
import { createCapabilities } from "../src/capabilities-service";

type Opts = {
  ear?: { ok: boolean; model?: string; reason?: string };
  selected?: any;
  geo?: { ok: boolean; source: string };
  mic?: { available: boolean; reason?: string };
  which?: boolean;
  voice?: { ok: boolean };
};

function setup(opts: Opts = {}) {
  const calls: { selectedTimeout?: number; whichBins: string[] } = { whichBins: [] };
  const capabilities = createCapabilities({
    earStatus: () => opts.ear ?? { ok: true, model: "seda", reason: undefined },
    selectedStatus: async (timeoutMs?: number) => {
      calls.selectedTimeout = timeoutMs;
      return (
        opts.selected ?? { id: "ollama", label: "Ollama", up: true, models: ["qwen"], error: undefined, remote: false }
      );
    },
    readScreenGeometry: async () => opts.geo ?? { ok: true, source: "kscreen-doctor" },
    snap: { status: () => ({ mic: opts.mic ?? { available: true, reason: undefined } }) },
    which: (bin: string) => {
      calls.whichBins.push(bin);
      return opts.which ?? false;
    },
    voiceStatus: () => opts.voice ?? { ok: false },
  });
  return { capabilities, calls };
}

describe("capabilities-service — brain/ear/screen/mic özeti", () => {
  test("tüm alanlar dolu: beklenen JSON, selectedStatus(800) ve at-spi2-registryd kontrolü", async () => {
    const prev = process.env.AT_SPI_BUS_ADDRESS;
    delete process.env.AT_SPI_BUS_ADDRESS;
    try {
      const { capabilities, calls } = setup({ which: true });
      const cap = await capabilities();
      expect(calls.selectedTimeout).toBe(800);
      expect(calls.whichBins).toEqual(["at-spi2-registryd"]);
      expect(cap).toEqual({
        brain: { ok: true, label: "Yerel Brain", address: "127.0.0.1:8080", provider: "Ollama", error: undefined },
        ear: { ok: true, model: "seda", reason: undefined },
        screen: { ok: true, source: "kscreen-doctor" },
        microphone: { ok: true, reason: undefined },
        accessibility: { ok: true, reason: undefined },
        sttAvailable: true,
      });
    } finally {
      if (prev === undefined) delete process.env.AT_SPI_BUS_ADDRESS;
      else process.env.AT_SPI_BUS_ADDRESS = prev;
    }
  });

  test("alanlar boş/hata durumları: ear model yok, ekran/mic yok, a11y yok, stt voiceStatus'tan", async () => {
    const prev = process.env.AT_SPI_BUS_ADDRESS;
    delete process.env.AT_SPI_BUS_ADDRESS;
    try {
      const { capabilities } = setup({
        ear: { ok: false, reason: "model indirilmedi" },
        geo: { ok: false, source: "fallback" },
        mic: { available: false, reason: "Mikrofon kapalı" },
        which: false,
        voice: { ok: true },
      });
      const cap = await capabilities();
      expect(cap).toEqual({
        brain: { ok: true, label: "Yerel Brain", address: "127.0.0.1:8080", provider: "Ollama", error: undefined },
        ear: { ok: false, model: null, reason: "model indirilmedi" },
        screen: { ok: false, source: "fallback" },
        microphone: { ok: false, reason: "Mikrofon kapalı" },
        accessibility: { ok: false, reason: "AT-SPI bulunamadı (erişilebilirlik ağacı okunamıyor)" },
        sttAvailable: true, // ear yok ama voiceStatus var
      });
    } finally {
      if (prev === undefined) delete process.env.AT_SPI_BUS_ADDRESS;
      else process.env.AT_SPI_BUS_ADDRESS = prev;
    }
  });

  test("selectedStatus hata verirse brain.ok:false, provider label ve error taşınır; models boşsa da ok:false", async () => {
    const err = setup({
      selected: { id: "ollama", label: "Ollama", up: false, models: [], error: "bağlantı reddedildi", remote: false },
    });
    expect((await err.capabilities()).brain).toEqual({
      ok: false,
      label: "Yerel Brain",
      address: "127.0.0.1:8080",
      provider: "Ollama",
      error: "bağlantı reddedildi",
    });

    const emptyModels = setup({
      selected: { id: "ollama", label: "Ollama", up: true, models: [], error: "Yüklü model yok", remote: false },
    });
    const brain = (await emptyModels.capabilities()).brain;
    expect(brain.ok).toBe(false);
    expect(brain.error).toBe("Yüklü model yok");
  });

  test("AT_SPI_BUS_ADDRESS tanımlıysa which false olsa da accessibility ok:true", async () => {
    const prev = process.env.AT_SPI_BUS_ADDRESS;
    process.env.AT_SPI_BUS_ADDRESS = "unix:path=/tmp/bus";
    try {
      const { capabilities } = setup({ which: false });
      const cap = await capabilities();
      expect(cap.accessibility).toEqual({ ok: true, reason: undefined });
    } finally {
      if (prev === undefined) delete process.env.AT_SPI_BUS_ADDRESS;
      else process.env.AT_SPI_BUS_ADDRESS = prev;
    }
  });

  test("sttAvailable: ear yok ve voiceStatus yoksa false", async () => {
    const { capabilities } = setup({ ear: { ok: false }, voice: { ok: false } });
    expect((await capabilities()).sttAvailable).toBe(false);
  });
});
