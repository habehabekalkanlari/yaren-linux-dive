import { useState } from "react";
import { actions } from "../actions";
import { api } from "../api";
import { ModelSettings } from "./ModelSettings";
import type { OnboardingInfo } from "./settingsTypes";

/** Agent sekmesi: Yerel Brain 127.0.0.1:8080 + test + Hızlı/Planlama + Bağlantıyı Kaldır (aktif görev durur). */
export function AgentTab({
  onboarding,
  agentMode,
  onMode,
  onNote,
}: {
  onboarding: OnboardingInfo | null;
  agentMode: "fast" | "plan";
  onMode: (m: "fast" | "plan") => void;
  onNote: (msg: string) => void;
}) {
  const [testResult, setTestResult] = useState<string | null>(null);
  const brain = onboarding?.capabilities?.brain;

  async function testBrain() {
    setTestResult("test ediliyor…");
    const r = await api<{ ok: boolean; ms?: number; error?: string; provider?: string }>("/settings/model/test", { body: {} }).catch(() => null);
    setTestResult(r ? (r.ok ? `bağlandı (${r.provider ?? "yerel"}${r.ms ? `, ${r.ms} ms` : ""})` : `bağlanamadı: ${r.error ?? "bilinmiyor"}`) : "test edilemedi");
  }
  async function removeConnection() {
    await api("/chat/stop", { body: {} }).catch(() => {}); // aktif görev durur
    await actions.stop().catch(() => {});
    await api("/settings/model", { body: { model: null } }).catch(() => {});
    onNote("Bağlantı kaldırıldı; aktif görev durduruldu.");
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <span className="label">Bağlı ajan</span>
        <div className="flex items-center gap-2 text-[12px]">
          <span className="text-text">Yerel Brain — 127.0.0.1:8080</span>
          <span className="mono text-muted">{brain?.ok ? "bağlı" : brain?.error ?? "bağlantı yok"}</span>
          <button className="btn" onClick={testBrain}>Bağlantıyı Test Et</button>
        </div>
        {testResult && <span className="mono text-muted">{testResult}</span>}
      </div>
      <div className="flex flex-col gap-1">
        <span className="label">Model seçimi</span>
        <div className="flex items-center gap-2">
          <button className={`btn ${agentMode !== "plan" ? "btn-primary" : ""}`} onClick={() => onMode("fast")}>Hızlı</button>
          <button className={`btn ${agentMode === "plan" ? "btn-primary" : ""}`} onClick={() => onMode("plan")}>Planlama</button>
          <div className="flex-1" />
          <button className="btn" onClick={removeConnection} title="Kaldırınca aktif görev durur">Bağlantıyı Kaldır</button>
        </div>
      </div>
      <div className="flex flex-col gap-1.5 border-t border-line pt-2">
        <span className="label">Model bağlantıları (yerel)</span>
        <span className="text-[12px] text-muted">Kredi / faturalandırma yok; abonelik akışı yok. Yalnızca seçili sağlayıcı çalışır.</span>
        <ModelSettings />
      </div>
    </div>
  );
}
