/**
 * "Kapat'a bas", "Butonu bul" gibi ekrandaki bir öğeyi bulup tıklamayı gerektiren komutlar.
 * Deterministik sezgi: böyle bir istekte ajan önce ekran görüntüsü alır (koordinat istemez).
 * Koordinat zaten verilmişse (ör. "100,200'e tıkla") ekran görüntüsü gerekmez.
 */
const UI_INTENT: RegExp[] = [
  /\b(bas|basar|basın|basınız)\b/i,
  /tıkla/i,
  /(^|[\s'’])bul(ur|un|up|amadı)?([\s.,!?]|$)/i,
  /düğme/i,
  /buton/i,
  /(^|[\s'’])aç([\s.,!?]|$)/i,
  /(^|[\s'’])kapat([\s.,!?]|$)/i,
  /(^|[\s'’])(seç|gönder)([\s.,!?]|$)/i,
];

export function needsScreenFor(text: string): boolean {
  const t = text.trim();
  if (!t || t.startsWith("/")) return false;
  return UI_INTENT.some((re) => re.test(t));
}

/** Metinde açık koordinat var mı? "100, 200" / "(100;200)" gibi. */
export function hasExplicitCoords(text: string): boolean {
  return /\(?\s*\d{1,4}\s*[,;]\s*\d{1,4}\s*\)?/.test(text);
}
