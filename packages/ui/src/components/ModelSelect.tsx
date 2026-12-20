import { actions } from "../actions";
import { useStore } from "../store";

export const openModelSettings = () => window.dispatchEvent(new CustomEvent("yaren:open-settings"));

/**
 * Composer'daki model göstergesi. Sağlayıcı Ayarlar > Model'den seçilir (tek sağlayıcı, yedek yok);
 * burada sadece o sağlayıcının modelleri arasında geçilir.
 */
export function ModelSelect() {
  const models = useStore((s) => s.models);
  const model = useStore((s) => s.model);
  const provider = useStore((s) => s.provider);
  const loaded = useStore((s) => s.modelsLoaded);

  if (loaded && (!provider?.up || models.length === 0))
    return (
      <button className="btn-ghost h-8 text-[12px]" aria-label="Model ayarları" onClick={openModelSettings} title={provider?.error ? `${provider.label}: ${provider.error}` : "Ayarlar > Model"}>
        Model yok
      </button>
    );
  const tag = provider ? `${provider.label}${provider.remote ? " · uzak" : ""}` : "";
  if (provider?.id === "custom" || models.length <= 1)
    return (
      <button className="btn-ghost h-8 text-[12px] mono max-w-64 truncate" aria-label="Model ayarları" onClick={openModelSettings} title="Ayarlar > Model">
        {tag}: {model}
      </button>
    );
  return (
    <div className="flex items-center">
      <button className="btn-ghost h-8 text-[12px] pr-1" aria-label="Sağlayıcı ayarları" onClick={openModelSettings} title="Sağlayıcıyı değiştir: Ayarlar > Model">
        {tag}
      </button>
      <select
        className="bg-transparent text-muted hover:text-text text-[12px] h-8 px-1 rounded-md hover:bg-hover outline-none max-w-48 mono"
        value={model ?? ""}
        onChange={(e) => actions.setModel(e.target.value || null)}
        onFocus={() => actions.refreshModels()}
        title="Model"
      >
        {models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </select>
    </div>
  );
}
