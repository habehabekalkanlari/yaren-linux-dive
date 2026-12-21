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

/**
 * Guide (ekrandaki öğeyi göster) niyeti: "Close Tab nerede", "Close Tab nerede abi",
 * "Yeni sohbet'i göster" gibi ekrandaki bir öğeyi soran cümleler.
 * "nerede" geçen her cümleyi tetiklemez: hedef ekran/arayüz öğesine benzemiyorsa
 * (ör. "ev nerede") null döner.
 */
const GUIDE_UI_TARGET_RE =
  /\b(button|buton|dugme|düğme|tab|sekme|menu|menü|link|baglanti|bağlantı|ayar|settings|sohbet|chat|gonder|gönder|kapat|kaydet|ekle|arama|ara|mesaj|profil|hesap|dosya|klasor|klasör|pencere|panel|cekmece|çekmece|ada|hud|workspace|bildirim|takvim|gecmis|geçmiş|sabitli|proje|model|saglayici|sağlayıcı|kalkan|shield|mikrofon|ses|durdur|duraklat|onayla|reddet|iptal|kaldir|kaldır|simge|ikon|icon|kutu|alan|baslik|başlık|satir|satır|liste|oge|öğe|secenek|seçenek|form|girdi|input|cikis|çıkış|giris|giriş|oturum|kullanici|kullanıcı|dive)\b/iu;

function cleanGuideObject(raw: string): string {
  return raw
    .replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, "")
    .replace(/['’][\p{L}]+$/u, "") // "Close Tab'ı" → "Close Tab"
    .replace(/\s+/g, " ")
    .trim();
}

export function extractGuideQuery(text: string): string | null {
  const t = String(text ?? "").replace(/[’‘]/g, "'").trim();
  if (!t || t.startsWith("/")) return null;

  // 1) "<öğe> nerede [abi]?"
  const where = /^(.+?)\s+nerede(?:\s+(?:abi|be|ya|acaba|peki|canım))?[\s?!.…]*$/iu.exec(t);
  if (where) {
    const q = cleanGuideObject(where[1]);
    if (!q || q.length > 80) return null;
    const quoted = /["'“”‘’`]/.test(where[1]) || /\bekranda(?:ki)?\b/iu.test(t);
    if (!quoted && !GUIDE_UI_TARGET_RE.test(q)) return null;
    return q;
  }

  // 2) "(bana/ekranda) <öğe>'i göster [abi]" veya "<öğe>'i işaret et"
  const show = /^(?:bana\s+|ekranda(?:ki)?\s+|şunu\s+)?(.+?)(?:'[\p{L}]+)?\s+(?:göster(?:ir\s+misin)?|göster|işaret\s+et)(?:\s+(?:abi|be|ya|acaba|peki|canım))?[\s?!.…]*$/iu.exec(t);
  if (show) {
    const q = cleanGuideObject(show[1]);
    if (!q || q.length > 80) return null;
    if (/^(resim|fotoğraf|fotograf|video|film|harita|hava|saat|tarih)$/iu.test(q)) return null;
    return q;
  }
  return null;
}

export function isGuideLookupIntent(text: string): boolean {
  return extractGuideQuery(text) !== null;
}

/**
 * press_element niyeti: "Yeni sohbet'e bas", "Yenile düğmesine bas", "Ayarlar'ı aç",
 * "Close Tab'a tıkla". "X nerede" SADECE Guide kalır; burada null döner.
 */
const PRESS_WIDGET_RE =
  "(?:düğmesine|düğmeye|düğmesini|düğmeyi|butonuna|butona|butonunu|butonu|tuşuna|tuşa|tuşunu|tuşu|linkine|linke|bağlantısına|bağlantıya|sekmesine|sekmeye|öğesine|öğeye)";
const PRESS_VERB_RE =
  "(?:bas(?:ar\\s+mısın|abilir\\s+misin)?|tıkla(?:r\\s+mısın|yabilir\\s+misin)?|aç(?:ar\\s+mısın|abilir\\s+misin)?)";
const PRESS_TAIL_RE = "(?:\\s+(?:abi|be|ya|acaba|peki|canım|lütfen))*[\\s?!.…]*";
const PRESS_WIDGET_PATTERN = new RegExp(`^(?:bana\\s+|şu\\s+|şuna\\s+)?(.+?)\\s+${PRESS_WIDGET_RE}\\s+${PRESS_VERB_RE}${PRESS_TAIL_RE}$`, "iu");
const PRESS_APOSTROPHE_PATTERN = new RegExp(`^(.+?)'[\\p{L}]+\\s+${PRESS_VERB_RE}${PRESS_TAIL_RE}$`, "iu");

export function extractPressQuery(text: string): string | null {
  const t = String(text ?? "").replace(/[’‘]/g, "'").trim();
  if (!t || t.startsWith("/")) return null;
  const m = PRESS_WIDGET_PATTERN.exec(t) ?? PRESS_APOSTROPHE_PATTERN.exec(t);
  if (!m) return null;
  const q = cleanGuideObject(m[1]);
  if (!q || q.length > 80) return null;
  return q;
}

export function isPressIntent(text: string): boolean {
  return extractPressQuery(text) !== null;
}
