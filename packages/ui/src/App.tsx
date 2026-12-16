import { useEffect, useState } from "react";
import { actions } from "./actions";
import { Chat } from "./components/Chat";
import { Drawer } from "./components/Drawer";
import { Hud } from "./components/Hud";
import { Island } from "./components/Island";
import { Mascot } from "./components/Mascot";
import { MascotDraw } from "./components/MascotDraw";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { Settings } from "./components/Settings";

/**
 * Pencereler aynı UI paketini farklı `?mode=` ile açar:
 *  - (yok): Workspace (sol ağaç + sohbet + çekmece)
 *  - hud: Dive HUD (yüzen kapsül)
 *  - mascot: FAZ 3 maskot penceresi
 *  - draw: FAZ 3 şeffaf çizim katmanı (halka / kutu / ok)
 */
export function App() {
  const mode = new URLSearchParams(location.search).get("mode");
  if (mode === "mascot") return <Mascot />;
  if (mode === "draw") return <MascotDraw />;
  if (mode === "island") return <Island />;
  return <Workspace hudWindow={mode === "hud"} />;
}

function Workspace({ hudWindow }: { hudWindow: boolean }) {
  const [hud, setHud] = useState(hudWindow);

  useEffect(() => {
    document.body.classList.toggle("hud", hud);
  }, [hud]);

  useEffect(() => actions.boot(), []);

  const toWorkspace = () => (window.yaren ? window.yaren.showWorkspace() : setHud(false));
  const toHud = () => setHud(true); // Electron'da Super+Space ayrı HUD penceresini açar; tarayıcıda yerinde geçiş

  if (hud) return <Hud onWorkspace={toWorkspace} />;
  return (
    <div className="h-full flex">
      <Sidebar />
      <main className="flex-1 min-w-0 flex flex-col">
        <TopBar onHud={toHud} />
        <div className="flex-1 min-h-0 flex">
          <Chat />
          <Drawer />
        </div>
      </main>
      <Settings />
    </div>
  );
}
