/**
 * "Kapat'a bas", "Butonu bul" gibi ekrandaki bir öğeyi bulup tıklamayı gerektiren komutlar.
 * Deterministik sezgi: böyle bir istekte ajan önce ekran görüntüsü alır (koordinat istemez).
 * Koordinat zaten verilmişse (ör. "100,200'e tıkla") ekran görüntüsü gerekmez.
 */
import type { TaskStep } from "./task";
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

/* ---------------- type_element: ekrandaki alana yazma niyeti ---------------- */

export type TypeIntent = { query: string; text: string; enter: boolean };

/** Alan adı ekleri: "arama kutusuna", "notlar alanına", "girdisine" ... */
const TYPE_FIELD_NOUN_TRAIL_RE =
  /\s*(?:kutusu(?:na|nu|nun)?|kutusundaki|alan(?:ı|i)?(?:na|nı|ni)?|girdisi(?:ne|ni)?|input(?:u|una|unu)?|çubuğu(?:na|nu)?|satırı(?:na|nı)?)$/iu;

/** Alan hedefi gibi görünen ifade mi? "Message Yaren'e", "Arama kutusuna", "Notlar alanına"... */
function isFieldTargetPhrase(raw: string): boolean {
  const t = String(raw ?? "").trim();
  if (!t) return false;
  if (/'[\p{L}]+$/u.test(t)) return true;
  return TYPE_FIELD_NOUN_TRAIL_RE.test(t);
}

function cleanTypeTarget(raw: string): string {
  let t = cleanGuideObject(raw);
  const stripped = t.replace(TYPE_FIELD_NOUN_TRAIL_RE, "").trim();
  if (stripped) t = stripped;
  return t;
}

function cleanTypeText(raw: string): string {
  let t = String(raw ?? "").trim();
  if (t.length >= 2) {
    const pairs: [string, string][] = [
      ["'", "'"],
      ['"', '"'],
      ["“", "”"],
      ["‘", "’"],
      ["`", "`"],
    ];
    for (const [l, r] of pairs) {
      if (t.startsWith(l) && t.endsWith(r)) {
        t = t.slice(1, -1).trim();
        break;
      }
    }
  }
  return t;
}

/** "yaz ve enter'a bas" → yazma niyetinden ayrılır; Enter yalnızca açıkça istenirse true olur. */
const TYPE_ENTER_SUFFIX_RE =
  /\s+(?:,\s*)?(?:ve\s+)?enter(?:\s*'?\s*[ae])?(?:\s+(?:tuşuna|tuşu|düğmesine|düğmeye))?\s*(?:bas(?:ar\s+mısın|abilir\s+misin)?)?(?:\s+(?:abi|be|ya|acaba|lütfen))*[\s?!.…]*$/iu;

const TYPE_COLON_RE =
  /^(?:bana\s+|ekranda(?:ki)?\s+)?(.+?)\s+(?:şunu\s+|bunu\s+|şu\s+metni\s+|şu\s+metin(?:i)?\s+)?yaz\s*:\s*([\s\S]+)$/iu;

const TYPE_FIELD_END =
  "(?:'[\\p{L}]+|(?:kutusu(?:na|nu|nun)?|kutusundaki|alan(?:ı|i)?(?:na|nı|ni)?|girdisi(?:ne|ni)?|input(?:u|una|unu)?|çubuğu(?:na|nu)?|satırı(?:na|nı)?))";

const TYPE_NONCOLON_RE = new RegExp(
  `^(?:bana\\s+|ekranda(?:ki)?\\s+)?(.+?${TYPE_FIELD_END})\\s+([\\s\\S]+?)\\s+yaz(?:ıver)?(?:\\s+(?:abi|be|ya|acaba|lütfen))*[\\s?!.…]*$`,
  "iu",
);

/**
 * type_element niyeti:
 *  - "Arama kutusuna kediler yaz" / "Notlar alanına merhaba dünya yaz"
 *  - "Message Yaren'e şunu yaz: merhaba" / "Arama alanına yaz: kediler"
 *  - "... yaz ve enter'a bas" → enter:true (aksi halde asla Enter yok)
 * "X'e bas" press_element, "X nerede" Guide olarak kalır; burada null döner.
 */
export function extractTypeIntent(text: string): TypeIntent | null {
  let t = String(text ?? "").replace(/[’‘]/g, "'").trim();
  if (!t || t.startsWith("/")) return null;
  let enter = false;
  const withoutEnter = t.replace(TYPE_ENTER_SUFFIX_RE, "").trim();
  if (withoutEnter !== t) {
    enter = true;
    t = withoutEnter;
  }
  if (!t) return null;

  const colon = TYPE_COLON_RE.exec(t);
  if (colon) {
    const rawTarget = colon[1].trim();
    if (!isFieldTargetPhrase(rawTarget)) return null;
    const query = cleanTypeTarget(rawTarget);
    const value = cleanTypeText(colon[2]);
    if (!query || !value) return null;
    return { query: query.slice(0, 200), text: value.slice(0, 5000), enter };
  }

  const m = TYPE_NONCOLON_RE.exec(t);
  if (!m) return null;
  const rawTarget = m[1].trim();
  if (!isFieldTargetPhrase(rawTarget)) return null;
  const query = cleanTypeTarget(rawTarget);
  const value = cleanTypeText(m[2]);
  if (!query || !value) return null;
  return { query: query.slice(0, 200), text: value.slice(0, 5000), enter };
}

export function isTypeIntent(text: string): boolean {
  return extractTypeIntent(text) !== null;
}

/* ---------------- read_element / read_window: ekrandan okuma niyeti ---------------- */

export type ReadWindowIntent = { title: string | null };

const READ_TAIL_RE = "(?:\\s+(?:abi|be|ya|acaba|peki|canım|lütfen))*[\\s?!.…]*";
const READ_FIELD_NOUN_TRAIL_RE =
  /\s*(?:alan(?:ı|i)?(?:nı|ni|nın|nin|nda|nde|ndan|nden|na|ne)?|kutusu(?:nu|nun|nda|nde|na|ne)?|girdisi(?:ni|nin|nde|ne)?|input(?:u|unu|unun|unda|a)?|çubuğu(?:nu|nun|nda|na)?|satırı(?:nı|nın|nda|na)?)$/iu;

const READ_OPEN_RE = "(?:oku(?:r\\s+musun|yabilir\\s+misin)?|ne\\s+(?:yazıyor|var|diyor))";

/**
 * read_window niyeti: "ekranda ne yazıyor", "bu pencereyi oku", "aktif pencereyi oku",
 * "Ayarlar penceresini oku". Başlık yoksa title null (aktif/öndeki pencere).
 */
export function extractReadWindowIntent(text: string): ReadWindowIntent | null {
  const t = String(text ?? "").replace(/[’‘]/g, "'").trim();
  if (!t || t.startsWith("/")) return null;
  if (new RegExp(`^(?:bana\\s+)?(?:ekranda\\s+ne\\s+(?:yazıyor|var)|ekranı\\s+oku(?:r\\s+musun|yabilir\\s+misin)?)${READ_TAIL_RE}$`, "iu").test(t)) {
    return { title: null };
  }
  if (new RegExp(`^(?:bana\\s+)?(?:bu\\s+|şu\\s+|aktif\\s+|öndeki\\s+)?pencere(?:yi|de|nin|sini)?\\s+${READ_OPEN_RE}${READ_TAIL_RE}$`, "iu").test(t)) {
    return { title: null };
  }
  const m = new RegExp(`^(?:bana\\s+)?(.+?)\\s+pencere(?:sini|sinde|si)?\\s+${READ_OPEN_RE}${READ_TAIL_RE}$`, "iu").exec(t);
  if (m) {
    const title = cleanGuideObject(m[1]).slice(0, 200);
    if (!title || /^(bu|şu|aktif|öndeki)$/iu.test(title)) return { title: null };
    return { title };
  }
  return null;
}

export function isReadWindowIntent(text: string): boolean {
  return extractReadWindowIntent(text) !== null;
}

/**
 * read_element niyeti: "Deneme alanını oku", "Deneme'de ne yazıyor",
 * "Arama kutusunda ne yazıyor". Pencere cümleleri burada null döner.
 */
export function extractReadElementIntent(text: string): string | null {
  const t = String(text ?? "").replace(/[’‘]/g, "'").trim();
  if (!t || t.startsWith("/")) return null;
  if (extractReadWindowIntent(t)) return null;
  const rx = new RegExp(
    `^(?:bana\\s+|ekranda(?:ki)?\\s+)?(.+?)\\s+(?:oku(?:r\\s+musun|yabilir\\s+misin)?|ne\\s+yazıyor|ne\\s+diyor)${READ_TAIL_RE}$`,
    "iu",
  );
  const m = rx.exec(t);
  if (!m) return null;
  let q = cleanGuideObject(m[1]);
  q = q.replace(READ_FIELD_NOUN_TRAIL_RE, "").trim();
  q = cleanGuideObject(q);
  if (!q || q.length > 80) return null;
  if (/^(ekran|bu|şu|pencere)$/iu.test(q)) return null;
  return q;
}

export function isReadElementIntent(text: string): boolean {
  return extractReadElementIntent(text) !== null;
}

/* ---------------- run_task: birleşik cümle → sıralı adım zinciri ---------------- */

export type TaskIntent = { steps: TaskStep[] };

function parseSingleTaskStep(raw: string): TaskStep | null {
  const t = raw.trim();
  if (!t) return null;
  const rw = extractReadWindowIntent(t);
  if (rw) return rw.title ? { action: "read_window", title: rw.title } : { action: "read_window" };
  const re = extractReadElementIntent(t);
  if (re) return { action: "read_element", query: re };
  const g = extractGuideQuery(t);
  if (g) return { action: "guide_element", query: g };
  const p = extractPressQuery(t);
  if (p) return { action: "press_element", query: p };
  const ty = extractTypeIntent(t);
  if (ty) return { action: "type_element", query: ty.query, text: ty.text, ...(ty.enter ? { enter: true } : {}) };
  return null;
}

/**
 * "Arama kutusuna kediler yaz ve enter'a bas", "Deneme alanına kediler yaz ve
 * Yenile düğmesine bas" gibi birleşik cümleleri sıralı görev zincirine çevirir.
 * Tek adımlık cümlelerde null döner; onlar eskisi gibi tek araçta kalır.
 * Her parça guide_element / press_element / type_element'ten biri olmalıdır.
 */
export function extractTaskIntent(text: string): TaskIntent | null {
  const raw = String(text ?? "").replace(/[’‘]/g, "'").trim();
  if (!raw || raw.startsWith("/")) return null;
  // Bağlaçlar: "ve", "sonra", "ardından", "ve sonra" (virgülle birlikte olabilir).
  const parts = raw
    .split(/(?:\s+|,\s*)(?:ve\s+sonra|ve|sonra|ardından)\s+/iu)
    .map((p) => p.trim());
  if (parts.length < 2 || parts.some((p) => !p)) return null;
  const steps: TaskStep[] = [];
  for (const part of parts) {
    const step = parseSingleTaskStep(part);
    if (!step) return null;
    steps.push(step);
  }
  return { steps };
}
