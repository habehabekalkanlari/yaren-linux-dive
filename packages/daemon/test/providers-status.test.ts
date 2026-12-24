import { describe, expect, test } from "bun:test";
import { createSelectedStatus } from "../src/providers-status";

type Opts = {
  provider?: string;
  customModel?: string;
  active?: any;
  models?: string[];
  listError?: Error;
};

function setup(opts: Opts = {}) {
  const calls: { list?: { provider: any; timeout?: number }; describe?: unknown[] } = {};
  const cfg = {
    provider: opts.provider ?? "ollama",
    model: null,
    custom: { name: "Özel", baseUrl: "https://api.example.com", model: opts.customModel ?? "", allowImages: false },
  };
  const deps: any = {
    db: {},
    getModelConfig: () => cfg,
    activeProvider: () =>
      opts.active ?? { id: cfg.provider, label: "Ollama", kind: "ollama", base: "http://127.0.0.1:1", remote: false, allowImages: false },
    listModels: async (p: any, timeout?: number) => {
      calls.list = { provider: p, timeout };
      if (opts.listError) throw opts.listError;
      return opts.models ?? ["qwen"];
    },
    describeError: (e: unknown) => {
      calls.describe = [...(calls.describe ?? []), e];
      return `HATA: ${(e as Error).message}`;
    },
  };
  return { selectedStatus: createSelectedStatus(deps), calls };
}

describe("providers-status — seçili sağlayıcı durumu", () => {
  test("seçili sağlayıcı var: model listesi ve up:true döner; timeout parametresi aktarılır", async () => {
    const { selectedStatus, calls } = setup({ models: ["qwen", "llama3"] });
    const st = await selectedStatus();
    expect(st).toEqual({ id: "ollama", label: "Ollama", up: true, models: ["qwen", "llama3"], error: undefined, remote: false });
    expect(calls.list?.timeout).toBe(1500); // varsayılan

    await selectedStatus(800);
    expect(calls.list?.timeout).toBe(800);
  });

  test("model listesi boşsa up:true ama error 'Yüklü model yok'", async () => {
    const { selectedStatus } = setup({ models: [] });
    const st = await selectedStatus();
    expect(st).toEqual({ id: "ollama", label: "Ollama", up: true, models: [], error: "Yüklü model yok", remote: false });
  });

  test("seçili sağlayıcı yoksa (activeProvider error): up:false, models boş, error taşınır; listModels çağrılmaz", async () => {
    const { selectedStatus, calls } = setup({ provider: "lmstudio", active: { error: "bağlantı reddedildi" } });
    const st = await selectedStatus();
    expect(st).toEqual({ id: "lmstudio", label: "lmstudio", up: false, models: [], error: "bağlantı reddedildi", remote: false });
    expect(calls.list).toBeUndefined();
  });

  test("özel sağlayıcı: model adı varsa up:true + tek model; yoksa up:false + 'Model adı girilmedi'", async () => {
    const withModel = setup({
      provider: "custom",
      customModel: "gpt-x",
      active: { id: "custom", label: "Özel", kind: "openai", base: "https://api.example.com", remote: true, allowImages: false },
    });
    expect(await withModel.selectedStatus()).toEqual({
      id: "custom",
      label: "Özel",
      up: true,
      models: ["gpt-x"],
      error: undefined,
      remote: true,
    });
    expect(withModel.calls.list).toBeUndefined(); // uzak sağlayıcı yoklanmaz

    const noModel = setup({
      provider: "custom",
      active: { id: "custom", label: "Özel", kind: "openai", base: "https://api.example.com", remote: true, allowImages: false },
    });
    expect(await noModel.selectedStatus()).toEqual({
      id: "custom",
      label: "Özel",
      up: false,
      models: [],
      error: "Model adı girilmedi",
      remote: true,
    });
  });

  test("listModels hata fırlatırsa: up:false, models boş, describeError metni", async () => {
    const { selectedStatus, calls } = setup({ listError: new Error("zaman aşımı") });
    const st = await selectedStatus();
    expect(st).toEqual({ id: "ollama", label: "Ollama", up: false, models: [], error: "HATA: zaman aşımı", remote: false });
    expect((calls.describe ?? []).length).toBe(1);
  });
});
