export {};

/** Electron preload köprüsü (packages/desktop/preload.cjs). Tarayıcıda tanımsız. */
declare global {
  interface Window {
    yaren?: {
      isElectron: true;
      showWorkspace(): void;
      hideHud(): void;
      setHotkey(accel: string): void;
      onHotkeyStatus(cb: (s: { accel: string; ok: boolean; via: string }) => void): void;
    };
  }
}
