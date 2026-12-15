import { useEffect, useState } from "react";
import { actions } from "../actions";
import { api } from "../api";
import { CustomFields, TestResultView, type CustomForm, type ModelCfg, type TestResult } from "./ModelSettingsParts";

/** Ayarlar > Model: tek sağlayıcı seçilir; seçilen çalışır, diğerleri kapalı. Yedek zinciri yok. */
export function ModelSettings() {
  const [cfg, setCfg] = useState<ModelCfg | null>(null);
  const [provider, setProvider] = useState("ollama");
  const [custom, setCustom] = useState<CustomForm>({ name: "", baseUrl: "", model: "", allowImages: false });
  const [apiKey, setApiKey] = useState(""); // boş = kayıtlı anahtara dokunma
  const [clearKey, setClearKey] = useState(false);
  const [test, setTest] = useState<TestResult | null>(null);
  const [busy, setBusy] = useState<"test" | "save" | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = async () => {
    const c = await api<ModelCfg>("/settings/model");
    setCfg(c);
    setProvider(c.provider);
    setCustom({ name: c.custom.name, baseUrl: c.custom.baseUrl, model: c.custom.model, allowImages: c.custom.allowImages });
  };
  useEffect(() => {
    load().catch((e) => setMsg((e as Error).message));
  }, []);

  const payload = () => {
    const b: Record<string, unknown> = { provider };
    if (provider === "custom") {
      b.custom = custom;
      if (apiKey.trim()) b.apiKey = apiKey.trim();
      else if (clearKey) b.apiKey = "";
    }
    return b;
  };

  async function runTest() {
    setBusy("test");
    setTest(null);
    try {
      setTest(await api<TestResult>("/settings/model/test", { body: payload() }));
    } catch (e) {
      setTest({ ok: false, provider, address: "—", stage: "istek", error: (e as Error).message, ms: 0 });
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    setBusy("save");
    setMsg(null);
    try {
      await api("/settings/model", { body: payload() });
      setApiKey("");
      setClearKey(false);
      await load();
      await actions.refreshModels();
      setMsg("Kaydedildi. Bundan sonra sadece bu sağlayıcı kullanılacak.");
    } catch (e) {
      setMsg(`Kaydedilemedi: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  }

  if (!cfg) return <span className="text-muted">{msg ?? "…"}</span>;

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-col gap-1" role="radiogroup" aria-label="Model sağlayıcısı">
        {cfg.providers.map((p) => (
          <label
            key={p.id}
            className={`flex items-center gap-2.5 px-2.5 h-9 rounded-md border cursor-pointer ${provider === p.id ? "border-muted bg-hover" : "border-line hover:bg-hover"}`}
          >
            <input type="radio" name="provider" className="accent-[#ff7b00]" checked={provider === p.id} onChange={() => (setProvider(p.id), setTest(null))} />
            <span className="flex-1">{p.label}</span>
            <span className="mono text-muted truncate max-w-56">{p.id === "custom" ? custom.baseUrl || "—" : p.address}</span>
            {cfg.provider === p.id && <span className="text-[11px] text-muted border border-line rounded px-1">etkin</span>}
          </label>
        ))}
      </div>

      {provider === "custom" && (
        <CustomFields cfg={cfg} custom={custom} setCustom={setCustom} apiKey={apiKey} setApiKey={setApiKey} clearKey={clearKey} setClearKey={setClearKey} />
      )}

      <div className="flex gap-2 items-center">
        <button className="btn" onClick={runTest} disabled={busy !== null}>
          {busy === "test" ? "Test ediliyor…" : "Bağlantıyı Test Et"}
        </button>
        <div className="flex-1" />
        <button className="btn-primary" onClick={save} disabled={busy !== null}>
          {busy === "save" ? "Kaydediliyor…" : "Kaydet ve kullan"}
        </button>
      </div>

      {test && <TestResultView t={test} />}
      {msg && <span className="text-[12px] text-muted">{msg}</span>}
      {cfg.provider === "custom" && cfg.custom.remote && (
        <span className="text-[12px] text-text">Etkin sağlayıcı uzak: mesajların bu makineden çıkıyor.</span>
      )}
    </div>
  );
}
