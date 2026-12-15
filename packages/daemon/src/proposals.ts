import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { audit } from "./audit";
import type { Db, ProposalRow } from "./db";
import { run } from "./desktop";
import { redact } from "./redact";
import { isDeniedPath } from "./security";

/**
 * Dosya değişikliği önerileri. Ajan dosyaya DOĞRUDAN yazmaz:
 *   file_write → öneri (pending) + diff → Git Diff sekmesinde [Kabul Et] / [Reddet]
 *   Kabul Et → izin kartı onaylanırsa dosyaya yazılır + audit
 *   Reddet   → dosya değişmez + audit "reddedildi"
 */
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const readOr = (p: string) => (existsSync(p) ? readFileSync(p, "utf8") : null);

export function resolveInWorktree(worktree: string, p: string): { ok: true; abs: string; rel: string } | { ok: false; error: string } {
  const abs = isAbsolute(p) ? resolve(p) : resolve(worktree, p);
  const rel = relative(worktree, abs);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return { ok: false, error: `Worktree dışına yazılamaz: ${p}` };
  if (isDeniedPath(abs)) return { ok: false, error: `Yasak yol (varsayılan DENY): ${p}` };
  if (rel.split("/").includes(".git")) return { ok: false, error: ".git içine yazılamaz" };
  return { ok: true, abs, rel };
}

/** İki metin arasında birleşik diff (git diff --no-index; harici bağımlılık yok). */
export async function unifiedDiff(rel: string, oldText: string | null, newText: string): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "yaren-diff-"));
  try {
    const a = join(dir, "a");
    const b = join(dir, "b");
    writeFileSync(a, oldText ?? "");
    writeFileSync(b, newText);
    const r = await run(["git", "diff", "--no-index", "--no-color", "--no-ext-diff", oldText === null ? "/dev/null" : a, b], { timeoutMs: 10_000 });
    const skip = /^(diff --git|index |--- |\+\+\+ |new file mode)/;
    const body = r.stdout.split("\n").filter((l) => !skip.test(l));
    const header = [
      `diff --git a/${rel} b/${rel}`,
      ...(oldText === null ? ["new file mode 100644"] : []),
      `--- ${oldText === null ? "/dev/null" : `a/${rel}`}`,
      `+++ b/${rel}`,
    ];
    return [...header, ...body].join("\n").trimEnd() + "\n";
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

type CreateOpts = { session: string; worktree: string; path: string; content: string; model: string | null; runId?: string | null; held?: boolean };
type Fail = { ok: false; error: string };

export class Proposals {
  constructor(
    private db: Db,
    private broadcast: (ev: string, d: unknown) => void,
  ) {}

  get(id: string) {
    return this.db.query<ProposalRow, [string]>("SELECT * FROM proposals WHERE id = ?").get(id) ?? null;
  }

  /** İçerik hariç liste (hafif). all=false → sadece bekleyenler. */
  list(sessionId: string, all = false) {
    const q = all
      ? "SELECT * FROM proposals WHERE session_id = ? AND status != 'held' ORDER BY created_at"
      : "SELECT * FROM proposals WHERE session_id = ? AND status = 'pending' ORDER BY created_at";
    return this.db.query<ProposalRow, [string]>(q).all(sessionId).map(({ new_content: _c, ...p }) => p);
  }

  /** Öneri oluştur. Dosyaya DOKUNMAZ. Aynı dosyada bekleyen eski öneri varsa yerine geçer. */
  async create(o: CreateOpts): Promise<{ ok: true; id: string; path: string; diff: string } | Fail> {
    const r = resolveInWorktree(o.worktree, o.path);
    if (!r.ok) return r;
    const old = readOr(r.abs);
    if (old === o.content) return { ok: false, error: `Değişiklik yok: ${r.rel}` };
    const diff = redact(await unifiedDiff(r.rel, old, o.content));
    const now = Date.now();
    if (!o.runId) {
      this.db.run(
        "UPDATE proposals SET status = 'discarded', decided_at = ? WHERE session_id = ? AND path = ? AND status = 'pending' AND run_id IS NULL",
        [now, o.session, r.rel],
      );
    }
    const id = crypto.randomUUID();
    this.db.run(
      "INSERT INTO proposals(id, session_id, run_id, path, old_hash, new_content, diff, status, model, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
      [id, o.session, o.runId ?? null, r.rel, old === null ? null : sha(old), o.content, diff, o.held ? "held" : "pending", o.model, now],
    );
    audit({
      model: o.model,
      action: "file_write",
      command: r.rel,
      result: o.held ? "öneri (çoklu çalıştırma, seçim bekleniyor)" : "öneri oluşturuldu — Kabul/Reddet bekleniyor",
      session: o.session,
    });
    if (!o.held) this.broadcast("proposals", { session: o.session });
    return { ok: true, id, path: r.rel, diff };
  }

  /** Reddet: dosya değişmez. */
  reject(id: string): { ok: true } | Fail {
    const p = this.get(id);
    if (!p || p.status !== "pending") return { ok: false, error: "Öneri yok ya da zaten karara bağlandı" };
    this.db.run("UPDATE proposals SET status = 'rejected', decided_at = ? WHERE id = ?", [Date.now(), id]);
    audit({ model: p.model, action: "file_write", command: p.path, result: "reddedildi (dosya değişmedi)", decision: "deny", session: p.session_id });
    this.broadcast("proposals", { session: p.session_id });
    return { ok: true };
  }

  /** İzin kartı reddedildi/zaman aşımı → öneri bekler, dosya değişmez. */
  auditDenied(p: ProposalRow, decision: string) {
    audit({ model: p.model, action: "file_write", command: p.path, result: `yazılmadı: izin kartı ${decision}`, decision, session: p.session_id });
  }

  /**
   * Kabul Et: çağıran izin kartı onayını almış olmalı. Dosya, öneri anındaki hâlinden farklıysa
   * (başka biri değiştirdi) yazılmaz — sessiz ezme yok.
   */
  apply(id: string, worktree: string, decision: string): { ok: true; path: string } | Fail {
    const p = this.get(id);
    if (!p || p.status !== "pending") return { ok: false, error: "Öneri yok ya da zaten karara bağlandı" };
    const r = resolveInWorktree(worktree, p.path);
    if (!r.ok) return r;
    const cur = readOr(r.abs);
    if ((cur === null ? null : sha(cur)) !== p.old_hash) {
      audit({ model: p.model, action: "file_write", command: p.path, result: "yazılmadı: dosya öneriden sonra değişmiş", decision: "deny", session: p.session_id });
      return { ok: false, error: "Dosya öneriden sonra değişmiş; yazılmadı. Yeniden öneri iste." };
    }
    mkdirSync(dirname(r.abs), { recursive: true });
    writeFileSync(r.abs, p.new_content);
    this.db.run("UPDATE proposals SET status = 'accepted', decided_at = ? WHERE id = ?", [Date.now(), id]);
    audit({ model: p.model, action: "file_write", command: p.path, result: `kabul edildi, yazıldı (${p.new_content.length} karakter)`, decision, session: p.session_id });
    this.broadcast("proposals", { session: p.session_id });
    return { ok: true, path: p.path };
  }

  /** Çoklu çalıştırma: seçilen sonucun önerileri Kabul/Reddet'e açılır; diğerleri atılır (asla yazılmaz). */
  promoteRun(sessionId: string, keepRun: string, dropRuns: string[]) {
    const now = Date.now();
    this.db.run("UPDATE proposals SET status = 'pending' WHERE session_id = ? AND run_id = ? AND status = 'held'", [sessionId, keepRun]);
    for (const r of dropRuns) {
      this.db.run("UPDATE proposals SET status = 'discarded', decided_at = ? WHERE session_id = ? AND run_id = ? AND status = 'held'", [now, sessionId, r]);
    }
    this.broadcast("proposals", { session: sessionId });
  }

  runDiffs(runId: string) {
    return this.db.query<ProposalRow, [string]>("SELECT * FROM proposals WHERE run_id = ? ORDER BY created_at").all(runId).map(({ new_content: _c, ...p }) => p);
  }

  pendingCount(sessionId: string) {
    return this.db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM proposals WHERE session_id = ? AND status = 'pending'").get(sessionId)?.n ?? 0;
  }
}
