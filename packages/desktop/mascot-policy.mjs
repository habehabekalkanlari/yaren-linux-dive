// Maskot pencere politikası (saf, Electron'suz — bun test ile test edilir).
// Boyut varsayılanı 96x96; pencere maskot + balon/altyazı payıdır.

export const MASCOT_SIZES = [64, 96, 128, 160];
export const DEFAULT_MASCOT_SIZE = 96;
export const MIN_MASCOT_SIZE = 48;
export const MAX_MASCOT_SIZE = 192;
export const MASCOT_GAP = 24; // ekran kenarına boşluk

export const MASCOT_DEFAULTS = {
  enabled: true,
  hidden: false,
  size: DEFAULT_MASCOT_SIZE,
  sound: true,
  x: null, // null = varsayılan köşe (sağ-alt)
  y: null,
};

/** Kayıtlı ayarı güvenli biçimde normalize et (bozuk/eksik alanlar varsayılana döner). */
export function normalizeMascotSettings(raw) {
  const m = raw && typeof raw === "object" ? raw : {};
  const size = typeof m.size === "number" && Number.isFinite(m.size) ? Math.max(MIN_MASCOT_SIZE, Math.min(MAX_MASCOT_SIZE, Math.round(m.size))) : DEFAULT_MASCOT_SIZE;
  const x = typeof m.x === "number" && Number.isFinite(m.x) ? Math.round(m.x) : null;
  const y = typeof m.y === "number" && Number.isFinite(m.y) ? Math.round(m.y) : null;
  return {
    enabled: m.enabled !== false,
    hidden: m.hidden === true,
    size,
    sound: m.sound !== false,
    x,
    y,
  };
}

/** Pencere boyutu: maskot kutusu + üstte balon, altta altyazı için pay. */
export function windowSizeFor(size) {
  const s = Math.max(MIN_MASCOT_SIZE, Math.min(MAX_MASCOT_SIZE, Math.round(Number(size) || DEFAULT_MASCOT_SIZE)));
  return { width: Math.max(s + 64, 240), height: s + 84 };
}

/** Varsayılan konum: çalışma alanının sağ-alt köşesi (en az MASCOT_GAP boşlukla). */
export function initialPosition(workArea, win) {
  const margin = workArea.x + MASCOT_GAP;
  const top = workArea.y + MASCOT_GAP;
  const x = Math.round(Math.max(margin, workArea.x + workArea.width - win.width - MASCOT_GAP));
  const y = Math.round(Math.max(top, workArea.y + workArea.height - win.height - MASCOT_GAP));
  return { x, y };
}

/** Kaydedilmiş konum varsa onu çalışma alanına sığdır; yoksa varsayılan köşe. */
export function resolvePosition(saved, workArea, win) {
  const def = initialPosition(workArea, win);
  if (!saved || typeof saved.x !== "number" || typeof saved.y !== "number") return def;
  return {
    x: Math.round(Math.max(workArea.x, Math.min(workArea.x + workArea.width - win.width, saved.x))),
    y: Math.round(Math.max(workArea.y, Math.min(workArea.y + workArea.height - win.height, saved.y))),
  };
}

/** Sürükleme sonrası konum (pencere çalışma alanı dışına çıkmaz). */
export function clampPosition(pos, win, workArea) {
  return {
    x: Math.round(Math.max(workArea.x, Math.min(workArea.x + workArea.width - win.width, pos.x))),
    y: Math.round(Math.max(workArea.y, Math.min(workArea.y + workArea.height - win.height, pos.y))),
  };
}

/** Sağ tık menüsü "Boyut" için sıradaki boyut (döngü). */
export function nextSize(current) {
  const i = MASCOT_SIZES.indexOf(Number(current));
  return MASCOT_SIZES[(i + 1) % MASCOT_SIZES.length];
}

/** Sağ tık menüsü öğeleri (saf veri; Electron menüsüne çevrilir). */
export function mascotMenuItems(s) {
  const m = normalizeMascotSettings(s);
  return [
    { id: "hide", label: "Gizle" },
    { id: "show", label: "Göster" },
    { type: "separator" },
    { id: "size", label: `Boyut: ${m.size}px`, sizes: MASCOT_SIZES },
    { id: "sound", label: `Ses: ${m.sound ? "Açık" : "Kapalı"}` },
    { type: "separator" },
    { id: "stop", label: "Durdur" },
  ];
}

/** Çift tık = gizle; tray'den geri açılır. */
export function hiddenAfterDoubleClick() {
  return true;
}

/** Tray etiketi: maskot durumuna göre. */
export function trayMascotLabel(hidden) {
  return hidden ? "Maskotu Göster" : "Maskotu Gizle";
}
