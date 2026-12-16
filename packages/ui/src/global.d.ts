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
      // FAZ 3 maskot köprüsü (dar; işler ana süreçte)
      mascotHide(): void;
      mascotShow(): void;
      mascotMenu(): void;
      mascotMove(x: number, y: number): void;
      mascotSize(size: number): void;
      mascotSound(on: boolean): void;
      mascotStop(): void;
      mascotBounds(): void;
      onMascotBounds(cb: (b: { x: number; y: number; width: number; height: number } | null) => void): void;
      mascotDrawShow(): void;
    };
  }
}
