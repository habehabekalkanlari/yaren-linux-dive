import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { CONTEXT_WARN_TOKENS } from "./config";
import { runAction, validateAction, type Action, type ActionResult } from "./actions";
import { audit } from "./audit";
import { parseComposer, SLASH_COMMANDS } from "./composer";
import { captureScreenForModel, readScreenGeometry, type Capture, type ScreenGeometry } from "./desktop";
import { cropPointToFull } from "./screen-diff";
import { formatContextForPrompt, sniffContext, type ContextPayload } from "./context-sniffer";
import { hasExplicitCoords, needsScreenFor, extractGuideQuery, extractPressQuery, extractReadElementIntent, extractReadWindowIntent, extractTypeIntent, extractTaskIntent, type TypeIntent } from "./intent";
import { parseReasoningMode, REASONING_DIRECTIVE, ThinkSplitter, type ReasoningMode } from "./reasoning";
import { isExplicitRoutineSendAuthorized } from "./safety";
import { estimateTokens, NoModelError, resolveModel, streamChat, type ChatMsg } from "./models";
import { resolveInWorktree } from "./proposals";
import { redact } from "./redact";
import { isDeniedPath, type Security } from "./security";
import type { Db } from "./db";
import type { Proposals } from "./proposals";
import type { ActiveProvider } from "./providers";
import type { Sessions } from "./sessions";
import type { GuideResult } from "./guide";
import type { PressServiceLike } from "./press";
import type { ReadServiceLike } from "./read";
import type { TypeServiceLike } from "./type";
import type { TaskServiceLike } from "./task";
import type { WorkflowService } from "./workflows";

export type Emit = (event: string, data: unknown) => void;

const HISTORY_BUDGET = 6000; // token — 4B yerel model + düşük RAM
const MAX_ROUNDS = 3;

function systemPrompt(o: {
  goal: string;
  live: boolean;
  window: string;
  cap: Capture | null;
  unchanged?: boolean;
  cwd: string | null;
  skills: string[];
  geometry: ScreenGeometry;
  sniff: ContextPayload;
  reasoningMode: ReasoningMode;
  guideQuery?: string | null;
  guideBlocked?: boolean;
  pressQuery?: string | null;
  typeIntent?: TypeIntent | null;
}) {
  return [
    "Sen Yaren'sin: kullanıcının Linux (KDE Plasma, Wayland) masaüstünde çalışan, tamamen yerel bir ajan. Türkçe cevap ver, kısa ve net ol.",
    "Bilmediğin şeyi uydurma. Ekranı görmediysen ekranda ne olduğunu söyleme. Aktif pencere okunamadıysa bunu belirt.",
    REASONING_DIRECTIVE[o.reasoningMode],
    "Düşünme adımlarını yazacaksan yalnızca <think>...</think> bloğu içine yaz; asıl cevabın bloğun dışında olsun (arayüz <think> içeriğini ayrı Akıl Yürütme çekmecesinde gösterir).",
    `Hedef: ${o.goal || "(belirlenmedi)"}`,
    `Aktif pencere: ${o.window}`,
    ...formatContextForPrompt(o.sniff), // context-sniffer payload'ı LLM bağlamına enjekte edilir
    `Ekran: ${o.geometry.width}x${o.geometry.height} mantıksal piksel (${o.geometry.source}). Çözünürlük varsayma; ekranın merkezine gitmek için x/y verme: {"action":"mouse_move","center":true}`,
    `KOORDİNAT KURALI (tek doğru): x,y MANTIKSAL ekran pikselidir (x 0..${o.geometry.width}, y 0..${o.geometry.height}). Daemon bunu yalnızca bir kez fiziksele çevirir (× ekran ölçeği). Görüntü pikseli (0..${o.cap ? `${o.cap.out_width}` : "1280"}) kullanacaksan eyleme mutlaka "coord":"image" ekle; yoksa koordinat mantıksal sayılır.`,
    o.cap
      ? (() => {
          const r = o.cap.region ?? { x: 0, y: 0, w: o.cap.out_width, h: o.cap.out_height };
          const iw = o.cap.image_width ?? r.w;
          const ih = o.cap.image_height ?? r.h;
          const cropped = r.w !== o.cap.out_width || r.h !== o.cap.out_height || r.x !== 0 || r.y !== 0;
          const base = `Ekran görüntüsü ekte: ${iw}x${ih} gönderilen görüntü; bölge x=${r.x}, y=${r.y}, w=${r.w}, h=${r.h}; tam ekran görüntüsü ${o.cap.out_width}x${o.cap.out_height}; ekran ${o.geometry.width}x${o.geometry.height} mantıksal piksel. Öğenin merkezini MANTIKSAL ekran pikseline çevirip ver.`;
          return cropped
            ? `${base} Görüntü kırpılmıştır: "coord":"image" verirsen x,y kırpılmış görüntü pikselidir (0..${iw}, 0..${ih}); daemon bölge ofsetini (x=${r.x}, y=${r.y}) ekleyip tam ekrana çevirir.`
            : base;
        })()
      : o.unchanged
        ? 'Ekran görüntüsü yok: önceki kareyle değişim yok (ekran aynı). Görmediğin ekrandaki bir öğeye koordinat verme, tıklama.'
        : 'Ekran görüntüsü yok. Görmediğin ekrandaki bir öğeye koordinat verme, tıklama. Görüntü gerekiyorsa {"action":"screen"} bloğu yaz; bulamazsan "bulamadım" de.',
    "Kullanıcı \"Kapat'a bas\", \"Yenile düğmesine bas\" gibi bir şey söylerse press_element kullan; ekran görüntüsünden koordinat hesaplama, click/mouse_move yazma. Bulunamazsa \"Bulamadım abi\" de.",
    `Çalışma dizini (worktree): ${o.cwd ?? "yok — dosya yazamazsın"}`,
    `Mod: ${o.live ? "CANLI (eylemler izinle gerçekten uygulanır)" : "DRY-RUN (fare/klavye eylemleri sadece plan olarak gösterilir)"}`,
    "Eylem önermek için cevabının sonunda her eylemi ayrı bir ```action bloğunda tek JSON olarak yaz:",
    '{"action":"mouse_move","x":120,"y":340,"target":"Kaydet düğmesi"}',
    '{"action":"mouse_move","center":true,"target":"ekran merkezi"}',
    '{"action":"click","x":120,"y":340,"button":"left","target":"Kaydet düğmesi"}',
    '{"action":"click","x":640,"y":360,"coord":"image","target":"görüntü pikseliyle (yalnızca coord=image ise)"}',
    '{"action":"screen"}',
    '{"action":"type","text":"merhaba"}',
    '{"action":"exec","command":"git status"}',
    '{"action":"file_write","path":"src/a.ts","content":"..."}',
    '{"action":"weather","city":"Istanbul"}',
    '{"action":"web_search","query":"güncel haberler"}',
    '{"action":"guide_element","query":"Close Tab"}',
    '{"action":"press_element","query":"Yeni sohbet"}',
    '{"action":"type_element","query":"Arama","text":"kediler"}',
    '{"action":"read_element","query":"Deneme"}',
    '{"action":"read_window"}',
    '{"action":"read_window","title":"Ayarlar"}',
    "Hava durumu, güncel haber veya internet bilgisi sorulduğunda ASLA exec/curl kullanma (sandbox ağsızdır); doğrudan weather veya web_search eylemini kullan.",
    "Guide aracı (guide_element): Ekrandaki bir öğeyi bulup işaret etmek için kullanılır; tıklama yapmaz. Kullanıcı \"Close Tab nerede\", \"Yeni sohbet nerede abi\", \"Close Tab'ı göster\" gibi EKRANDAKİ bir öğeyi sorarsa SADECE {\"action\":\"guide_element\",\"query\":\"<öğe adı>\"} bloğunu yaz. \"nerede\" geçen her cümlede çağırma (ör. \"ev nerede\", \"hava durumu nerede\" guide değildir). Bulunursa \"<ad> burada abi.\", bulunamazsa \"Bulamadım abi, ekranda göremiyorum.\" de; tooBroad/noCoords durumunda aracın verdiği mevcut metni koru.",
    ...(o.guideQuery
      ? [`Kullanıcı ekrandaki bir öğeyi soruyor: "${o.guideQuery}". Bu istek için guide_element aracını kullan: {"action":"guide_element","query":${JSON.stringify(o.guideQuery)}}`]
      : []),
    ...(o.guideBlocked ? ["Bu cümle ekrandaki bir öğe sorusu DEĞİL; guide_element aracını çağırma, normal cevap ver."] : []),
    "Basma aracı (press_element): Ekrandaki basılabilir öğeye (button, menu item, link, check box, tab, list item) AT-SPI Action ile basar; fare/klavye kullanmaz, koordinat tıklaması yapmaz. Önce Guide ile bulur ve işaretler, onay sorusunu araç kullanıcıya sorar (sohbet + sesli) ve 30 saniye bekler. Kullanıcı \"Yeni sohbet'e bas\", \"Yenile düğmesine bas\", \"Ayarlar'ı aç\", \"Close Tab'a tıkla\" gibi bir şey derse SADECE {\"action\":\"press_element\",\"query\":\"<öğe adı>\"} bloğunu yaz; onay sorusunu kendin sorma, click/mouse_move kullanma. Kullanıcı \"X nerede\" diye sorarsa guide_element kullan.",
    ...(o.pressQuery
      ? [`Kullanıcı ekrandaki bir öğeye basmak/tıklamak istiyor: \"${o.pressQuery}\". Bu istek için press_element aracını kullan: {\"action\":\"press_element\",\"query\":${JSON.stringify(o.pressQuery)}}. Fare/klavye/click kullanma; onay sorusunu araç sorar.`]
      : []),
    "Yazma aracı (type_element): Ekrandaki yazılabilir alana (text, entry, text entry, combo box) AT-SPI EditableText.SetTextContents ile yazar; klavye/fare kullanmaz, koordinat tıklaması yapmaz. Şifre alanlarına ASLA yazar/okur/işaretlemez. Önce Guide ile bulur ve işaretler, onay sorusunu araç kullanıcıya sorar (sohbet + sesli) ve 30 saniye bekler. Varsayılan olarak alandaki mevcut içeriği silip verilen metni yazar. Kullanıcı \"X'e şunu yaz: ...\", \"Arama kutusuna kediler yaz\" gibi bir şey derse SADECE {\"action\":\"type_element\",\"query\":\"<alan adı>\",\"text\":\"<yazılacak metin>\"} bloğunu yaz; onay sorusunu kendin sorma. Kullanıcı açıkça Enter'a da basılmasını isterse (\"... yaz ve enter'a bas\") aynı eyleme \"enter\":true ekle; aksi halde ASLA ekleme. Kullanıcı \"X nerede\" diye sorarsa guide_element, \"X'e bas\" derse press_element kullan.",
    ...(o.typeIntent
      ? [`Kullanıcı ekrandaki bir alana yazmak istiyor: "${o.typeIntent.query}" alanına ${JSON.stringify(o.typeIntent.text)}${o.typeIntent.enter ? " yazıp Enter'a basılmasını istiyor" : " yazılmasını istiyor"}. Bu istek için type_element aracını kullan: {"action":"type_element","query":${JSON.stringify(o.typeIntent.query)},"text":${JSON.stringify(o.typeIntent.text)}${o.typeIntent.enter ? ',"enter":true' : ""}}. Fare/klavye kullanma; onay sorusunu araç sorar.`]
      : []),
    "Okuma araçları (read_element / read_window): Ekrandan AT-SPI Text.GetText ile metin okur; onay sormaz, fare/klavye/ekran görüntüsü kullanmaz. Kullanıcı \"Deneme alanını oku\", \"Deneme'de ne yazıyor\" gibi bir şey derse SADECE {\"action\":\"read_element\",\"query\":\"<öğe adı>\"}, \"ekranda ne yazıyor\", \"bu pencereyi oku\" derse SADECE {\"action\":\"read_window\"} (belirli pencere için \"title\" ekle) bloğunu yaz. Şifre alanları ASLA okunmaz. Araç ham metni döndürür; cevabında ne okuduğunu söyle ve metni kısaca özetle, uydurma.",
    "Görev zinciri aracı (run_task): Birden çok ekran adımını sırayla çalıştırmak için kullanılır (en fazla 5 adım). Her adım guide_element, press_element, type_element, read_element veya read_window ve parametrelerinden biridir. Kullanıcı \"Arama kutusuna kediler yaz ve enter'a bas\" gibi birleşik bir istek söylerse SADECE {\"action\":\"run_task\",\"steps\":[{\"action\":\"type_element\",\"query\":\"Arama\",\"text\":\"kediler\"},{\"action\":\"press_element\",\"query\":\"Enter\"}]} bloğunu yaz; onay sorusunu kendin sorma. Tek adımlık isteklerde run_task kullanma, ilgili tek aracı (guide_element/press_element/type_element) kullan. press/type adımlarında onay sorusunu araç sorar; zincir onay beklerken durur.",
    "Her eylem kullanıcının izin kartından geçer; ~/.config, ~/.ssh, ~/.gnupg ve .env dosyaları yasaktır.",
    "file_write dosyaya hemen yazmaz: kullanıcıya diff olarak gösterilir, o Kabul Et derse yazılır. Dosyanın TAM yeni içeriğini ver.",
    ...o.skills.map((s) => `\n# Beceri\n${s}`),
  ].join("\n");
}

/** action bloklarını ayıkla. {"action":"screen"} bir eylem değil, ekran görüntüsü isteğidir (screens sayacı). */
export function extractActions(text: string): { actions: Action[]; screens: number; invalid: number } {
  const actions: Action[] = [];
  let screens = 0;
  let invalid = 0;
  for (const m of text.matchAll(/```action\s*\n([\s\S]*?)```/g)) {
    try {
      const raw = JSON.parse(m[1].trim());
      if (raw && raw.action === "screen") {
        screens++;
        continue;
      }
      const a = validateAction(raw);
      a ? actions.push(a) : invalid++;
    } catch {
      invalid++;
    }
  }
  return { actions: actions.slice(0, 8), screens, invalid };
}

/**
 * Koordinat çevirisi — TEK KAYNAK, ÇİFT ÇEVİRİ YOK.
 * Model eyleme ne verdiyse ona göre TEK çeviri:
 *  - coord !== "image" (VARSAYILAN): model MANTIKSAL piksel verdi → burada ÇARPMA YOK.
 *    Fiziksel karşılığı yalnızca runAction'da × ekran ölçeği (1.25) ile bulunur: 1152 → 1440.
 *  - coord === "image": model GÖRÜNTÜ pikseli verdi (ör. 640,360) → burada görüntü px → mantıksal px
 *    (640 × 2304/1280 = 1152) ve sonra runAction ×1.25 → 1440. Tek zincir, 1.8 ikinci kez uygulanmaz.
 * Çıktıdan `coord` alanı atılır: aşağı akış artık her zaman mantıksal koordinatla çalışır.
 */
export function mapToScreen(a: Action, cap: Capture | null): Action {
  if (!("x" in a) || a.x === undefined || a.y === undefined) return a;
  const { coord, ...rest } = a;
  if (coord !== "image") return rest; // mantıksal: dokunma (fiziksel = ×1.25, runAction'da)
  if (!cap) return rest; // "image" uzayı için görüntü yok → mantıksal kabul et; uydurma çeviri yok
  const s = cap.scale > 0 ? cap.scale : 1;
  const logicalW = cap.width / s; // 2880 / 1.25 = 2304
  const logicalH = cap.height / s; // 1620 / 1.25 = 1296
  const fx = cap.out_width > 0 ? logicalW / cap.out_width : 1; // 2304 / 1280 = 1.8
  const fy = cap.out_height > 0 ? logicalH / cap.out_height : 1;
  // Kırpılmış görüntüde x,y kırpılmış pikseldir: önce tam ekran görüntü pikseline ofset ekle, sonra tek ölçek.
  const full = cropPointToFull({ x: a.x, y: a.y }, cap.region);
  return { ...rest, x: Math.round(full.x * fx), y: Math.round(full.y * fy) } as Action;
}

/** Ekran görüntüsü eklendikten sonraki ikinci tur isteği — koordinat kuralı burada da tekrarlanır. */
const SCREEN_FOLLOWUP =
  "İşte ekran görüntüsü. Düğmeyi/öğeyi bul, merkezini hesapla ve click bloğu ver. Koordinat MANTIKSAL ekran pikselidir (görüntü pikseli kullanacaksan \"coord\":\"image\" ekle). Bulamazsan click yazma, sadece 'bulamadım' de.";

export type Deps = {
  sessions: Sessions;
  sec: Security;
  broadcast: Emit;
  db: Db;
  proposals: Proposals;
  /** Guide akışı (lookupGuide + overlay + ses): server tarafından enjekte edilir, kopya kod yok. */
  guide?: (query: string) => Promise<{ result: GuideResult; speech: string }>;
  /** press_element servisi (onay bekleyen iş + AT-SPI basma) ve sesli geri bildirim. */
  press?: PressServiceLike;
  /** type_element servisi (onay bekleyen iş + AT-SPI EditableText yazma). */
  type?: TypeServiceLike;
  /** read_element/read_window servisi (AT-SPI Text ile okuma, onay yok). */
  read?: ReadServiceLike;
  /** run_task servisi (sıralı guide/press/type zinciri). */
  task?: TaskServiceLike;
  /** İş akışı hafızası: başarılı zincirleri öğrenme teklifi, tarif eşleştirme, unutma/listeleme. */
  workflows?: WorkflowService;
  speak?: (text: string) => void;
};
type Req = { session: string; text: string; capture?: boolean; origin?: "voice" | "schedule" | "multi"; reasoning?: unknown };

export async function runChat(deps: Deps, req: Req, emit: Emit, signal: AbortSignal) {
  const { sessions, sec, broadcast } = deps;
  const s = sessions.get(req.session);
  if (!s) return emit("error", { message: "Oturum yok" });

  const step = (text: string, kind = "info") => {
    const id = sessions.addMessage(s.id, "step", text, { kind });
    const ev = { session: s.id, id, text, kind, at: Date.now() };
    emit("step", ev);
    broadcast("step", ev);
  };

  const parsed = parseComposer(req.text, s.worktree);
  for (const n of parsed.notes) sessions.addNote(s.id, n);
  let wantCapture = !!req.capture;

  if (parsed.command) {
    const { name, arg } = parsed.command;
    if (name === "hedef") {
      sessions.update(s.id, { goal: arg });
      step(`Hedef ayarlandı: ${arg || "(boş)"}`, "goal");
      return emit("done", { reason: "command" });
    }
    if (name === "temizle") {
      sessions.clearMessages(s.id);
      emit("cleared", {});
      return emit("done", { reason: "command" });
    }
    if (name === "yardim") {
      step(SLASH_COMMANDS.map((c) => `/${c.name} — ${c.desc}`).join("\n") + "\n$beceri  #not  @dosya", "help");
      return emit("done", { reason: "command" });
    }
    if (name === "canli") {
      step("Canlı mod yalnızca kalkan menüsündeki onaylı anahtar ile açılır.", "info");
      return emit("done", { reason: "command" });
    }
    if (name === "ekran") wantCapture = true;
    else return emit("error", { message: `Bilinmeyen komut: /${name}` });
  }
  if (!parsed.text && !wantCapture) return emit("done", { reason: "empty" });

  sessions.addMessage(s.id, "user", req.text, { notes: parsed.notes, files: parsed.files.map((f) => ({ path: f.path, error: f.error })), origin: req.origin });
  sessions.touch(s.id);
  sessions.reopen(s.id); // yeni mesaj → görev tekrar açık (Geçmiş'ten çıkar)
  if (req.origin === "voice") step("Sesli komut metne çevrildi", "info");
  if (req.origin === "schedule") step(`Zamanlanmış görev başladı (dry-run; ${sec.liveMode ? "canlı mod açık ama her eylem izin kartı bekler" : "fare/klavye oynamaz"})`, "info");
  for (const f of parsed.files) step(f.content !== null ? `@${f.path} eklendi` : `@${f.path} eklenmedi: ${f.error}`, f.content !== null ? "file" : "deny");
  for (const sk of parsed.skills) step(sk.content ? `$${sk.name} becerisi yüklendi` : `$${sk.name} becerisi bulunamadı`, "skill");

  const wfIo = { step, speak: deps.speak };

  // Bekleyen run_task zinciri: onay/iptal yanıtı ise zinciri sürdür ya da durdur.
  if (parsed.text && deps.task) {
    const handled = await deps.task.reply(s.id, parsed.text, { session: s.id, step, speak: deps.speak });
    if (handled) {
      deps.workflows?.finishTask(s.id, handled.outcome, wfIo);
      return emit("done", { reason: "task" });
    }
  }

  // Bekleyen öğrenme/unutma onayı ("öğren/evet" ya da "yok/vazgeç").
  if (parsed.text && deps.workflows) {
    const wfReply = await deps.workflows.reply(s.id, parsed.text, wfIo);
    if (wfReply) return emit("done", { reason: "workflow" });
  }

  // "şunu unut: ..." → tarif silme onayı; "neler öğrendin" → tarif listesi.
  if (parsed.text && deps.workflows) {
    if (deps.workflows.requestForget(s.id, parsed.text, wfIo)) return emit("done", { reason: "workflow" });
    if (deps.workflows.listIntent(s.id, parsed.text, wfIo)) return emit("done", { reason: "workflow" });
  }

  // Öğrenilmiş tarif tam kalıba uyuyorsa zinciri model olmadan aynen çalıştır (parametreler yerleşir).
  if (parsed.text && deps.task && deps.workflows) {
    const matched = deps.workflows.match(parsed.text);
    if (matched) {
      deps.workflows.trackTask(s.id, parsed.text, matched.steps, matched.workflow.id);
      const r = await deps.task.start(matched.steps, { session: s.id, step, speak: deps.speak }, { planPrefix: "Bunu biliyorum abi." });
      if (r.outcome !== "awaiting") deps.workflows.finishTask(s.id, r.outcome, wfIo);
      return emit("done", { reason: "task", outcome: r.outcome });
    }
  }

  // Birleşik cümle ("... yaz ve ... bas" gibi) deterministik zincir üretir; tek adımlı cümleler eskisi gibi tek araçta kalır.
  if (parsed.text && deps.task) {
    const taskIntent = extractTaskIntent(parsed.text);
    if (taskIntent) {
      deps.workflows?.trackTask(s.id, parsed.text, taskIntent.steps, null);
      const r = await deps.task.start(taskIntent.steps, { session: s.id, step, speak: deps.speak });
      if (r.outcome !== "awaiting") deps.workflows?.finishTask(s.id, r.outcome, wfIo);
      return emit("done", { reason: "task", outcome: r.outcome });
    }
  }

  // Tek adımlı okuma niyeti: model beklemeden AT-SPI Text ile oku; ne okuduğunu söyle.
  if (parsed.text && deps.read) {
    const win = extractReadWindowIntent(parsed.text);
    if (win) {
      const r = await deps.read.window(win.title);
      step(r.message, r.status === "ok" ? "action" : "deny");
      deps.speak?.(r.message);
      return emit("done", { reason: "read" });
    }
    const readQuery = extractReadElementIntent(parsed.text);
    if (readQuery) {
      const r = await deps.read.element(readQuery);
      step(r.message, r.status === "ok" ? "action" : "deny");
      deps.speak?.(r.message);
      return emit("done", { reason: "read" });
    }
  }

  // Bekleyen type_element onayı: "yaz/evet/onayla" veya "yok/vazgeç/Esc" ise model beklemeden uygula.
  if (parsed.text && deps.type) {
    const handled = await deps.type.reply(s.id, parsed.text);
    if (handled) {
      step(handled.message, handled.outcome === "approved" ? "action" : "deny");
      deps.speak?.(handled.message);
      return emit("done", { reason: "type" });
    }
  }

  // Bekleyen press_element onayı: "bas/evet/onayla" veya "yok/vazgeç/Esc" ise model beklemeden uygula.
  if (parsed.text && deps.press) {
    const handled = await deps.press.reply(s.id, parsed.text);
    if (handled) {
      step(handled.message, handled.outcome === "approved" ? "action" : "deny");
      deps.speak?.(handled.message);
      return emit("done", { reason: "press" });
    }
  }

  // SADECE Ayarlar > Model'de seçili sağlayıcı. Bağlanamazsa gerçek hata; başka sağlayıcıya geçilmez, cevap uydurulmaz.
  let chosen;
  try {
    chosen = await resolveModel(deps.db);
  } catch (e) {
    if (e instanceof NoModelError) {
      const tried = [`${e.provider}: ${e.reason}`];
      sessions.addMessage(s.id, "system", "Model yok", { tried });
      emit("no_model", { message: "Model yok", tried });
      return emit("done", { reason: "no_model" });
    }
    throw e;
  }
  const modelName = `${chosen.provider.id}/${chosen.model}`;
  emit("meta", { provider: chosen.provider.label, model: chosen.model, id: modelName, remote: chosen.provider.remote });
  if (chosen.provider.remote) step(`Uzak sağlayıcı: ${chosen.provider.label} — mesaj bu makineden çıkıyor`, "info");

  await converse({ deps, s, parsed, wantCapture, chosen, modelName, emit, signal, step, reasoningMode: parseReasoningMode(req.reasoning) });
}

async function converse(o: {
  deps: Deps;
  s: NonNullable<ReturnType<Sessions["get"]>>;
  parsed: ReturnType<typeof parseComposer>;
  wantCapture: boolean;
  chosen: Awaited<ReturnType<typeof resolveModel>>;
  modelName: string;
  emit: Emit;
  signal: AbortSignal;
  step: (text: string, kind?: string) => void;
  reasoningMode: ReasoningMode;
}) {
  const { deps, s, parsed, chosen, modelName, emit, signal, step } = o;
  const { sessions, sec } = deps;

  // Bağlam: context-sniffer (pencere + cwd + seçili metin + git) + ekran geometrisi + ekran görüntüsü
  const sniff = await sniffContext();
  const windowText = sniff.pid > 0 ? `${sniff.windowTitle}${sniff.appClass ? ` [${sniff.appClass}]` : ""}` : sniff.windowTitle;
  const geometry = await readScreenGeometry();
  // Rutin gönderi yetkisi: 7 koşulun hepsi sağlanırsa gönder tıklaması consequential sayılmaz (SafetyPolicy).
  const routineSendAuthorized = isExplicitRoutineSendAuthorized({ instruction: parsed.text, targetApp: sniff.appClass, windowTitle: sniff.windowTitle });
  let cap: Capture | null = null;
  let unchanged = false;
  // "Kapat'a bas" gibi ekranda öğe bulmayı gerektiren isteklerde koordinat sorulmaz: önce ekranı al (otomatik).
  // Kullanıcı koordinat verdiyse (ör. "100,200'e tıkla") ekran görüntüsü gerekmez.
  // press_element/type_element niyetinde ekran görüntüsüne gerek yok: AT-SPI Action/EditableText kullanılır.
  const typeIntent = extractTypeIntent(parsed.text);
  const pressQuery = typeIntent ? null : extractPressQuery(parsed.text);
  const requireSight = !pressQuery && !typeIntent && needsScreenFor(parsed.text) && !hasExplicitCoords(parsed.text);
  const autoCapture = requireSight && !o.wantCapture;
  const wantsShot = o.wantCapture || autoCapture;
  if (wantsShot && !chosen.provider.allowImages) {
    step(`Ekran görüntüsü gönderilmedi: ${chosen.provider.label} uzak sağlayıcı (Ayarlar > Model'den izin verilebilir)`, "deny");
    if (autoCapture) step("Bulamadım: ekran görüntüsü olmadan düğme aranamaz; tıklama yapılmadı.", "deny");
  } else if (wantsShot) {
    const c = await captureScreenForModel();
    if (c.ok && "unchanged" in c && c.unchanged) {
      unchanged = true;
      step("Değişim yok: ekran önceki kareyle aynı", "screen");
    } else if (c.ok) {
      cap = c as Capture;
      const reg = cap.change === "small" && cap.region ? ` — değişen bölge ${cap.region.x},${cap.region.y} ${cap.region.w}x${cap.region.h}` : "";
      step(`${autoCapture ? "Ekran görüldü (otomatik" : "Ekran görüldü ("}${cap.backend}, ${cap.width}x${cap.height})${reg}`, "screen");
    } else {
      step(`Ekran alınamadı: ${c.tried.join(" | ")}`, "error");
      if (autoCapture) step("Bulamadım: ekran görüntüsü alınamadığı için düğme bulunamadı; tıklama yapılmadı.", "deny");
    }
  }

  const fileCtx = parsed.files.filter((f) => f.content).map((f) => `\n--- @${f.path} ---\n${f.content}`).join("");
  const guideQuery = pressQuery || typeIntent ? null : extractGuideQuery(parsed.text);
  const guideBlocked = !guideQuery && /\b(nerede|göster|goster)\b/iu.test(parsed.text);
  const sys = systemPrompt({
    goal: s.goal,
    live: sec.liveMode,
    window: windowText,
    cap,
    unchanged,
    cwd: s.worktree,
    skills: parsed.skills.flatMap((k) => (k.content ? [k.content] : [])),
    geometry,
    sniff,
    reasoningMode: o.reasoningMode,
    guideQuery,
    guideBlocked,
    pressQuery,
    typeIntent,
  });
  const history: ChatMsg[] = [];
  let budget = HISTORY_BUDGET - estimateTokens(sys + fileCtx);
  const prior = sessions.messages(s.id, 60).filter((m) => m.role === "user" || m.role === "assistant").slice(0, -1);
  for (let i = prior.length - 1; i >= 0 && budget > 0; i--) {
    budget -= estimateTokens(prior[i].content);
    if (budget > 0) history.unshift({ role: prior[i].role as "user" | "assistant", content: prior[i].content });
  }
  const messages: ChatMsg[] = [
    { role: "system", content: sys },
    ...history,
    { role: "user", content: (parsed.text || "Ekrana bak ve hedefe göre ne yapmalıyım?") + fileCtx, images: cap ? [cap.base64] : undefined },
  ];

  for (let round = 0; round < MAX_ROUNDS && !signal.aborted; round++) {
    const est = messages.reduce((n, m) => n + estimateTokens(m.content) + (m.images ? 800 : 0), 0);
    emit("context", { used: est, warn: est > CONTEXT_WARN_TOKENS, limit: CONTEXT_WARN_TOKENS, estimated: true });
    let out = "";
    // <think>...</think> ve sağlayıcı reasoning alanı ana cevaptan ayrılır: sadece `reasoning` SSE olayıyla UI'a gider.
    // DB'ye (sessions.addMessage), audit.log'a, sonraki turların bağlamına YAZILMAZ.
    const splitter = new ThinkSplitter();
    let reasoningSeen = false;
    let reasonStartAt: number | null = null;
    let reasonEndAt: number | null = null;
    const emitReasoning = (text: string) => {
      if (!text) return;
      if (reasonStartAt === null) reasonStartAt = Date.now();
      reasoningSeen = true;
      emit("reasoning", { text });
    };
    const endReasoning = () => {
      if (reasoningSeen && reasonEndAt === null) {
        reasonEndAt = Date.now();
        emit("reasoning_end", { ms: Math.max(0, reasonEndAt - (reasonStartAt ?? reasonEndAt)) });
      }
    };
    const handleAnswer = (text: string) => {
      if (!text) return;
      endReasoning(); // ilk cevap token'ı gelince düşünme süresi biter
      out += text;
      emit("token", { text });
    };
    try {
      for await (const ev of streamChat(chosen.provider, chosen.model, messages, signal)) {
        if (ev.type === "reasoning") {
          emitReasoning(ev.text); // sağlayıcı düşünme alanı (Ollama thinking / reasoning_content)
        } else if (ev.type === "token") {
          const parts = splitter.push(ev.text);
          if (parts.reasoning) emitReasoning(parts.reasoning);
          if (parts.answer) handleAnswer(parts.answer);
        } else if (ev.type === "usage") {
          const used = ev.prompt + ev.completion;
          emit("context", { used, warn: used > CONTEXT_WARN_TOKENS, limit: CONTEXT_WARN_TOKENS, estimated: false });
        }
      }
      const tail = splitter.flush();
      if (tail.reasoning) emitReasoning(tail.reasoning);
      if (tail.answer) handleAnswer(tail.answer);
      endReasoning();
    } catch (e) {
      endReasoning();
      if (!signal.aborted) {
        sessions.addMessage(s.id, "system", `Model hatası: ${(e as Error).message}`);
        emit("error", { message: (e as Error).message });
        return emit("done", { reason: "error" });
      }
    }
    const stopped = signal.aborted;
    if (out) sessions.addMessage(s.id, "assistant", out, { model: modelName, stopped });
    if (stopped) {
      step("Durduruldu", "stop");
      return emit("done", { reason: "aborted" });
    }
    sessions.touch(s.id, true);

    const { actions, screens, invalid } = extractActions(out);
    if (invalid) step(`${invalid} geçersiz eylem bloğu yok sayıldı`, "error");

    // Model {"action":"screen"} ile ekran görüntüsü istediyse al; görüntüyü ekte gönderip tekrar sor.
    let screenRequested = screens > 0 && !cap;
    if (screenRequested) {
      if (!chosen.provider.allowImages) {
        step(`Ekran görüntüsü gönderilemez: ${chosen.provider.label} uzak sağlayıcı`, "deny");
        screenRequested = false;
      } else {
        const c = await captureScreenForModel();
        if (c.ok && "unchanged" in c && c.unchanged) {
          step("Değişim yok: ekran önceki kareyle aynı", "screen");
          screenRequested = false;
        } else if (c.ok) {
          cap = c as Capture;
          const reg = cap.change === "small" && cap.region ? ` — değişen bölge ${cap.region.x},${cap.region.y} ${cap.region.w}x${cap.region.h}` : "";
          step(`Ekran görüntüsü istendi (${cap.backend}, ${cap.width}x${cap.height})${reg}`, "screen");
        } else {
          step(`Ekran alınamadı: ${c.tried.join(" | ")}`, "error");
          screenRequested = false;
        }
      }
    }
    if (!actions.length) {
      if (screenRequested && cap) {
        messages.push(
          { role: "assistant", content: out },
          {
            role: "user",
            content: SCREEN_FOLLOWUP,
            images: [cap.base64],
          },
        );
        continue;
      }
      break;
    }
    const results: string[] = [];
    let executed = false;
    for (const raw of actions) {
      if (signal.aborted) break;
      const a = mapToScreen(raw, cap);
      // "Kapat'a bas" gibi isteklerde ekran görüntüsü yoksa tahmini tıklama YOK: "bulamadım".
      const guesses = requireSight && !cap && ((a.action === "click" && !a.center) || (a.action === "mouse_move" && !a.center));
      if (guesses) {
        const r: ActionResult = { status: "denied", message: "Bulamadım: ekran görüntüsü olmadan tahmin edip tıklamadım." };
        step(r.message, "deny");
        emit("action", { action: a, result: r });
        results.push(`${a.action}: denied — ${r.message}`);
        continue;
      }
      if ("target" in a && a.target) {
        // Sistem ne aldığını açıkça yazar: model görüntü px mi mantıksal mı verdi → tek çeviri ona göre.
        let where = "";
        if ("x" in a && a.x !== undefined) {
          const wasImage = "coord" in raw && raw.coord === "image" && !!cap && raw.x !== undefined && raw.y !== undefined;
          where = wasImage ? ` (görüntü ${raw.x}, ${raw.y} → mantıksal ${a.x}, ${a.y})` : ` (mantıksal ${a.x}, ${a.y})`;
        }
        step(`Hedef bulundu: ${a.target}${where}`, "target");
      }
      const r = await runAction(a, {
        sec,
        session: s.id,
        model: modelName,
        cwd: s.worktree,
        signal,
        step,
        proposals: deps.proposals,
        instruction: parsed.text,
        routineSendAuthorized,
        guide: deps.guide,
        press: deps.press,
        type: deps.type,
        read: deps.read,
        task: deps.task,
        speak: deps.speak,
      });
      if (r.status === "proposed") {
        // Öneri kullanıcı kararını bekler; döngü burada durur, model kendi kendine "yazıldı" sanmaz.
      } else if (r.status === "executed") {
        executed = true;
        step(`${a.action} gönderildi${r.output ? `: ${r.output.split("\n")[0].slice(0, 120)}` : ""}`, "action");
      } else if (r.status === "error") step(`${a.action} hata: ${r.message}`, "error");
      else if (r.status === "denied") step(r.message, "deny");
      emit("action", { action: a, result: r });
      results.push(
        a.action === "guide_element" || a.action === "press_element" || a.action === "type_element" || a.action === "read_element" || a.action === "read_window" || a.action === "run_task"
          ? `${a.action}: ${r.status} — ${r.message}${r.output ? `\n${r.output.slice(0, 2000)}` : ""}\nKullanıcıya kısa cevap olarak aynen şunu söyle: ${r.message}`
          : `${a.action}: ${r.status} — ${r.message}${r.output ? `\n${r.output.slice(0, 2000)}` : ""}`,
      );
    }
    if (signal.aborted || (!executed && !(screenRequested && cap))) break;
    if (screenRequested && cap && !executed) {
      messages.push(
        { role: "assistant", content: out },
        {
          role: "user",
          content: SCREEN_FOLLOWUP,
          images: [cap.base64],
        },
      );
      continue;
    }
    if (!executed) break; // dry-run / red → döngü durur
    messages.push(
      { role: "assistant", content: out },
      { role: "user", content: `Eylem sonuçları:\n${results.join("\n\n")}\nDevam et veya bittiğini söyle.` },
    );
  }
  emit("done", { reason: signal.aborted ? "aborted" : "stop" }); // snapshot server'daki finally'de
}

/**
 * Çoklu çalıştırma için tek tur: verilen sağlayıcı+model ile cevap üretir.
 * - file_write → "held" öneri (run_id ile); sonuç seçilmezse ASLA yazılmaz.
 * - exec / click / type / mcp → çalıştırılmaz, sadece listelenir. Yan etki yok.
 */
export async function runOnce(
  deps: Deps,
  o: { session: NonNullable<ReturnType<Sessions["get"]>>; text: string; provider: ActiveProvider; model: string; runId: string; signal: AbortSignal; onToken?: (t: string) => void },
) {
  const sys = systemPrompt({
    goal: o.session.goal,
    live: false,
    window: "(çoklu çalıştırma: pencere bağlamı yok)",
    cap: null,
    cwd: o.session.worktree,
    skills: [],
    geometry: await readScreenGeometry(),
    reasoningMode: "med",
    sniff: {
      timestamp: Date.now(),
      windowTitle: "(çoklu çalıştırma: pencere bağlamı yok)",
      appClass: "",
      pid: 0,
      cwd: o.session.worktree ?? "",
      selectedText: "",
    },
  });
  const messages: ChatMsg[] = [
    { role: "system", content: sys + "\nBu bir karşılaştırma çalıştırması: sadece cevabını ve gerekirse file_write eylemlerini ver." },
    { role: "user", content: o.text },
  ];
  let answer = "";
  const splitter = new ThinkSplitter(); // çoklu çalıştırmada da <think> cevaba karışmaz, gösterilmez
  for await (const ev of streamChat(o.provider, o.model, messages, o.signal)) {
    if (ev.type === "token") {
      const parts = splitter.push(ev.text);
      if (parts.answer) {
        answer += parts.answer;
        o.onToken?.(parts.answer);
      }
    }
  }
  const tail = splitter.flush();
  if (tail.answer) answer += tail.answer;
  const { actions, screens, invalid } = extractActions(answer);
  const skippedScreens = screens;
  const proposals: { id: string; path: string }[] = [];
  const skipped: string[] = [];
  for (const a of actions) {
    if (a.action !== "file_write") {
      skipped.push(a.action);
      continue;
    }
    const r = await runAction(a, {
      sec: deps.sec,
      session: o.session.id,
      model: `${o.provider.id}/${o.model}`,
      cwd: o.session.worktree,
      proposals: deps.proposals,
      runId: o.runId,
      allowExec: false,
      guide: deps.guide,
    });
    if (r.status === "proposed" && r.proposal) proposals.push({ id: r.proposal, path: a.path });
    else skipped.push(`file_write ${a.path}: ${r.message}`);
  }
  if (skippedScreens) skipped.push("screen (çoklu çalıştırmada ekran istenmez)");
  return { answer, proposals, skipped, invalid };
}


export * from "./agent-tasks";
