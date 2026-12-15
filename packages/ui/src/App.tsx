import { useEffect, useState } from "react";
import { actions } from "./actions";
import { Chat } from "./components/Chat";
import { Drawer } from "./components/Drawer";
import { Hud } from "./components/Hud";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { Settings } from "./components/Settings";

/** İki mod: Workspace (sol ağaç + orta sohbet + sağ çekmece) ve Dive HUD (yüzen kapsül). */
export function App() {
  const isHudWindow = new URLSearchParams(location.search).get("mode") === "hud";
  const [hud, setHud] = useState(isHudWindow);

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
