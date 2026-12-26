import { fetchWeather, webSearch } from "./web";
import { audit } from "./audit";
import { guideAgentSpeechText, runGuideFlow, type GuideResult } from "./guide";
import type { PressServiceLike } from "./press";
import type { ReadServiceLike } from "./read";
import type { TypeServiceLike } from "./type";
import { taskPlanMessage, validateTaskSteps, type TaskServiceLike, type TaskStep } from "./task";
import {
  execInput,
  inputCommandText,
  isHyprlandSession,
  logicalToPhysical,
  planClick,
  planMouseMove,
  planType,
  readScreenGeometry,
  screenScale,
  type Button,
  type InputPlan,
  type ScreenGeometry,
} from "./desktop";
import { hyprExecInput } from "./hypr-input";
import { callTool } from "./mcp";
import type { Proposals } from "./proposals";
import { sandboxExec } from "./sandbox";
import { classifyActionRisk } from "./safety";
import { commandTouchesDenied, decisionText, isAllowed, type ActionKind, type Security } from "./security";

export type Action =
  | { action: "mouse_move"; x?: number; y?: number; center?: boolean; target?: string; coord?: CoordSpace }
  | { action: "click"; x?: number; y?: number; center?: boolean; button?: Button; target?: string; coord?: CoordSpace }
  | { action: "type"; text: string; target?: string }
  | { action: "exec"; command: string }
  | { action: "file_write"; path: string; content: string }
  | { action: "mcp"; server: string; tool: string; args?: unknown }
  | { action: "weather"; city?: string }
  | { action: "web_search"; query: string }
  | { action: "guide_element"; query: string }
  | { action: "press_element"; query: string }
  | { action: "type_element"; query: string; text: string; enter?: boolean }
  | { action: "read_element"; query: string }
  | { action: "read_window"; title?: string }
  | { action: "run_task"; steps: TaskStep[] };

/**
 * Koordinat uzayı — TEK KAYNAK. Model eyleme ne yazdıysa sistem onu uygular, çift çeviri yapmaz:
 *  - "logical" (VARSAYILAN): x,y MANTIKSAL ekran pikseli (2304x1296). Yalnızca × ekran ölçeği (1.25) → fiziksel.
 *  - "image": x,y EKRAN GÖRÜNTÜSÜ pikseli (1280x720). Görüntü → mantıksal (× 2304/1280) → fiziksel (×1.25), tek zincir.
 */
export type CoordSpace = "logical" | "image";

export type ActionResult = {
  status: "executed" | "dry_run" | "denied" | "error" | "proposed";
  message: string;
  output?: string;
  plan?: string[];
  proposal?: string;
};

export type ActionCtx = {
  sec: Security;
  session: string | null;
  model: string | null;
  cwd: string | null; // worktree — ajan yazmaları yalnızca buraya
  signal?: AbortSignal;
  step?: (text: string, kind?: string) => void;
  proposals?: Proposals; // file_write → öneri (Kabul/Reddet)
  runId?: string | null; // çoklu çalıştırma: öneriler "held", seçilmezse asla yazılmaz
  allowExec?: boolean; // çoklu çalıştırmada false: yan etki yok
  instruction?: string; // kullanıcı talimatı (rutin gönderi yetkisi + risk kademesi için)
  routineSendAuthorized?: boolean; // isExplicitRoutineSendAuthorized (7 koşulun hepsi)
  guide?: (query: string) => Promise<{ result: GuideResult; speech: string }>; // Guide akışı (lookup + overlay + ses)
  speak?: (text: string) => void; // sesli geri bildirim (TTS)
  press?: PressServiceLike; // press_element: Guide + onay sorusu + bekleyen onay
  type?: TypeServiceLike; // type_element: Guide + onay sorusu + EditableText yazma
  read?: ReadServiceLike; // read_element/read_window: AT-SPI Text ile okuma (onay yok)
  task?: TaskServiceLike; // run_task: sıralı guide/press/type/read zinciri
};

export function validateAction(raw: any): Action | null {
  if (!raw || typeof raw !== "object") return null;
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 20000;
  switch (raw.action) {
    case "mouse_move":
      // {"action":"mouse_move","center":true} → ekran merkezi (kscreen-doctor -o; okunamazsa 1152,648)
      if (raw.center === true) return { action: "mouse_move", center: true, target: str(raw.target) };
      return num(raw.x) && num(raw.y)
        ? { action: "mouse_move", x: raw.x, y: raw.y, target: str(raw.target), coord: coordSpace(raw.coord) }
        : null;
    case "click": {
      const button = ["left", "right", "middle"].includes(raw.button) ? raw.button : "left";
      if (raw.center === true) return { action: "click", center: true, button, target: str(raw.target) };
      if ((raw.x !== undefined || raw.y !== undefined) && !(num(raw.x) && num(raw.y))) return null;
      return { action: "click", x: raw.x, y: raw.y, button, target: str(raw.target), coord: coordSpace(raw.coord) };
    }
    case "type":
      return typeof raw.text === "string" && raw.text.length > 0 && raw.text.length <= 5000 ? { action: "type", text: raw.text, target: str(raw.target) } : null;
    case "exec":
      return typeof raw.command === "string" && raw.command.trim() && raw.command.length <= 4000 ? { action: "exec", command: raw.command } : null;
    case "file_write":
      return typeof raw.path === "string" && typeof raw.content === "string" && raw.content.length <= 1_000_000
        ? { action: "file_write", path: raw.path, content: raw.content }
        : null;
    case "mcp":
      return typeof raw.server === "string" && typeof raw.tool === "string" ? { action: "mcp", server: raw.server, tool: raw.tool, args: raw.args } : null;
    case "weather":
      return { action: "weather", city: str(raw.city)?.trim() || undefined };
    case "web_search":
      return typeof raw.query === "string" && raw.query.trim() ? { action: "web_search", query: raw.query.trim().slice(0, 200) } : null;
    case "guide_element":
      return typeof raw.query === "string" && raw.query.trim() ? { action: "guide_element", query: raw.query.trim().slice(0, 200) } : null;
    case "press_element":
      return typeof raw.query === "string" && raw.query.trim() ? { action: "press_element", query: raw.query.trim().slice(0, 200) } : null;
    case "type_element": {
      if (typeof raw.query !== "string" || !raw.query.trim()) return null;
      if (typeof raw.text !== "string" || raw.text.length === 0 || raw.text.length > 5000) return null;
      const base = { action: "type_element" as const, query: raw.query.trim().slice(0, 200), text: raw.text };
      return raw.enter === true ? { ...base, enter: true } : base;
    }
    case "read_element":
      return typeof raw.query === "string" && raw.query.trim() ? { action: "read_element", query: raw.query.trim().slice(0, 200) } : null;
    case "read_window": {
      if (raw.title === undefined || raw.title === null) return { action: "read_window" };
      if (typeof raw.title !== "string") return null;
      const title = raw.title.trim().slice(0, 200);
      return title ? { action: "read_window", title } : { action: "read_window" };
    }
    case "run_task": {
      const steps = validateTaskSteps(raw.steps);
      return steps ? { action: "run_task", steps } : null;
    }
  }
  return null;
}
const str = (v: unknown) => (typeof v === "string" ? v.slice(0, 200) : undefined);
/** Model koordinat uzayını açıkça yazmadıysa MANTIKSAL kabul edilir (tek kaynak; çift çeviri yok). */
const coordSpace = (v: unknown): CoordSpace => (v === "image" ? "image" : "logical");

/** Girdi sürücüsü: Hyprland mı, KDE/ydotool mi? Tek karar noktası — testten enjekte edilebilir. */
export type InputDriver = "hyprland" | "ydotool";
export function inputDriver(
  env: Record<string, string | undefined> = process.env,
  hyprland: (env?: Record<string, string | undefined>) => boolean = isHyprlandSession,
): InputDriver {
  return hyprland(env) ? "hyprland" : "ydotool";
}

/**
 * Plan listesini seçilen sürücüye verir.
 *  - Hyprland: hyprctl dispatch / wlrctl / wtype (mantıksal px, ydotool'a dokunulmaz)
 *  - Diğerleri (KDE): mevcut execInput — ydotool göreli hareket + KWin imleç geri beslemesi, AYNEN korunur.
 */
export async function runInput(
  plans: InputPlan[],
  opts: {
    signal?: AbortSignal;
    geometry?: ScreenGeometry;
    scale?: number;
    expectTarget?: string;
    env?: Record<string, string | undefined>;
    /** Test kancası: seçilen sürücüyü gözlemlemek için. */
    execute?: { hyprland: typeof hyprExecInput; ydotool: typeof execInput };
    hyprland?: (env?: Record<string, string | undefined>) => boolean;
  } = {},
): Promise<void> {
  const exec = opts.execute ?? { hyprland: hyprExecInput, ydotool: execInput };
  if (inputDriver(opts.env, opts.hyprland) === "hyprland") {
    await exec.hyprland(plans, { signal: opts.signal, scale: opts.scale, expectTarget: opts.expectTarget });
    return;
  }
  await exec.ydotool(plans, { signal: opts.signal, geometry: opts.geometry, scale: opts.scale });
}

function inputPlans(a: Action): InputPlan[] {
  if (a.action === "mouse_move") {
    // çözümlenmiş (x,y) olmalı; center:true runAction içinde geometriden çözülür
    if (a.x === undefined || a.y === undefined) return [];
    return [planMouseMove(a.x, a.y)];
  }
  if (a.action === "click") return planClick(a.button ?? "left", a.x, a.y);
  if (a.action === "type") return [planType(a.text)];
  return [];
}

/**
 * Tek eylem kapısı. Sıra:
 *  1) DENY yolu → her modda reddedilir
 *  2) fare/klavye + canlı mod kapalı → DRY-RUN: sadece plan, hiçbir şey oynamaz
 *  3) izin kartı (moda göre) → Reddet/zaman aşımı → çalışmaz
 *  4) çalıştır → audit.log
 */
export async function runAction(a: Action, ctx: ActionCtx): Promise<ActionResult> {
  if (a.action === "run_task") {
    if (!ctx.task) return { status: "error", message: "Görev zinciri servisi hazır değil" };
    try {
      const r = await ctx.task.start(a.steps, { session: ctx.session ?? null, step: ctx.step, speak: ctx.speak });
      if (r.outcome === "awaiting") return { status: "proposed", message: r.message };
      if (r.outcome === "cancelled") return { status: "denied", message: r.message };
      if (r.outcome === "failed") return { status: "error", message: r.message };
      return { status: "executed", message: r.message };
    } catch (e: any) {
      return { status: "error", message: String(e?.message ?? e) };
    }
  }
  if (a.action === "weather") {
    try {
      const msg = await fetchWeather(a.city || "Istanbul");
      return { status: "executed", message: msg, output: msg };
    } catch (e: any) {
      return { status: "error", message: String(e?.message ?? e) };
    }
  }
  if (a.action === "web_search") {
    try {
      const hits = await webSearch(a.query, 5);
      const out = hits.length
        ? hits.map((h, i) => `${i + 1}. ${h.title}\n   ${h.snippet}\n   ${h.url}`).join("\n")
        : "Sonuç bulunamadı.";
      return { status: "executed", message: `${hits.length} sonuç bulundu`, output: out };
    } catch (e: any) {
      return { status: "error", message: String(e?.message ?? e) };
    }
  }
  if (a.action === "guide_element") {
    try {
      const r = ctx.guide
        ? await ctx.guide(a.query)
        : await runGuideFlow(a.query, { speechText: guideAgentSpeechText });
      return { status: "executed", message: r.speech, output: JSON.stringify(r.result) };
    } catch (e: any) {
      return { status: "error", message: String(e?.message ?? e) };
    }
  }
  if (a.action === "press_element") {
    if (!ctx.press) return { status: "error", message: "Basma servisi hazır değil" };
    try {
      const r = await ctx.press.request(a.query, ctx.session ?? null);
      if (r.status === "not_found") {
        ctx.step?.(r.message, "deny");
        ctx.speak?.(r.message);
        return { status: "error", message: r.message };
      }
      if (r.status === "not_pressable") {
        ctx.step?.(r.message, "deny");
        ctx.speak?.(r.message);
        return { status: "denied", message: r.message };
      }
      // Onay sorusu sohbete + sesli gider; basma kullanıcı yanıtına kadar beklemede.
      ctx.step?.(r.message, "confirm");
      ctx.speak?.(r.message);
      return { status: "proposed", message: r.message, output: r.output };
    } catch (e: any) {
      return { status: "error", message: String(e?.message ?? e) };
    }
  }
  if (a.action === "read_element" || a.action === "read_window") {
    if (!ctx.read) return { status: "error", message: "Okuma servisi hazır değil" };
    try {
      const r = a.action === "read_element" ? await ctx.read.element(a.query) : await ctx.read.window(a.title ?? null);
      if (r.status === "ok") {
        ctx.step?.(r.message, "action");
        ctx.speak?.(r.message);
        return { status: "executed", message: r.message, output: r.output };
      }
      ctx.step?.(r.message, "deny");
      ctx.speak?.(r.message);
      return { status: "error", message: r.message, output: r.output };
    } catch (e: any) {
      return { status: "error", message: String(e?.message ?? e) };
    }
  }
  if (a.action === "type_element") {
    if (!ctx.type) return { status: "error", message: "Yazma servisi hazır değil" };
    try {
      const r = await ctx.type.request(a.query, a.text, a.enter === true, ctx.session ?? null);
      if (r.status === "not_found") {
        ctx.step?.(r.message, "deny");
        ctx.speak?.(r.message);
        return { status: "error", message: r.message };
      }
      if (r.status === "not_writable") {
        ctx.step?.(r.message, "deny");
        ctx.speak?.(r.message);
        return { status: "denied", message: r.message };
      }
      // Onay sorusu sohbete + sesli gider; yazma kullanıcı yanıtına kadar beklemede.
      ctx.step?.(r.message, "confirm");
      ctx.speak?.(r.message);
      return { status: "proposed", message: r.message, output: r.output };
    } catch (e: any) {
      return { status: "error", message: String(e?.message ?? e) };
    }
  }
  // 0) Otomatik ekran okuma + mantıksal → fiziksel çeviri:
  //    Geometri kscreen-doctor -o'dan MANTIKSAL gelir (2304x1296, merkez 1152,648).
  //    ydotool mutlak koordinatı FİZİKSEL piksel ister → HER ZAMAN × ekran ölçeği (bu makinede 1.25:
  //    1152×1.25=1440, 648×1.25=810). Görüntü küçültme ölçeği (ör. 1280x720) bu çeviriye KARIŞTIRILMAZ.
  let act: Action = a;
  let geo: ScreenGeometry | undefined;
  let scale = 1;
  if (a.action === "mouse_move" || a.action === "click") {
    geo = await readScreenGeometry();
    scale = await screenScale();
    const toPhys = (x: number, y: number) => logicalToPhysical(x, y, scale);
    if (a.center) {
      const phys = toPhys(geo.centerX, geo.centerY);
      act = { ...a, x: phys.x, y: phys.y, center: undefined, coord: undefined };
      ctx.step?.(
        `Ekran okundu: ${geo.width}x${geo.height} mantıksal (${geo.source}) → merkez (${geo.centerX}, ${geo.centerY}) → fiziksel (${phys.x}, ${phys.y}) [ölçek ${scale}]`,
        "info",
      );
    } else if (a.x !== undefined && a.y !== undefined) {
      // Buraya gelen koordinat HER ZAMAN mantıksaldır (görüntü px ise agent.mapToScreen tek kez çevirmiştir).
      // Buradaki tek çeviri: mantıksal → fiziksel = × ekran ölçeği (1.25). Görüntü ölçeği burada ASLA kullanılmaz.
      const phys = toPhys(a.x, a.y);
      act = { ...a, x: phys.x, y: phys.y, coord: undefined };
      ctx.step?.(
        `Koordinat: mantıksal (${a.x}, ${a.y}) → fiziksel (${phys.x}, ${phys.y}) [ölçek ${scale}]`,
        "info",
      );
    } else if (!geo.ok) {
      ctx.step?.(`Ekran geometrisi okunamadı; varsayılan 2304x1296 / merkez (1152, 648) kullanılıyor`, "info");
    }
  }
  const d = describe(act);
  const log = (result: string, decision?: string) =>
    audit({ model: ctx.model, action: d.kind, command: d.detail, result, decision, mode: ctx.sec.mode, session: ctx.session });

  // 1) file_write ASLA doğrudan yazmaz: öneri olur → Git Diff'te Kabul Et / Reddet.
  if (a.action === "file_write") {
    if (!ctx.cwd || !ctx.session || !ctx.proposals) {
      log("reddedildi: worktree yok", "deny");
      return { status: "denied", message: "Dosya yazmak için önce bir worktree görevi oluştur (ana repo kirletilmez)." };
    }
    const r = await ctx.proposals.create({
      session: ctx.session,
      worktree: ctx.cwd,
      path: a.path,
      content: a.content,
      model: ctx.model,
      runId: ctx.runId ?? null,
      held: !!ctx.runId,
    });
    if (!r.ok) return { status: "denied", message: r.error };
    const msg = ctx.runId ? `Öneri hazır: ${r.path} (sonuç seçilirse Kabul/Reddet'e açılır)` : `Öneri hazır: ${r.path} — Git Diff'te Kabul Et / Reddet`;
    ctx.step?.(msg, "proposal");
    return { status: "proposed", message: msg, output: r.diff, proposal: r.id };
  }
  if (a.action === "exec" && ctx.allowExec === false) {
    log("çalıştırılmadı: çoklu çalıştırmada komut yok", "deny");
    return { status: "denied", message: "Çoklu çalıştırmada komut çalıştırılmaz; sonucu seçip tek başına çalıştır." };
  }
  if (a.action === "exec") {
    const hit = commandTouchesDenied(a.command);
    if (hit) {
      log(`reddedildi: DENY yolu (${hit})`, "deny");
      return { status: "denied", message: `Komut yasak yola dokunuyor (varsayılan DENY): ${hit}` };
    }
  }

  // 2) Dry-run
  const plans = inputPlans(act);
  if (plans.length && !ctx.sec.liveMode) {
    const plan = plans.map((p) => p.description);
    log(`dry-run: ${plan.join(" → ")}`, "dry_run");
    ctx.step?.(`Dry-run planı: ${plan.join(" → ")}`, "dry");
    return { status: "dry_run", message: "Dry-run: fare/klavye oynatılmadı, sadece plan gösterildi.", plan };
  }

  // 3) İzin kartı — SafetyPolicy risk kademesi: forbidden / consequential her modda onay ister
  const risk = classifyActionRisk({
    action: d.kind,
    command: a.action === "exec" ? a.command : undefined,
    text: a.action === "type" ? a.text : undefined,
    target: "target" in a ? a.target : undefined,
    instruction: ctx.instruction,
    routineSendAuthorized: ctx.routineSendAuthorized,
  });
  const decision = await ctx.sec.request({ action: d.kind, summary: d.summary, detail: d.detail, session: ctx.session, signal: ctx.signal, risk });
  if (!isAllowed(decision)) {
    log(decisionText(decision), decision);
    ctx.step?.(`${d.summary}: ${decisionText(decision)}`, "deny");
    return { status: "denied", message: `${d.summary} — ${decisionText(decision)}. Çalıştırılmadı.` };
  }

  // 4) Çalıştır
  try {
    let output = "";
    if (plans.length) {
      await runInput(plans, { signal: ctx.signal, geometry: geo, scale, expectTarget: "target" in a ? a.target : undefined });
      output = plans.map((p) => p.description).join(" → ");
    } else if (a.action === "exec") {
      const cwd = ctx.cwd ?? process.env.HOME!;
      const r = await sandboxExec(a.command, cwd, ctx.signal);
      output = `çıkış kodu ${r.code}\n${r.stdout}${r.stderr ? `\n[stderr]\n${r.stderr}` : ""}`;
    } else if (a.action === "mcp") {
      output = JSON.stringify(await callTool(a.server, a.tool, a.args), null, 2).slice(0, 8000);
    }
    log(`çalıştı (${decisionText(decision)}): ${output.slice(0, 300)}`, decision);
    return { status: "executed", message: `${d.summary} — çalıştı.`, output };
  } catch (e) {
    const msg = (e as Error).message;
    log(`hata: ${msg}`, decision);
    return { status: "error", message: msg };
  }
}

export function describe(a: Action): { kind: ActionKind; summary: string; detail: string } {
  switch (a.action) {
    case "mouse_move":
      return {
        kind: "mouse_move",
        summary: `Fareyi taşı${a.target ? ` → ${a.target}` : ""}`,
        detail: inputPlans(a).map(inputCommandText).join("\n") || "ekran merkezi",
      };
    case "click":
      return {
        kind: "click",
        summary: `Tıkla${a.target ? `: ${a.target}` : ""}`,
        detail: inputPlans(a).map(inputCommandText).join("\n") || "ekran merkezi",
      };
    case "type":
      return { kind: "type", summary: `Klavyeyle yaz (${a.text.length} karakter)${a.target ? ` → ${a.target}` : ""}`, detail: a.text };
    case "exec":
      return { kind: "exec", summary: "Komut çalıştır (sandbox, ağsız)", detail: a.command };
    case "file_write":
      return { kind: "file_write", summary: `Dosya yaz: ${a.path}`, detail: `${a.path}\n---\n${a.content.slice(0, 1500)}${a.content.length > 1500 ? "\n…" : ""}` };
    case "weather":
      return { kind: "info", summary: "Hava durumu", detail: a.city ?? "Istanbul" };
    case "web_search":
      return { kind: "info", summary: "Web araması", detail: a.query };
    case "guide_element":
      return { kind: "info", summary: `Ekranda göster: ${a.query}`, detail: a.query };
    case "press_element":
      return { kind: "info", summary: `Ekrandaki öğeye bas: ${a.query}`, detail: a.query };
    case "type_element":
      return {
        kind: "info",
        summary: `Ekrandaki alana yaz: ${a.query}`,
        detail: `${a.query}: ${a.text.slice(0, 200)}${a.enter ? " [Enter]" : ""}`,
      };
    case "read_element":
      return { kind: "info", summary: `Ekrandaki öğeyi oku: ${a.query}`, detail: a.query };
    case "read_window":
      return { kind: "info", summary: `Pencereyi oku${a.title ? `: ${a.title}` : " (aktif)"}`, detail: a.title ?? "aktif pencere" };
    case "run_task":
      return {
        kind: "info",
        summary: `Görev zinciri (${a.steps.length} adım)`,
        detail: taskPlanMessage(a.steps),
      };
    case "mcp":
      return { kind: "mcp", summary: `MCP aracı: ${a.server}/${a.tool}`, detail: JSON.stringify(a.args ?? {}, null, 2).slice(0, 2000) };
  }
}
