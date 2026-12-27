/**
 * Sky Dive — kare karşılaştırma ve değişen bölge seçimi.
 * Saf fonksiyonlar: görüntü kodlama/çözme yapmaz, ham piksel üzerinde çalışır.
 */

export type Rect = { x: number; y: number; w: number; h: number };

export type RawFrame = {
  width: number;
  height: number;
  /** RGB / RGBA / gri ham piksel (satır satır, sıkıştırmasız). */
  data: Uint8Array;
  channels?: 1 | 2 | 3 | 4;
};

export const BLOCK_SIZE = 64;
/** Değişen bölgenin (bbox) ekrana oranı bunu AŞARSA tam ekran gönderilir. */
export const FULL_SCREEN_RATIO = 0.6;
/** Kanal farkı bu değere eşit ya da küçükse yok sayılır (sıkıştırma gürültüsü). */
export const CHANNEL_TOLERANCE = 24;
/** Blok, piksellerinin bu oranından FAZLASI toleransı aşarsa değişmiş sayılır (%2). */
export const BLOCK_CHANGED_RATIO = 0.02;

export type CompareOptions = {
  blockSize?: number;
  /** Kanal başına izin verilen fark (varsayılan 24). */
  tolerance?: number;
  /** Blok değişmiş sayılması için gereken en az değişen piksel oranı (varsayılan 0.02). */
  blockChangedRatio?: number;
};

export type FrameDiff =
  | { changed: false; changedBlocks: 0; totalBlocks: number }
  | { changed: true; bbox: Rect; changedBlocks: number; totalBlocks: number; ratio: number };

export type FrameDecision =
  | { kind: "none" }
  | { kind: "full"; reason: "first" | "large"; rect: Rect }
  | { kind: "region"; rect: Rect; ratio: number };

function colorChannels(f: RawFrame): number {
  const ch = f.channels ?? 3;
  return ch === 1 ? 1 : 3;
}

/**
 * İki ham kareyi bloklara (varsayılan 64x64) bölüp değişen blokların
 * bounding box'ını çıkarır. Bbox blok sınırlarına hizalıdır ve kenarda
 * görüntü boyutuyla kırpılır.
 */
export function compareFrames(prev: RawFrame, next: RawFrame, opts: CompareOptions = {}): FrameDiff {
  const blockSize = Math.max(1, Math.floor(opts.blockSize ?? BLOCK_SIZE));
  const tolerance = Math.max(0, Number(opts.tolerance ?? CHANNEL_TOLERANCE));
  const blockChangedRatio = Math.max(0, Number(opts.blockChangedRatio ?? BLOCK_CHANGED_RATIO));
  const cols = Math.ceil(next.width / blockSize);
  const rows = Math.ceil(next.height / blockSize);
  const totalBlocks = cols * rows;

  if (prev.width !== next.width || prev.height !== next.height) {
    return {
      changed: true,
      bbox: { x: 0, y: 0, w: next.width, h: next.height },
      changedBlocks: totalBlocks,
      totalBlocks,
      ratio: 1,
    };
  }

  const ch = next.channels ?? 3;
  const prevCh = prev.channels ?? 3;
  if (ch !== prevCh || prev.data.length !== next.data.length) {
    return {
      changed: true,
      bbox: { x: 0, y: 0, w: next.width, h: next.height },
      changedBlocks: totalBlocks,
      totalBlocks,
      ratio: 1,
    };
  }

  const cmpCh = colorChannels(next);
  let changedBlocks = 0;
  let minCol = cols;
  let minRow = rows;
  let maxCol = -1;
  let maxRow = -1;

  for (let row = 0; row < rows; row++) {
    const y0 = row * blockSize;
    const y1 = Math.min(next.height, y0 + blockSize);
    for (let col = 0; col < cols; col++) {
      const x0 = col * blockSize;
      const x1 = Math.min(next.width, x0 + blockSize);
      const blockPixels = (x1 - x0) * (y1 - y0);
      let changedPixels = 0;
      for (let y = y0; y < y1; y++) {
        let i = (y * next.width + x0) * ch;
        for (let x = x0; x < x1; x++) {
          for (let k = 0; k < cmpCh; k++) {
            if (Math.abs(prev.data[i + k]! - next.data[i + k]!) > tolerance) {
              changedPixels++;
              break;
            }
          }
          i += ch;
        }
      }
      // Blok ancak piksellerinin %2'sinden fazlası toleransı aşarsa değişmiş sayılır.
      const changed = blockPixels > 0 && changedPixels / blockPixels > blockChangedRatio;
      if (changed) {
        changedBlocks++;
        if (col < minCol) minCol = col;
        if (col > maxCol) maxCol = col;
        if (row < minRow) minRow = row;
        if (row > maxRow) maxRow = row;
      }
    }
  }

  if (changedBlocks === 0) return { changed: false, changedBlocks: 0, totalBlocks };

  const bx = minCol * blockSize;
  const by = minRow * blockSize;
  const bbox: Rect = {
    x: bx,
    y: by,
    w: Math.min(next.width, (maxCol + 1) * blockSize) - bx,
    h: Math.min(next.height, (maxRow + 1) * blockSize) - by,
  };
  return {
    changed: true,
    bbox,
    changedBlocks,
    totalBlocks,
    ratio: (bbox.w * bbox.h) / (next.width * next.height),
  };
}

/**
 * Gönderilecek kare kararı:
 * - ilk kare (prev yok) → tam ekran
 * - değişim yok → none
 * - değişen bölge ekranın %60'ından büyükse → tam ekran ("large")
 * - aksi halde → sadece bbox bölgesi
 */
export function decideFrame(
  prev: RawFrame | null,
  next: RawFrame,
  opts: CompareOptions & { fullRatio?: number } = {},
): FrameDecision {
  const full: Rect = { x: 0, y: 0, w: next.width, h: next.height };
  if (!prev) return { kind: "full", reason: "first", rect: full };
  const diff = compareFrames(prev, next, opts);
  if (!diff.changed) return { kind: "none" };
  const fullRatio = opts.fullRatio ?? FULL_SCREEN_RATIO;
  if (diff.ratio > fullRatio) return { kind: "full", reason: "large", rect: full };
  return { kind: "region", rect: diff.bbox, ratio: diff.ratio };
}

/** Kırpılmış görüntüdeki noktayı tam ekran görüntü pikseline çevirir (bölge ofseti eklenir). */
export function cropPointToFull(p: { x: number; y: number }, region?: Rect | null): { x: number; y: number } {
  return { x: p.x + (region?.x ?? 0), y: p.y + (region?.y ?? 0) };
}
