import { actions } from "../actions";
import { useStore } from "../store";

export function ModelSelect() {
  const models = useStore((s) => s.models);
  const model = useStore((s) => s.model);
  const loaded = useStore((s) => s.modelsLoaded);
  if (loaded && models.length === 0)
    return (
      <button className="btn-ghost h-8 text-[12px]" onClick={() => actions.refreshModels()} title="Ollama / LM Studio / llama-server bulunamadı — tekrar dene">
        Model yok
      </button>
    );
  return (
    <select
      className="bg-transparent text-muted hover:text-text text-[12px] h-8 px-1 rounded-md hover:bg-hover outline-none max-w-52 mono"
      value={model ?? ""}
      onChange={(e) => actions.setModel(e.target.value || null)}
      onFocus={() => actions.refreshModels()}
      title="Model (Otomatik: Ollama → LM Studio → llama-server)"
    >
      <option value="">Otomatik (yedek zinciri)</option>
      {models.map((m) => (
        <option key={m.id} value={m.id}>
          {m.provider}: {m.name}
        </option>
      ))}
    </select>
  );
}
