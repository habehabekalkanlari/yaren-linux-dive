// Guide overlay politikası — saf fonksiyonlar (Electron'suz, bun test ile test edilir).
// Overlay ayrı şeffaf pencerededir; tıklamaları engellemez (click-through), kendiliğinden kapanır.

export const GUIDE_OVERLAY_TITLE = "Yaren Guide Overlay";
export const GUIDE_OVERLAY_TTL_MS = 5000;
export const GUIDE_OVERLAY_PADDING = 0; // çerçeve yalnızca öğe boyutunda
export const GUIDE_CALLOUT_MAX_WIDTH = 240;

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

/**
 * Overlay gösterilmeli mi? Bulunamadıysa, tooBroad ise (ekranın %40'ından büyük)
 * veya geçersiz dikdörtgense overlay çizilmez.
 */
export function shouldShowGuideOverlay(target) {
  if (!target || typeof target !== "object") return false;
  if (target.found === false || target.tooBroad === true || target.noCoords === true) return false;
  const nums = [target.x, target.y, target.width, target.height];
  if (!nums.every((n) => typeof n === "number" && Number.isFinite(n))) return false;
  return target.width > 0 && target.height > 0;
}

/** Ekran koordinatındaki hedefi overlay penceresinin yerel koordinatına çevirir (çerçeve = öğe boyutu). */
export function guideOverlayLocalRect(target, display = { x: 0, y: 0, width: 1920, height: 1080 }, padding = GUIDE_OVERLAY_PADDING) {
  const dw = Math.max(1, Number(display.width) || 0);
  const dh = Math.max(1, Number(display.height) || 0);
  const rawX = (Number(target?.x) || 0) - (Number(display.x) || 0) - padding;
  const rawY = (Number(target?.y) || 0) - (Number(display.y) || 0) - padding;
  const rawW = (Number(target?.width) || 0) + padding * 2;
  const rawH = (Number(target?.height) || 0) + padding * 2;
  const x = clamp(Math.round(rawX), 0, Math.max(0, dw - 1));
  const y = clamp(Math.round(rawY), 0, Math.max(0, dh - 1));
  const width = Math.max(2, Math.min(Math.round(rawW), dw - x));
  const height = Math.max(2, Math.min(Math.round(rawH), dh - y));
  return { x, y, width, height };
}

/** Çağrı (ok + etiket) kutusu: öğenin YANINDA durur (sağ → sol → üst → alt), ekranı kaplamaz. */
export function guideCalloutPlacement(localRect, display = { width: 1920, height: 1080 }) {
  const dw = Math.max(1, Number(display.width) || 0);
  const dh = Math.max(1, Number(display.height) || 0);
  const gap = 12;
  const rightSpace = dw - (localRect.x + localRect.width);
  const leftSpace = localRect.x;
  const top = clamp(Math.round(localRect.y + localRect.height / 2 - 16), 6, Math.max(6, dh - 40));
  const centerX = clamp(Math.round(localRect.x + localRect.width / 2), 110, Math.max(110, dw - 110));
  if (rightSpace >= 150) {
    return {
      side: "right",
      left: localRect.x + localRect.width + gap,
      top,
      transform: "none",
      maxWidth: Math.min(GUIDE_CALLOUT_MAX_WIDTH, Math.max(80, rightSpace - gap - 4)),
    };
  }
  if (leftSpace >= 150) {
    return {
      side: "left",
      left: localRect.x - gap,
      top,
      transform: "translateX(-100%)",
      maxWidth: Math.min(GUIDE_CALLOUT_MAX_WIDTH, Math.max(80, leftSpace - gap - 4)),
    };
  }
  if (localRect.y >= 60) {
    return {
      side: "above",
      left: centerX,
      top: localRect.y - gap,
      transform: "translate(-50%,-100%)",
      maxWidth: GUIDE_CALLOUT_MAX_WIDTH,
    };
  }
  return {
    side: "below",
    left: centerX,
    top: localRect.y + localRect.height + gap,
    transform: "translateX(-50%)",
    maxWidth: GUIDE_CALLOUT_MAX_WIDTH,
  };
}

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Overlay penceresinin HTML'i (şeffaf zemin, yalnızca öğe boyutunda çerçeve, yanında küçük etiket, Esc dinleyici). */
export function buildGuideOverlayHtml(target, localRect, display = { width: 1920, height: 1080 }) {
  const label = escapeHtml(String(target?.name || target?.role || "Öğe").trim().slice(0, 80));
  const callout = guideCalloutPlacement(localRect, display);
  const boxStyle = `left:${localRect.x}px;top:${localRect.y}px;width:${localRect.width}px;height:${localRect.height}px`;
  const calloutStyle = `left:${callout.left}px;top:${callout.top}px;transform:${callout.transform};max-width:${callout.maxWidth}px`;
  return `<!doctype html>
<html lang="tr"><head><meta charset="utf-8"><style>
  html,body{margin:0;padding:0;width:100%;height:100%;background:transparent;overflow:hidden;pointer-events:none;}
  *{box-sizing:border-box;pointer-events:none;}
  .guide-box{position:absolute;border:4px solid #ff5c7a;border-radius:10px;
    background:rgba(255,92,122,.10);box-shadow:0 0 0 2px rgba(255,255,255,.75),0 0 24px 6px rgba(255,92,122,.65);
    animation:guide-pulse 1.1s ease-in-out infinite alternate;}
  .guide-callout{position:absolute;display:flex;align-items:center;gap:6px;
    padding:7px 13px;border-radius:999px;background:#17171c;color:#fff;border:2px solid #ff5c7a;
    font:600 14px/1.2 Inter,system-ui,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
    box-shadow:0 8px 24px rgba(0,0,0,.45);}
  .guide-callout .arrow{position:absolute;width:0;height:0;flex:none;}
  .guide-callout.right .arrow{left:-11px;top:50%;margin-top:-9px;border-top:9px solid transparent;border-bottom:9px solid transparent;border-right:11px solid #ff5c7a;}
  .guide-callout.left .arrow{right:-11px;top:50%;margin-top:-9px;border-top:9px solid transparent;border-bottom:9px solid transparent;border-left:11px solid #ff5c7a;}
  .guide-callout.above .arrow{left:50%;margin-left:-9px;bottom:-11px;border-left:9px solid transparent;border-right:9px solid transparent;border-top:11px solid #ff5c7a;}
  .guide-callout.below .arrow{left:50%;margin-left:-9px;top:-11px;border-left:9px solid transparent;border-right:9px solid transparent;border-bottom:11px solid #ff5c7a;}
  @keyframes guide-pulse{from{box-shadow:0 0 0 2px rgba(255,255,255,.7),0 0 14px 3px rgba(255,92,122,.5);}
    to{box-shadow:0 0 0 2px rgba(255,255,255,.95),0 0 30px 9px rgba(255,92,122,.8);}}
</style></head><body>
  <div class="guide-box" data-guide-box style="${boxStyle}"></div>
  <div class="guide-callout ${callout.side}" data-guide-callout data-guide-side="${callout.side}" style="${calloutStyle}">
    <span>${label}</span><span class="arrow"></span>
  </div>
  <script>
    window.addEventListener("keydown", function (e) { if (e.key === "Escape") document.documentElement.dataset.guideEscape = "1"; });
  </script>
</body></html>`;
}

/** data: URL'ye güvenle koymak için. */
export function buildGuideOverlayDataUrl(target, localRect, display) {
  return "data:text/html;charset=utf-8," + encodeURIComponent(buildGuideOverlayHtml(target, localRect, display));
}
