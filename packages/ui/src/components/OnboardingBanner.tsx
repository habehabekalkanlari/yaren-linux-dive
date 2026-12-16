import type { OnboardingInfo } from "./settingsTypes";

/** Onboarding (Welcome): Agent (0) → Permissions (1) → Voice (2); STT hazır olmadan tamamlanamaz. */
export function OnboardingBanner({ info, onStep, onComplete }: { info: OnboardingInfo; onStep: (step: string) => void; onComplete: () => void }) {
  const activeIndex = info.step === "voice" ? 2 : info.step === "agent" ? 0 : 1;
  return (
    <div className="border border-line rounded-md p-2.5 flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <span className="label">Kurulum</span>
        {info.steps.map((s, i) => (
          <button key={s} className={`btn-ghost text-[12px] ${i === activeIndex ? "text-text" : ""}`} onClick={() => onStep(i === 0 ? "agent" : i === 1 ? "permissions" : "voice")}>
            {i}. {s}
          </button>
        ))}
        <div className="flex-1" />
        <span className="mono text-[12px] text-muted">
          Akış {info.flow}
          {info.oneClickApprove ? " · 1 tık onay" : " · manuel"}
        </span>
      </div>
      <span className="text-[12px] text-muted">{info.status}</span>
      <div className="flex items-center gap-2">
        <button className="btn-primary" onClick={onComplete} disabled={!info.canComplete} title={info.canComplete ? "Kurulumu tamamla" : "STT hazır olmadan kurulum tamamlanamaz"}>
          Kurulumu Tamamla
        </button>
        <span className="text-[12px] text-muted">{info.canComplete ? "STT hazır." : "STT hazır değil (Earlybird kulak / whisper.cpp) — tamamlanamaz."}</span>
      </div>
    </div>
  );
}
