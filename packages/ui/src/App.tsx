import { useEffect, useState } from "react";
import { actions } from "./actions";
import { Chat } from "./components/Chat";
import { DashboardWall } from "./components/DashboardWall";
import { Drawer } from "./components/Drawer";
import { Hud } from "./components/Hud";
import { Island } from "./components/Island";
import { Mascot } from "./components/Mascot";
import { MascotDraw } from "./components/MascotDraw";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { Settings } from "./components/Settings";
import { TRANSITION_TIMEOUT_MS, transitionWatchdog } from "./transitions";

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

  // HUD → Workspace: ana pencereyi öne al. 3 sn içinde dönüş olmazsa UI takılı kalmasın:
  // bu pencerede Workspace'i aç ve isteği tekrarla (hiçbir ekranda kilitlenme yok).
  const toWorkspace = () => {
    if (!window.yaren) {
      setHud(false);
      return;
    }
    window.yaren.showWorkspace();
    const onVis = () => {
      if (document.visibilityState === "visible") return;
      cancel();
      document.removeEventListener("visibilitychange", onVis);
    };
    const cancel = transitionWatchdog(() => {
      document.removeEventListener("visibilitychange", onVis);
      if (document.visibilityState !== "visible") return; // HUD penceresi zaten gizlendi → dönüş tamam
      setHud(false); // Güvenlik ağı: aynı pencerede Workspace'e dön
      window.yaren?.showWorkspace();
    }, TRANSITION_TIMEOUT_MS);
    document.addEventListener("visibilitychange", onVis);
  };
  const toHud = () => setHud(true); // Electron'da Super+Space ayrı HUD penceresini açar; tarayıcıda yerinde geçiş

  if (hud) return <Hud onWorkspace={toWorkspace} />;
  return (
    <div className="dash-root">
      <DashboardWall />
      <Sidebar />
      <main className="dash-main">
        <TopBar onHud={toHud} />
        <div className="dash-body">
          <Chat />
          <Drawer />
        </div>
      </main>
      <Settings />
    </div>
  );
}
