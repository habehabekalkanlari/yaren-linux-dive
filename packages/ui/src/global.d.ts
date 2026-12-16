export {};

/** Electron preload köprüsü (packages/desktop/preload.cjs). Tarayıcıda tanımsız. */
declare global {
  interface Window {
    yaren?: {
      isElectron: true;
      showWorkspace(): void;
      hideHud(): void;
      setHotkey(accel: string): void;
      onHotkeyStatus(cb: (s: { accel: string; ok: boolean; via: string }) => void): () => void;
      // FAZ 3 maskot köprüsü (dar; işler ana süreçte)
      mascotHide(): void;
      mascotShow(): void;
      mascotMenu(): void;
      mascotMove(x: number, y: number): void;
      mascotSize(size: number): void;
      mascotSound(on: boolean): void;
      mascotStop(): void;
      mascotBounds(): void;
      onMascotBounds(cb: (b: { x: number; y: number; width: number; height: number } | null) => void): () => void;
      mascotDrawShow(): void;
      // Ada (Floating Island) köprüsü
      islandComposer(open: boolean): void;
      islandOpenSettings(): void;
      islandDragStart(localY: number): void;
      islandDragMove(x: number, y: number, dx: number, dy: number): void;
      islandDragEnd(): void;
      islandDragCancel(): void;
      islandPreset(preset: string): void;
      islandBounds(): void;
      onIslandBounds(cb: (b: { x: number; y: number; width: number; height: number; expanded: boolean } | null) => void): () => void;
      onIslandMode(cb: (m: { expanded: boolean }) => void): () => void;
    };
  }
}
