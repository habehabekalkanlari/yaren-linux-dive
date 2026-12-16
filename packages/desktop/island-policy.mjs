// Ada (Floating Island) pencere politikası — OverlayWindows.swift birebir ölçüleri.
// Saf fonksiyonlar (Electron'suz — bun test ile test edilir).
// Ölçüler dosyadaki gibidir: panelWidth 568, collapsedHeight 216, expandedHeight 368,
// görünür hap 240x40, alt boşluk 86, üst simetrik boşluk 90, edgePadding 10, bottomMargin 22,
// topMargin 10, centerSnap 18, verticalSnap 14, dragActivationThreshold 5.0, topEdgeFlip 96.

export const ISLAND = {
  panelWidth: 568,
  collapsedHeight: 216,
  expandedHeight: 368,
  collapsedVisualWidth: 240,
  collapsedVisualHeight: 40,
  collapsedBottomPadding: 86,
  collapsedTopHeadroom: 90, // 86 + 40 + 90 = 216 (simetrik şeffaf pay)
  edgePadding: 10,
  bottomMargin: 22,
  topMargin: 10,
  centerSnapThreshold: 18,
  verticalSnapThreshold: 14,
  dragActivationThreshold: 5.0,
  dragStripHeight: 62, // genişlemiş halde yalnızca üst 62 şerit sürükler
  topEdgeFlipThreshold: 96,
};
ISLAND.presets = ["bottomCenter", "topCenter"];

/** Pencere boyutu: çökmüş 568x216, genişlemiş (composer/settings) 568x368. */
export function islandWindowSize(expanded = false) {
  return { width: ISLAND.panelWidth, height: expanded ? ISLAND.expandedHeight : ISLAND.collapsedHeight };
}

/** Çökmüş panel içindeki görünür hap: 240x40, altta 86, üstte 90 şeffaf pay (y=90). */
export function visualRect(expanded = false) {
  if (expanded) return { x: 0, y: 0, width: ISLAND.panelWidth, height: ISLAND.expandedHeight };
  const x = Math.round((ISLAND.panelWidth - ISLAND.collapsedVisualWidth) / 2);
  const y = ISLAND.collapsedHeight - ISLAND.collapsedBottomPadding - ISLAND.collapsedVisualHeight;
  return { x, y, width: ISLAND.collapsedVisualWidth, height: ISLAND.collapsedVisualHeight };
}

/** Varsayılan preset: bottomCenter (maskot sağ alt köşede ayrı kalır). */
export function presetPosition(preset, workArea, expanded = false) {
  const { width, height } = islandWindowSize(expanded);
  const x = Math.round(workArea.x + (workArea.width - width) / 2);
  if (preset === "topCenter") return { x, y: Math.round(workArea.y + ISLAND.topMargin) };
  return { x, y: Math.round(workArea.y + workArea.height - height - ISLAND.bottomMargin) };
}

/**
 * Taşma kuralı (constrainFrameRect bypass — dosyadaki gerekçe): şeffaf üst/yan pay ekran kenarını
 * aşabilir; görünür hap ekranın içinde kalır (hap üst kenara kadar gidebilir).
 */
export function clampIslandPosition(pos, workArea, expanded = false) {
  const { width, height } = islandWindowSize(expanded);
  let minX, maxX, minY, maxY;
  if (expanded) {
    minX = workArea.x + ISLAND.edgePadding;
    maxX = workArea.x + workArea.width - width - ISLAND.edgePadding;
    minY = workArea.y;
    maxY = workArea.y + workArea.height - height;
  } else {
    const v = visualRect(false); // {x:164, y:90, w:240, h:40}
    minX = workArea.x - v.x;
    maxX = workArea.x + workArea.width - v.x - v.width;
    minY = workArea.y - v.y; // hap üstü ekranın üstüne yapışabilir
    maxY = workArea.y + workArea.height - v.y - v.height;
  }
  return {
    x: Math.round(Math.min(maxX, Math.max(minX, pos.x))),
    y: Math.round(Math.min(maxY, Math.max(minY, pos.y))),
  };
}

/** Merkez manyetik snap: ham X, ekran merkez X ile 18 içindeyse merkeze yapışır. */
export function snapCenterX(rawX, workArea) {
  const target = Math.round(workArea.x + (workArea.width - ISLAND.panelWidth) / 2);
  const snapped = Math.abs(rawX - target) <= ISLAND.centerSnapThreshold;
  return { x: snapped ? target : Math.round(rawX), snapped };
}

/** Dikey snap: topCenter/bottomCenter presetine ya da dikey merkeze 14 içindeyse yapışır. */
export function snapVertical(rawY, workArea, expanded = false) {
  const { height } = islandWindowSize(expanded);
  const top = presetPosition("topCenter", workArea, expanded).y;
  const bottom = presetPosition("bottomCenter", workArea, expanded).y;
  const mid = Math.round(workArea.y + (workArea.height - height) / 2);
  for (const target of [top, bottom, mid]) {
    if (Math.abs(rawY - target) <= ISLAND.verticalSnapThreshold) return { y: target, snapped: true };
  }
  return { y: Math.round(rawY), snapped: false };
}

/** Sürükleme başlayabilir mi? Çökmüşte her yer; genişlemişte yalnız üst 62 şerit; onay beklerken YOK. */
export function canStartDrag({ expanded = false, localY = 0, pendingConfirmation = false } = {}) {
  if (pendingConfirmation) return false;
  if (!expanded) return true;
  return localY <= ISLAND.dragStripHeight;
}

/** 5.0 eşik geçilmeden sürükleme başlamaz; geçilince basılı kontrolün tıklaması iptal edilir. */
export function dragThresholdExceeded(dx, dy) {
  return Math.hypot(dx, dy) >= ISLAND.dragActivationThreshold;
}

/** Esc: sürüklemeyi iptal eder ve başlangıç konumuna geri döner. */
export function escapeDragPosition(startPos) {
  return { x: startPos.x, y: startPos.y };
}

/** Üst kenar eşiği (96): üst kenara yakınsa çiçeklenme (bloom) yönü aşağı çevrilir. */
export function nearTopEdge(panelY, workArea) {
  return panelY - workArea.y < ISLAND.topEdgeFlipThreshold;
}
export function bloomDirection(panelY, workArea) {
  return nearTopEdge(panelY, workArea) ? "below" : "above";
}

/** Odak: yalnızca composer açıkken klavye odağı; ana pencere olmaz; kapanınca önceki uygulamaya döner. */
export function islandFocusPolicy(mode) {
  const composer = mode === "composer";
  return { allowKeyFocus: composer, canBecomeMain: false, restorePreviousOnClose: true };
}

/** Panel genişleme/çökme sonrası çapa: bottomCenter'da alt sabit (yukarı büyür), topCenter'da üst sabit. */
export function expandPositionAnchor(pos, preset, workArea, expanded) {
  const { height } = islandWindowSize(expanded);
  if (preset === "topCenter") return { x: pos.x, y: Math.round(workArea.y + ISLAND.topMargin) };
  return { x: pos.x, y: Math.round(workArea.y + workArea.height - height - ISLAND.bottomMargin) };
}
