import { useEffect, useState } from "react";
import { actions } from "../actions";
import { api } from "../api";
import { get } from "../store";

type Prov = { id: string; label: string; up: boolean; models: string[]; error?: string; remote?: boolean };
type Pick = { provider: string; model: string };

export { MultiRunView } from "./MultiRunView";

/** Model seçici: kullanıcı hangi sağlayıcı + modeli isterse. Tek sağlayıcı dayatması yok. */
function ModelPicker({ provs, value, onChange, label }: { provs: Prov[]; value: Pick; onChange: (p: Pick) => void; label: string }) {
  const cur = provs.find((p) => p.id === value.provider);
  const pickProvider = (id: string) => onChange({ provider: id, model: provs.find((p) => p.id === id)?.models[0] ?? "" });
  return (
    <div className="flex flex-col gap-1 flex-1 min-w-0">
      <span className="text-[12px] text-muted">{label}</span>
      <select className="input" value={value.provider} onChange={(e) => pickProvider(e.target.value)}>
        {provs.map((p) => (
          <option key={p.id} value={p.id} disabled={!p.up}>
            {p.label}
            {p.remote ? " (uzak)" : ""}
            {!p.up ? ` — ${p.error ?? "kapalı"}` : ""}
          </option>
        ))}
      </select>
      {cur?.id === "custom" ? (
        <input className="input mono" value={value.model} placeholder="model adı" onChange={(e) => onChange({ ...value, model: e.target.value })} />
      ) : (
        <select className="input mono" value={value.model} onChange={(e) => onChange({ ...value, model: e.target.value })} disabled={!cur?.models.length}>
          {!cur?.models.length && <option value="">model yok</option>}
          {cur?.models.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

export function MultiRunDialog({ initialText, onClose, onStarted }: { initialText: string; onClose: () => void; onStarted: () => void }) {
  const [provs, setProvs] = useState<Prov[] | null>(null);
  const [a, setA] = useState<Pick>({ provider: "", model: "" });
  const [b, setB] = useState<Pick>({ provider: "", model: "" });
  const [text, setText] = useState(initialText);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api<{ providers: Prov[] }>("/models/all")
      .then((r) => {
        setProvs(r.providers);
        const all = r.providers.flatMap((p) => (p.up ? p.models.map((m) => ({ provider: p.id, model: m })) : []));
        const first = r.providers.find((p) => p.up)?.id ?? "ollama";
        setA(all[0] ?? { provider: first, model: "" });
        setB(all[1] ?? all[0] ?? { provider: first, model: "" });
      })
      .catch((e) => setErr((e as Error).message));
  }, []);

  async function start() {
    setErr(null);
    let session = get().activeId;
    try {
      if (!session) session = (await actions.create({ title: text.slice(0, 60) || "Çoklu çalıştırma" })).id;
      await api("/multirun", { body: { session, text, runs: [a, b] } });
      await actions.open(session);
      onStarted();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  const remote = provs?.some((p) => p.remote && (p.id === a.provider || p.id === b.provider));
  return (
    <div className="card p-4 mb-2 flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <span className="font-medium shrink-0">Çoklu çalıştırma</span>
        <span className="text-[12px] text-muted text-right">Aynı görev iki modele gider. Hiçbiri dosyaya yazmaz; sen birini seçersin.</span>
      </div>
      <textarea className="input h-16 py-2 resize-none" value={text} onChange={(e) => setText(e.target.value)} placeholder="Görev…" />
      {provs ? (
        <div className="flex gap-3">
          <ModelPicker provs={provs} value={a} onChange={setA} label="A modeli" />
          <ModelPicker provs={provs} value={b} onChange={setB} label="B modeli" />
        </div>
      ) : (
        <span className="text-muted">Modeller okunuyor…</span>
      )}
      {remote && <span className="text-[12px] text-text">Uzak sağlayıcı seçili: görev metni bu makineden çıkar.</span>}
      {err && <span className="text-[12px] text-text">{err}</span>}
      <div className="flex gap-2 justify-end">
        <button className="btn" onClick={onClose}>
          Vazgeç
        </button>
        <button className="btn-primary" onClick={start} disabled={!text.trim() || !a.model || !b.model}>
          İkisine de gönder
        </button>
      </div>
    </div>
  );
}
