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
      // Ada (Floating Island) köprüsü
      islandComposer(open: boolean): void;
      islandOpenSettings(): void;
      islandKeepVisible(): void;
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
