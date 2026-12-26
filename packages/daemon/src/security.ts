import { realpathSync } from "node:fs";
import { basename, isAbsolute, join, normalize, resolve } from "node:path";
import { DATA_DIR, HOME_DIR } from "./config";
import { audit } from "./audit";
import { redact } from "./redact";
import type { Db, PermissionRow } from "./db";
import { getSetting, setSetting } from "./db";
import { classifyActionRisk, type ActionRiskTier } from "./safety";

/** Kalkan butonu döngüsü (OpenChamber izin modeli). */
export const MODES = ["ask", "safety_net", "accept_all"] as const;
export type Mode = (typeof MODES)[number];
export const MODE_LABEL: Record<Mode, string> = {
  ask: "Her sefer sor",
  safety_net: "Güvenlik Ağı",
  accept_all: "Hepsini kabul et",
};

export type ActionKind = "click" | "type" | "scroll" | "exec" | "file_write" | "mcp" | "mouse_move" | "info";

/** Varsayılan DENY — hiçbir mod bunları açamaz. Veri dizini (API anahtarı .env, dive.db) dahil. */
const DENY_DIRS = [...[".config", ".ssh", ".gnupg"].map((d) => join(HOME_DIR, d)), DATA_DIR];

function canonical(p: string): string {
  const abs = normalize(isAbsolute(p) ? p : resolve(p));
  try {
    return realpathSync(abs);
  } catch {
    return abs; // henüz yok (file_write) — normalize edilmiş yol yeterli
  }
}

export function isDeniedPath(p: string): boolean {
  const expanded = p.replace(/^~(?=\/|$)/, HOME_DIR);
  for (const cand of new Set([normalize(resolve(expanded)), canonical(expanded)])) {
    if (DENY_DIRS.some((d) => cand === d || cand.startsWith(d + "/"))) return true;
    const b = basename(cand);
    if (b === ".env" || b.startsWith(".env.")) return true;
  }
  return false;
}

/** Komut metninde DENY yolu geçiyor mu? (exec için kaba ama güvenli tarafta kalan kontrol) */
export function commandTouchesDenied(cmd: string): string | null {
  const tokens = cmd.match(/(?:~|\$HOME|\/)[^\s'";|&<>()]*/g) ?? [];
  for (const raw of tokens) {
    const t = raw.trim().replace(/^\$HOME/, HOME_DIR);
    if (isDeniedPath(t)) return t;
  }
  if (/(^|[\s/'"=])\.(ssh|gnupg|config)(\/|\s|$|['"])/.test(cmd)) return "~/.config|~/.ssh|~/.gnupg";
  if (/(^|[\s/'"=])\.env(\.[\w-]+)?(\s|$|['"])/.test(cmd)) return ".env";
  return null;
}

/** Güvenlik Ağı modunda kartsız geçen salt-okunur komutlar. */
const SAFE_EXEC = /^(ls|pwd|cat|head|tail|wc|git (status|diff|log|show|branch)|echo|which|stat|file|grep|rg|find)(\s|$)/;
export const DANGER =
  /(\brm\s+-[a-z]*r|\bsudo\b|\bdd\b|\bmkfs|\bchmod\s+-R|\bchown\b|>\s*\/dev\/|\bcurl\b|\bwget\b|\bssh\b|\bscp\b|:\(\)\s*\{|\bshutdown\b|\breboot\b|git\s+push)/;

export type Decision = "allow" | "deny" | "auto" | "timeout";
type Waiter = { resolve: (d: Decision) => void; timer: ReturnType<typeof setTimeout> };

export type PermissionCard = {
  id: string;
  session_id: string | null;
  action: ActionKind;
  summary: string;
  detail: string;
  danger: boolean;
  created_at: number;
};

export class Security {
  private waiters = new Map<string, Waiter>();
  private live = false; // canlı mod HER açılışta kapalı başlar
  constructor(
    private db: Db,
    private broadcast: (ev: string, data: unknown) => void,
    private timeoutMs = 120_000,
  ) {}

  get mode(): Mode {
    const m = getSetting<string>(this.db, "permission_mode", "ask");
    return (MODES as readonly string[]).includes(m) ? (m as Mode) : "ask";
  }
  setMode(m: Mode) {
    setSetting(this.db, "permission_mode", m);
    audit({ model: null, action: "izin_modu", command: m, result: MODE_LABEL[m] });
    this.broadcast("mode", { mode: m });
  }
  cycleMode(): Mode {
    const next = MODES[(MODES.indexOf(this.mode) + 1) % MODES.length];
    this.setMode(next);
    return next;
  }

  get liveMode() {
    return this.live;
  }
  setLive(on: boolean) {
    this.live = on;
    audit({ model: null, action: "canli_mod", command: on ? "aç" : "kapat", result: on ? "CANLI" : "dry-run" });
    this.broadcast("live", { live: on });
  }

  pending(): PermissionCard[] {
    return this.db
      .query<PermissionRow, []>("SELECT * FROM permissions WHERE decision = 'pending' ORDER BY created_at")
      .all()
      .map((r) => ({ ...r, action: r.action as ActionKind, danger: DANGER.test(r.detail) }));
  }

  history(limit = 50) {
    return this.db.query<PermissionRow, [number]>("SELECT * FROM permissions ORDER BY created_at DESC LIMIT ?").all(limit);
  }

  /** Mod + işlem türüne göre kart gerekli mi? Tehlikeli komut her modda sorulur (SafetyPolicy: forbidden/consequential). */
  needsCard(action: ActionKind, detail: string): boolean {
    const m = this.mode;
    if (action === "mouse_move") return false; // zararsız konumlandırma; yine de canlı mod şartı var
    // Vision döngüsünün kaydırma adımı: geri alınabilir ama ekranı kaydırır → her modda sorulur.
    if (action === "scroll") return true;
    if (DANGER.test(detail)) return true;
    const risk = classifyActionRisk({
      action,
      command: action === "exec" ? detail : undefined,
      text: action === "type" ? detail : undefined,
    });
    if (risk === "forbidden" || risk === "consequential") return true; // accept_all dahil her modda onay
    if (m === "accept_all") return false;
    if (m === "safety_net" && action === "exec") return !SAFE_EXEC.test(detail.trim()) || /[;&|`$><]/.test(detail);
    return true;
  }

  /**
   * İzin iste. Kart yayınlanır; kullanıcı İzin ver / Reddet der.
   * Reddet / zaman aşımı / iptal → işlem ÇALIŞTIRILMAZ.
   */
  async request(opts: {
    action: ActionKind;
    summary: string;
    detail: string;
    session?: string | null;
    signal?: AbortSignal;
    risk?: ActionRiskTier;
    /**
     * Kartı moddan BAĞIMSIZ zorunlu kıl (accept_all dahil). Vision döngüsü her adım için bunu kullanır:
     * model kaynaklı girdi mod ayarına bakmadan her zaman kullanıcıya sorulur.
     * Verilmezse eski davranış birebir aynı kalır.
     */
    force?: boolean;
  }): Promise<Decision> {
    const detail = redact(opts.detail);
    const id = crypto.randomUUID();
    const now = Date.now();
    const mode = this.mode;
    const forced = opts.force === true || opts.risk === "forbidden" || opts.risk === "consequential";
    if (!forced && !this.needsCard(opts.action, opts.detail)) {
      this.db.run(
        "INSERT INTO permissions(id, session_id, action, summary, detail, decision, mode, created_at, decided_at) VALUES(?,?,?,?,?,?,?,?,?)",
        [id, opts.session ?? null, opts.action, opts.summary, detail, "auto", mode, now, now],
      );
      return "auto";
    }
    this.db.run(
      "INSERT INTO permissions(id, session_id, action, summary, detail, decision, mode, created_at) VALUES(?,?,?,?,?,?,?,?)",
      [id, opts.session ?? null, opts.action, opts.summary, detail, "pending", mode, now],
    );
    const card: PermissionCard = {
      id,
      session_id: opts.session ?? null,
      action: opts.action,
      summary: opts.summary,
      detail,
      danger: DANGER.test(detail),
      created_at: now,
    };
    return new Promise<Decision>((res) => {
      const timer = setTimeout(() => this.finish(id, "timeout"), this.timeoutMs);
      this.waiters.set(id, { resolve: res, timer });
      opts.signal?.addEventListener("abort", () => this.finish(id, "deny"), { once: true });
      this.broadcast("permission", card);
    });
  }

  /** UI'dan gelen karar. */
  decide(id: string, decision: "allow" | "deny"): boolean {
    return this.finish(id, decision);
  }

  private finish(id: string, d: Decision): boolean {
    const row = this.db.query<PermissionRow, [string]>("SELECT * FROM permissions WHERE id = ?").get(id);
    if (!row || row.decision !== "pending") return false;
    this.db.run("UPDATE permissions SET decision = ?, decided_at = ? WHERE id = ?", [d, Date.now(), id]);
    this.broadcast("permission_resolved", { id, decision: d });
    const w = this.waiters.get(id);
    if (w) {
      clearTimeout(w.timer);
      this.waiters.delete(id);
      w.resolve(d);
    }
    return true;
  }
}

export const isAllowed = (d: Decision) => d === "allow" || d === "auto";
export const decisionText = (d: Decision) =>
  ({ allow: "izin verildi", auto: "otomatik izin", deny: "reddedildi", timeout: "zaman aşımı (reddedildi)" })[d];
