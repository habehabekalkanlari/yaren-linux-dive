// Tray ikonu: Göster / HUD / Maskot / Durdur / Çıkış. KDE StatusNotifierItem üzerinden.
import { Menu, Tray, nativeImage } from "electron";
import { existsSync } from "node:fs";
import { join } from "node:path";

/**
 * @param {{ assets: string, onShow: () => void, onHud: () => void, onQuit: () => void, hotkey: () => string,
 *   onMascotToggle?: () => void, mascotHidden?: () => boolean, onStop?: () => void }} o
 */
export function createTray(o) {
  const file = join(o.assets, "icon.png");
  const icon = existsSync(file) ? nativeImage.createFromPath(file).resize({ width: 22, height: 22 }) : nativeImage.createEmpty();
  const tray = new Tray(icon);
  tray.setToolTip("Yaren Linux Dive");
  const build = () => {
    const items = [
      { label: "Göster", click: o.onShow },
      { label: `HUD  (${o.hotkey()})`, click: o.onHud },
    ];
    if (o.onMascotToggle) {
      items.push({ type: "separator" });
      items.push({ label: o.mascotHidden?.() ? "Maskotu Göster" : "Maskotu Gizle", click: o.onMascotToggle });
    }
    if (o.onStop) items.push({ label: "Durdur", click: o.onStop });
    items.push({ type: "separator" });
    items.push({ label: "Çıkış", click: o.onQuit });
    return Menu.buildFromTemplate(items);
  };
  tray.setContextMenu(build());
  tray.on("click", o.onShow);
  return {
    tray,
    refresh: () => tray.setContextMenu(build()), // Linux: menü değişince yeniden ata
  };
}
