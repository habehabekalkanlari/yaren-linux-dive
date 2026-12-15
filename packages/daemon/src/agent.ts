import { CONTEXT_WARN_TOKENS } from "./config";
import { runAction, validateAction, type Action, type ActionResult } from "./actions";
import { parseComposer, SLASH_COMMANDS } from "./composer";
import { activeWindow, captureScreen, readScreenGeometry, type Capture, type ScreenGeometry } from "./desktop";
import { hasExplicitCoords, needsScreenFor } from "./intent";
import { estimateTokens, NoModelError, resolveModel, streamChat, type ChatMsg } from "./models";
import type { Security } from "./security";
import type { Db } from "./db";
import type { Proposals } from "./proposals";
import type { ActiveProvider } from "./providers";
import type { Sessions } from "./sessions";

export type Emit = (event: string, data: unknown) => void;

const HISTORY_BUDGET = 6000; // token — 4B yerel model + düşük RAM
const MAX_ROUNDS = 3;

function systemPrompt(o: {
  goal: string;
  live: boolean;
  window: string;
  cap: Capture | null;
  cwd: string | null;
  skills: string[];
  geometry: ScreenGeometry;
}) {
  return [
    "Sen Yaren'sin: kullanıcının Linux (KDE Plasma, Wayland) masaüstünde çalışan, tamamen yerel bir ajan. Türkçe cevap ver, kısa ve net ol.",
    "Bilmediğin şeyi uydurma. Ekranı görmediysen ekranda ne olduğunu söyleme. Aktif pencere okunamadıysa bunu belirt.",
    `Hedef: ${o.goal || "(belirlenmedi)"}`,
    `Aktif pencere: ${o.window}`,
    `Ekran: ${o.geometry.width}x${o.geometry.height} mantıksal piksel (${o.geometry.source}). Çözünürlük varsayma; ekranın merkezine gitmek için x/y verme: {"action":"mouse_move","center":true}`,
    o.cap
      ? `Ekran görüntüsü ekte: ${o.cap.out_width}x${o.cap.out_height} piksel. Koordinatları BU görüntünün pikselleriyle ver; ekran ölçeğini daemon çevirir.`
      : 'Ekran görüntüsü yok. Görmediğin ekrandaki bir öğeye koordinat verme, tıklama. Görüntü gerekiyorsa {"action":"screen"} bloğu yaz; bulamazsan "bulamadım" de.',
    "Kullanıcı \"Kapat'a bas\" gibi bir şey söylerse koordinat isteme: ekran görüntüsündeki düğmeyi bul, merkezini hesapla ve click bloğu ver. Bulamazsan tahmin edip tıklama; click yazma ve \"bulamadım\" de.",
    `Çalışma dizini (worktree): ${o.cwd ?? "yok — dosya yazamazsın"}`,
    `Mod: ${o.live ? "CANLI (eylemler izinle gerçekten uygulanır)" : "DRY-RUN (fare/klavye eylemleri sadece plan olarak gösterilir)"}`,
    "Eylem önermek için cevabının sonunda her eylemi ayrı bir ```action bloğunda tek JSON olarak yaz:",
    '{"action":"mouse_move","x":120,"y":340,"target":"Kaydet düğmesi"}',
    '{"action":"mouse_move","center":true,"target":"ekran merkezi"}',
    '{"action":"click","x":120,"y":340,"button":"left","target":"Kaydet düğmesi"}',
    '{"action":"screen"}',
    '{"action":"type","text":"merhaba"}',
    '{"action":"exec","command":"git status"}',
    '{"action":"file_write","path":"src/a.ts","content":"..."}',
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

/** Görüntü pikseli → ydotool mantıksal piksel (KDE ölçeği hesaba katılır). */
function mapToScreen(a: Action, cap: Capture | null): Action {
  if (!cap || !("x" in a) || a.x === undefined || a.y === undefined) return a;
  const fx = cap.width / cap.out_width / cap.scale;
  const fy = cap.height / cap.out_height / cap.scale;
  return { ...a, x: Math.round(a.x * fx), y: Math.round(a.y * fy) };
}

export type Deps = { sessions: Sessions; sec: Security; broadcast: Emit; db: Db; proposals: Proposals };
type Req = { session: string; text: string; capture?: boolean; origin?: "voice" | "schedule" | "multi" };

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

  await converse({ deps, s, parsed, wantCapture, chosen, modelName, emit, signal, step });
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
}) {
  const { deps, s, parsed, chosen, modelName, emit, signal, step } = o;
  const { sessions, sec } = deps;

  // Bağlam: aktif pencere + ekran geometrisi + ekran görüntüsü
  const aw = await activeWindow();
  const windowText = aw.ok ? `${aw.title} [${aw.app}]` : aw.error;
  const geometry = await readScreenGeometry();
  let cap: Capture | null = null;
  // "Kapat'a bas" gibi ekranda öğe bulmayı gerektiren isteklerde koordinat sorulmaz: önce ekranı al (otomatik).
  // Kullanıcı koordinat verdiyse (ör. "100,200'e tıkla") ekran görüntüsü gerekmez.
  const requireSight = needsScreenFor(parsed.text) && !hasExplicitCoords(parsed.text);
  const autoCapture = requireSight && !o.wantCapture;
  const wantsShot = o.wantCapture || autoCapture;
  if (wantsShot && !chosen.provider.allowImages) {
    step(`Ekran görüntüsü gönderilmedi: ${chosen.provider.label} uzak sağlayıcı (Ayarlar > Model'den izin verilebilir)`, "deny");
    if (autoCapture) step("Bulamadım: ekran görüntüsü olmadan düğme aranamaz; tıklama yapılmadı.", "deny");
  } else if (wantsShot) {
    const c = await captureScreen();
    if (c.ok) {
      cap = c;
      step(`${autoCapture ? "Ekran görüldü (otomatik" : "Ekran görüldü ("}${c.backend}, ${c.width}x${c.height})`, "screen");
    } else {
      step(`Ekran alınamadı: ${c.tried.join(" | ")}`, "error");
      if (autoCapture) step("Bulamadım: ekran görüntüsü alınamadığı için düğme bulunamadı; tıklama yapılmadı.", "deny");
    }
  }

  const fileCtx = parsed.files.filter((f) => f.content).map((f) => `\n--- @${f.path} ---\n${f.content}`).join("");
  const sys = systemPrompt({
    goal: s.goal,
    live: sec.liveMode,
    window: windowText,
    cap,
    cwd: s.worktree,
    skills: parsed.skills.flatMap((k) => (k.content ? [k.content] : [])),
    geometry,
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
    try {
      for await (const ev of streamChat(chosen.provider, chosen.model, messages, signal)) {
        if (ev.type === "token") {
          out += ev.text;
          emit("token", { text: ev.text });
        } else if (ev.type === "usage") {
          const used = ev.prompt + ev.completion;
          emit("context", { used, warn: used > CONTEXT_WARN_TOKENS, limit: CONTEXT_WARN_TOKENS, estimated: false });
        }
      }
    } catch (e) {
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
        const c = await captureScreen();
        if (c.ok) {
          cap = c;
          step(`Ekran görüntüsü istendi (${c.backend}, ${c.width}x${c.height})`, "screen");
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
            content: "İşte ekran görüntüsü. Düğmeyi/öğeyi bul, merkezini hesapla ve click bloğu ver. Bulamazsan click yazma, sadece 'bulamadım' de.",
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
      if ("target" in a && a.target) step(`Hedef bulundu: ${a.target}${"x" in a && a.x !== undefined ? ` (${a.x}, ${a.y})` : ""}`, "target");
      const r = await runAction(a, { sec, session: s.id, model: modelName, cwd: s.worktree, signal, step, proposals: deps.proposals });
      if (r.status === "proposed") {
        // Öneri kullanıcı kararını bekler; döngü burada durur, model kendi kendine "yazıldı" sanmaz.
      } else if (r.status === "executed") {
        executed = true;
        step(`${a.action} gönderildi${r.output ? `: ${r.output.split("\n")[0].slice(0, 120)}` : ""}`, "action");
      } else if (r.status === "error") step(`${a.action} hata: ${r.message}`, "error");
      else if (r.status === "denied") step(r.message, "deny");
      emit("action", { action: a, result: r });
      results.push(`${a.action}: ${r.status} — ${r.message}${r.output ? `\n${r.output.slice(0, 2000)}` : ""}`);
    }
    if (signal.aborted || (!executed && !(screenRequested && cap))) break;
    if (screenRequested && cap && !executed) {
      messages.push(
        { role: "assistant", content: out },
        {
          role: "user",
          content: "İşte ekran görüntüsü. Düğmeyi/öğeyi bul, merkezini hesapla ve click bloğu ver. Bulamazsan click yazma, sadece 'bulamadım' de.",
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
  });
  const messages: ChatMsg[] = [
    { role: "system", content: sys + "\nBu bir karşılaştırma çalıştırması: sadece cevabını ve gerekirse file_write eylemlerini ver." },
    { role: "user", content: o.text },
  ];
  let answer = "";
  for await (const ev of streamChat(o.provider, o.model, messages, o.signal)) {
    if (ev.type === "token") {
      answer += ev.text;
      o.onToken?.(ev.text);
    }
  }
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
    });
    if (r.status === "proposed" && r.proposal) proposals.push({ id: r.proposal, path: a.path });
    else skipped.push(`file_write ${a.path}: ${r.message}`);
  }
  if (skippedScreens) skipped.push("screen (çoklu çalıştırmada ekran istenmez)");
  return { answer, proposals, skipped, invalid };
}
