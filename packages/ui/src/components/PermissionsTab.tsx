import type { OnboardingInfo } from "./settingsTypes";

/** Permissions sekmesi: 3 izin (Ekran Kaydı, Erişilebilirlik (AT-SPI), Mikrofon) + 3 ayrı karar metni. */
export function PermissionsTab({ onboarding }: { onboarding: OnboardingInfo | null }) {
  const caps = onboarding?.capabilities ?? {};
  const status = (id: string): { ok: boolean; text: string } => {
    if (id === "screen") return { ok: !!caps.screen?.ok, text: caps.screen?.ok ? `hazır (${caps.screen?.source ?? "ekran"})` : "ekran kaynağı okunamadı" };
    if (id === "accessibility") return { ok: !!caps.accessibility?.ok, text: caps.accessibility?.ok ? "AT-SPI hazır" : caps.accessibility?.reason ?? "AT-SPI durumu bilinmiyor" };
    return { ok: !!caps.microphone?.ok, text: caps.microphone?.ok ? "mikrofon hazır" : caps.microphone?.reason ?? "mikrofon okunamadı" };
  };
  const items = onboarding?.permissions ?? [
    { id: "screen", label: "Ekran Kaydı" },
    { id: "accessibility", label: "Erişilebilirlik (AT-SPI)" },
    { id: "microphone", label: "Mikrofon" },
  ];
  return (
    <div className="flex flex-col gap-3">
      {items.map((p) => {
        const s = status(p.id);
        return (
          <div key={p.id} className="flex items-center gap-2 text-[12px]">
            <span className={`inline-block size-1.5 rounded-full ${s.ok ? "bg-accent" : "bg-muted"}`} />
            <span className="text-text">{p.label}</span>
            <span className="mono text-muted">{s.text}</span>
          </div>
        );
      })}
      <div className="flex flex-col gap-1.5 border-t border-line pt-3">
        <span className="label">İzin kararları (3 ayrı karar)</span>
        {(onboarding?.decisions ?? []).map((d, i) => (
          <p key={i} className="text-[12px] text-muted leading-relaxed">
            {d}
          </p>
        ))}
      </div>
    </div>
  );
}
