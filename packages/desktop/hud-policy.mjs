// HUD ↔ ana pencere politikası (saf, Electron'suz — bun test ile test edilir).
//  - HUD açılınca ana pencere SAKLANIR (tray'de kalır).
//  - HUD kapanınca ana pencere SADECE kullanıcı HUD'ı açmadan önce oradaysa (görünür + odakta) geri gelir.
//  - Başka programdan açıldıysa Yaren o programın üstüne atlamaz.
//  - "Workspace'e Geç" her zaman ana pencereyi açar (kullanıcının açık isteği).

/** @param {{visible: boolean, focused: boolean, minimized: boolean} | null} main */
export function onHudShow(main) {
  if (!main || !main.visible) return { hideMain: false, restoreLater: false };
  return { hideMain: true, restoreLater: main.focused && !main.minimized };
}

/** @param {boolean} restoreLater @param {"toggle"|"esc"|"blur"|"workspace"} reason */
export function onHudHide(restoreLater, reason) {
  if (reason === "workspace") return { showMain: true, focusMain: true };
  return { showMain: restoreLater, focusMain: restoreLater };
}
