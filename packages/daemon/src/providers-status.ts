import type { Db } from "./db";
import type { describeError, listModels } from "./models";
import type { activeProvider, getModelConfig } from "./providers";

/**
 * Seçili sağlayıcının durumu — sadece o yoklanır, diğerlerine hiç istek gitmez.
 * Tek örnek createSelectedStatus() ile kurulur; system/model route'ları ve capabilities aynı fonksiyonu kullanır.
 */
export type SelectedStatus = {
  id: string;
  label: string;
  up: boolean;
  models: string[];
  error?: string;
  remote: boolean;
};

export type SelectedStatusDeps = {
  db: Db;
  getModelConfig: typeof getModelConfig;
  activeProvider: typeof activeProvider;
  listModels: typeof listModels;
  describeError: typeof describeError;
};

export function createSelectedStatus(deps: SelectedStatusDeps): (timeoutMs?: number) => Promise<SelectedStatus> {
  const { db, getModelConfig, activeProvider, listModels, describeError } = deps;

  return async function selectedStatus(timeoutMs = 1500): Promise<SelectedStatus> {
    const cfg = getModelConfig(db);
    const p = activeProvider(cfg);
    if ("error" in p) return { id: cfg.provider, label: cfg.provider, up: false, models: [] as string[], error: p.error, remote: false };
    if (p.id === "custom") {
      // Uzak sağlayıcıyı arka planda yoklamayız (her açılışta dışarı istek atılmasın). Test Et ile denenir.
      return { id: p.id, label: p.label, up: !!cfg.custom.model, models: cfg.custom.model ? [cfg.custom.model] : [], error: cfg.custom.model ? undefined : "Model adı girilmedi", remote: p.remote };
    }
    try {
      const models = await listModels(p, timeoutMs);
      return { id: p.id, label: p.label, up: true, models, error: models.length ? undefined : "Yüklü model yok", remote: false };
    } catch (e) {
      return { id: p.id, label: p.label, up: false, models: [] as string[], error: describeError(e), remote: false };
    }
  };
}
