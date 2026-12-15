import { audit } from "./audit";
import {
  execInput,
  inputCommandText,
  planClick,
  planMouseMove,
  planType,
  readScreenGeometry,
  type Button,
  type InputPlan,
  type ScreenGeometry,
} from "./desktop";
import { callTool } from "./mcp";
import type { Proposals } from "./proposals";
import { sandboxExec } from "./sandbox";
import { commandTouchesDenied, decisionText, isAllowed, type ActionKind, type Security } from "./security";

export type Action =
  | { action: "mouse_move"; x?: number; y?: number; center?: boolean; target?: string }
  | { action: "click"; x?: number; y?: number; center?: boolean; button?: Button; target?: string }
  | { action: "type"; text: string; target?: string }
  | { action: "exec"; command: string }
  | { action: "file_write"; path: string; content: string }
  | { action: "mcp"; server: string; tool: string; args?: unknown };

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
};

export function validateAction(raw: any): Action | null {
  if (!raw || typeof raw !== "object") return null;
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 20000;
  switch (raw.action) {
    case "mouse_move":
      // {"action":"mouse_move","center":true} → ekran merkezi (kscreen-doctor -o; okunamazsa 1152,648)
      if (raw.center === true) return { action: "mouse_move", center: true, target: str(raw.target) };
      return num(raw.x) && num(raw.y) ? { action: "mouse_move", x: raw.x, y: raw.y, target: str(raw.target) } : null;
    case "click": {
      const button = ["left", "right", "middle"].includes(raw.button) ? raw.button : "left";
      if (raw.center === true) return { action: "click", center: true, button, target: str(raw.target) };
      if ((raw.x !== undefined || raw.y !== undefined) && !(num(raw.x) && num(raw.y))) return null;
      return { action: "click", x: raw.x, y: raw.y, button, target: str(raw.target) };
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
  }
  return null;
}
const str = (v: unknown) => (typeof v === "string" ? v.slice(0, 200) : undefined);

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
  // 0) Otomatik ekran okuma: her fare eyleminden önce kscreen-doctor -o (okunamazsa 2304x1296 → merkez 1152,648).
  //    Ekranın merkezine gitmek isteyen eylem (center:true) koordinatını buradan alır; 1920x1080 varsayılmaz.
  let act: Action = a;
  let geo: ScreenGeometry | undefined;
  if (a.action === "mouse_move" || a.action === "click") {
    geo = await readScreenGeometry();
    if (a.center) {
      act = { ...a, x: geo.centerX, y: geo.centerY, center: undefined };
      ctx.step?.(
        `Ekran okundu: ${geo.width}x${geo.height} (${geo.source}) → merkez (${geo.centerX}, ${geo.centerY})`,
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

  // 3) İzin kartı
  const decision = await ctx.sec.request({ action: d.kind, summary: d.summary, detail: d.detail, session: ctx.session, signal: ctx.signal });
  if (!isAllowed(decision)) {
    log(decisionText(decision), decision);
    ctx.step?.(`${d.summary}: ${decisionText(decision)}`, "deny");
    return { status: "denied", message: `${d.summary} — ${decisionText(decision)}. Çalıştırılmadı.` };
  }

  // 4) Çalıştır
  try {
    let output = "";
    if (plans.length) {
      await execInput(plans, { signal: ctx.signal, geometry: geo }); // yumuşak fare: 20 adım × 15 ms, adım başı ayrı ydotool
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
    case "mcp":
      return { kind: "mcp", summary: `MCP aracı: ${a.server}/${a.tool}`, detail: JSON.stringify(a.args ?? {}, null, 2).slice(0, 2000) };
  }
}
