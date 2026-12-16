import { useEffect, useState } from "react";
import { api } from "../api";
import { IconX } from "./Icons";
import { PermissionsTab } from "./PermissionsTab";
import { MemoryTab } from "./MemoryTab";
import { AgentTab } from "./AgentTab";
import { GeneralTab, type IslandSettings } from "./GeneralTab";
import { OnboardingBanner } from "./OnboardingBanner";
import { SETTINGS_TABS, type OnboardingInfo, type SettingsTab } from "./settingsTypes";

type AppSettings = { hotkey: string; snapEnabled: boolean; agentMode?: "fast" | "plan"; island?: IslandSettings };

/**
 * Ayarlar paneli — Cloudglide README birebir 4 başlık: Agent, General, Permissions, Memory.
 * Kurulum bitmediyse panel Permissions adımında açılır ("Keep setup on the Permissions step when opening settings").
 */
export function SettingsPanel({ initialTab, onClose }: { initialTab?: SettingsTab; onClose?: () => void }) {
  const [tab, setTab] = useState<SettingsTab>(initialTab ?? "agent");
  const [cfg, setCfg] = useState<AppSettings | null>(null);
  const [onboarding, setOnboarding] = useState<OnboardingInfo | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const refresh = () => {
    api<AppSettings>("/settings").then(setCfg).catch(() => setCfg(null));
    api<OnboardingInfo>("/onboarding")
      .then((o) => {
        setOnboarding(o);
        if (!o.completed && !initialTab) setTab("permissions"); // kurulum izin adımında kalır
      })
      .catch(() => setOnboarding(null));
  };
  useEffect(refresh, [initialTab]);

  // Esc her ekranda geri: açık ayar paneli kapanır (modal/ada kilitlenmez).
  useEffect(() => {
    if (!onClose) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function patch(body: Record<string, unknown>) {
    const next = await api<AppSettings>("/settings", { body }).catch(() => null);
    if (next) setCfg(next);
  }
  const saveIsland = (p: Partial<IslandSettings>) => patch({ island: p });

  return (
    <div className="flex flex-col gap-3 min-h-0">
      {onboarding && !onboarding.completed && (
        <OnboardingBanner
          info={onboarding}
          onStep={(step) => patch({ onboarding: { step } })}
          onComplete={async () => {
            const r = await api<{ completed?: boolean }>("/onboarding", { body: { completed: true } }).catch(() => null);
            if (r?.completed) setNote("Kurulum tamamlandı.");
            refresh();
          }}
        />
      )}
      <div className="flex items-center gap-1 border-b border-line" role="tablist" aria-label="Ayarlar">
        {SETTINGS_TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={`tab ${tab === t.id ? "tab-active" : ""}`} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
        <div className="flex-1" />
        {onClose && (
          <button className="btn-ghost" onClick={onClose} aria-label="Geri (Esc)" title="Geri (Esc)">
            <IconX size={14} />
          </button>
        )}
      </div>
      {note && <div className="text-[12px] text-text">{note}</div>}
      {tab === "agent" && <AgentTab onboarding={onboarding} agentMode={cfg?.agentMode === "plan" ? "plan" : "fast"} onMode={(m) => patch({ agentMode: m })} onNote={setNote} />}
      {tab === "general" && <GeneralTab island={cfg?.island} onIsland={saveIsland} onNote={setNote} />}
      {tab === "permissions" && <PermissionsTab onboarding={onboarding} />}
      {tab === "memory" && <MemoryTab />}
    </div>
  );
}
