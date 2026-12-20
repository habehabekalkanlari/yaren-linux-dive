import { useEffect, useState } from "react";
import { IconGear } from "./Icons";
import { SettingsPanel } from "./SettingsPanel";
import type { SettingsTab } from "./settingsTypes";

/** Workspace Ayarlar modalı — 4 sekme (Agent, General, Permissions, Memory) SettingsPanel'den gelir. */
export function Settings() {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<SettingsTab | undefined>(undefined);
  useEffect(() => {
    const onOpen = (e?: Event) => {
      const detail = (e as CustomEvent | undefined)?.detail as { tab?: SettingsTab } | undefined;
      setTab(detail?.tab);
      setOpen(true); // "Model yok" butonu → Ayarlar (varsayılan Agent)
    };
    window.addEventListener("yaren:open-settings", onOpen);
    return () => window.removeEventListener("yaren:open-settings", onOpen);
  }, []);
  return (
    <>
      <button className="fixed left-2 bottom-2 btn-ghost z-30" title="Ayarlar" aria-label="Ayarlar" onClick={() => (setTab(undefined), setOpen(true))}>
        <IconGear size={15} />
      </button>
      {open && (
        <div className="fixed inset-0 z-40 bg-black/50 flex items-center justify-center" onClick={() => setOpen(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Ayarlar"
            className="card w-[620px] max-h-[85vh] overflow-y-auto p-5 flex flex-col gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <span className="font-medium">Ayarlar</span>
            </div>
            <SettingsPanel initialTab={tab} onClose={() => setOpen(false)} />
          </div>
        </div>
      )}
    </>
  );
}
