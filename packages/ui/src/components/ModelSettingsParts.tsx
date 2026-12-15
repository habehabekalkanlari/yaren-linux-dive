import type { ReactNode } from "react";

export type CustomForm = { name: string; baseUrl: string; model: string; allowImages: boolean };
export type ModelCfg = {
  provider: string;
  model: string | null;
  custom: CustomForm & { hasApiKey: boolean; apiKeyMask: string | null; remote: boolean };
  providers: { id: string; label: string; address: string }[];
  envPath: string;
};
export type TestResult =
  | { ok: true; provider: string; address: string; models: string[]; model: string | null; reply: string; ms: number; note?: string }
  | { ok: false; provider: string; address: string; stage: string; error: string; ms: number };

export const isRemoteUrl = (s: string) => {
  try {
    return !["127.0.0.1", "localhost", "[::1]"].includes(new URL(s).hostname);
  } catch {
    return false;
  }
};

/** Test sonucu: başarısızsa sunucunun verdiği hata aynen — uydurma yok. */
export function TestResultView({ t }: { t: TestResult }) {
  if (t.ok)
    return (
      <div className="card p-3 flex flex-col gap-1 text-[12px]">
        <span className="text-text font-medium">
          Bağlandı — {t.provider} ({t.ms} ms)
        </span>
        <span className="mono text-muted break-all">{t.address}</span>
        <span className="text-muted">
          Model: <span className="mono text-text">{t.model}</span>
          {t.models.length > 0 && ` · sunucuda ${t.models.length} model`}
        </span>
        <span className="text-muted">
          Test cevabı: <span className="mono">{t.reply ? JSON.stringify(t.reply) : "(boş)"}</span>
        </span>
        {t.note && <span className="text-muted">{t.note}</span>}
      </div>
    );
  return (
    <div className="card p-3 flex flex-col gap-1 text-[12px]" role="alert">
      <span className="text-text font-medium">Bağlanamadı, şu hatayı verdi:</span>
      <span className="mono text-text break-all">{t.error}</span>
      <span className="text-muted">
        Aşama: {t.stage} · {t.provider} · <span className="mono break-all">{t.address}</span>
      </span>
    </div>
  );
}

const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="flex flex-col gap-1">
    <span className="text-[12px] text-muted">{label}</span>
    {children}
  </label>
);

export function CustomFields(p: {
  cfg: ModelCfg;
  custom: CustomForm;
  setCustom: (c: CustomForm) => void;
  apiKey: string;
  setApiKey: (s: string) => void;
  clearKey: boolean;
  setClearKey: (b: boolean) => void;
}) {
  const { cfg, custom, setCustom } = p;
  const remote = isRemoteUrl(custom.baseUrl);
  return (
    <div className="card p-3 flex flex-col gap-2.5">
      <Field label="Ad (isteğe bağlı)">
        <input className="input" value={custom.name} placeholder="OpenRouter, DeepSeek, CoArena…" onChange={(e) => setCustom({ ...custom, name: e.target.value })} />
      </Field>
      <Field label="Base URL">
        <input
          className="input mono"
          value={custom.baseUrl}
          placeholder="https://openrouter.ai/api/v1"
          spellCheck={false}
          onChange={(e) => setCustom({ ...custom, baseUrl: e.target.value })}
        />
      </Field>
      <Field label="Model adı">
        <input
          className="input mono"
          value={custom.model}
          placeholder="deepseek/deepseek-chat"
          spellCheck={false}
          onChange={(e) => setCustom({ ...custom, model: e.target.value })}
        />
      </Field>
      <Field label={`API Key${cfg.custom.hasApiKey ? ` (kayıtlı: ${cfg.custom.apiKeyMask})` : ""}`}>
        <input
          className="input mono"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={p.apiKey}
          placeholder={cfg.custom.hasApiKey ? "Değiştirmek için yeni anahtar yaz; boşsa mevcut kalır" : "sk-…"}
          onChange={(e) => p.setApiKey(e.target.value)}
        />
      </Field>
      {cfg.custom.hasApiKey && (
        <label className="flex items-center gap-2 text-[12px] text-muted">
          <input type="checkbox" checked={p.clearKey} onChange={(e) => p.setClearKey(e.target.checked)} /> Kayıtlı anahtarı sil
        </label>
      )}
      <span className="text-[11px] text-muted">
        Anahtar <span className="mono">{cfg.envPath}</span> dosyasında (izin 600) durur; log'a, audit'e, git'e yazılmaz, bu ekrana geri gönderilmez.
      </span>
      {remote && (
        <>
          <span className="text-[12px] text-text border border-line rounded-md px-2.5 py-2">
            Bu adres uzak bir sunucu: sohbet mesajların, @dosya içerikleri ve hedefin bu makineden çıkıp o sağlayıcıya gider.
          </span>
          <label className="flex items-center gap-2 text-[12px] text-muted">
            <input type="checkbox" checked={custom.allowImages} onChange={(e) => setCustom({ ...custom, allowImages: e.target.checked })} />
            Ekran görüntülerini de bu sağlayıcıya gönder (varsayılan: kapalı)
          </label>
        </>
      )}
    </div>
  );
}
