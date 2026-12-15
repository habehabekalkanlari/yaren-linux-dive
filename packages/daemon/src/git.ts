import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { WORKTREE_ROOT } from "./config";
import { run } from "./desktop";
import { redact } from "./redact";

export async function git(cwd: string, args: string[], timeoutMs = 15_000) {
  return run(["git", "-C", cwd, ...args], { timeoutMs, env: { GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" } });
}

export function slugify(s: string) {
  const map: Record<string, string> = { ç: "c", ğ: "g", ı: "i", ö: "o", ş: "s", ü: "u", İ: "i" };
  const slug = s
    .toLowerCase()
    .replace(/[çğıöşüİ]/g, (c) => map[c] ?? c)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug || "gorev";
}

export async function repoRoot(path: string): Promise<string | null> {
  const r = await git(path, ["rev-parse", "--show-toplevel"]);
  return r.code === 0 ? r.stdout.trim() : null;
}

/**
 * ~/Yaren-Worktrees/<gorev>/repo  ← git worktree (yaren/<gorev> dalı)
 * ~/Yaren-Worktrees/<gorev>/session.json, diff.patch
 * Ana repo kirletilmez: tüm ajan yazmaları worktree'ye gider.
 */
export async function createWorktree(project: string, task: string) {
  const root = await repoRoot(project);
  if (!root) throw new Error(`Git deposu değil: ${project}`);
  let slug = slugify(task);
  let dir = join(WORKTREE_ROOT, slug);
  for (let i = 2; existsSync(dir); i++) dir = join(WORKTREE_ROOT, `${slug}-${i}`);
  slug = basename(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const wt = join(dir, "repo");
  const branch = `yaren/${slug}`;
  const head = await git(root, ["rev-parse", "--verify", "HEAD"]);
  const args = head.code === 0 ? ["worktree", "add", "-b", branch, wt, "HEAD"] : ["worktree", "add", "--orphan", "-b", branch, wt];
  const r = await git(root, args, 60_000);
  if (r.code !== 0) throw new Error(`worktree oluşturulamadı: ${r.stderr.trim().slice(0, 300)}`);
  return { slug, dir, worktree: wt, branch, root };
}

export type GitStatus = {
  ok: boolean;
  path: string;
  branch?: string;
  files: { path: string; x: string; y: string }[];
  diff: string;
  error?: string;
};

export async function status(path: string): Promise<GitStatus> {
  const p = resolve(path);
  if (!existsSync(p)) return { ok: false, path: p, files: [], diff: "", error: "Yol yok" };
  const s = await git(p, ["status", "--porcelain=v1", "-b", "-uall"]);
  if (s.code !== 0) return { ok: false, path: p, files: [], diff: "", error: "Git deposu değil" };
  const lines = s.stdout.split("\n").filter(Boolean);
  const branch = lines[0]?.startsWith("## ") ? lines.shift()!.slice(3).split("...")[0] : undefined;
  const files = lines.map((l) => ({ x: l[0], y: l[1], path: l.slice(3) }));
  return { ok: true, path: p, branch, files, diff: await fullDiff(p) };
}

/** İzlenen değişiklikler + izlenmeyen dosyalar (intent-to-add olmadan) tek patch. */
export async function fullDiff(path: string): Promise<string> {
  const d = await git(path, ["diff", "HEAD", "--no-color", "--no-ext-diff"]);
  let out = d.code === 0 ? d.stdout : (await git(path, ["diff", "--no-color", "--no-ext-diff"])).stdout;
  const u = await git(path, ["ls-files", "--others", "--exclude-standard", "-z"]);
  for (const f of u.stdout.split("\0").filter(Boolean).slice(0, 50)) {
    const nd = await git(path, ["diff", "--no-color", "--no-index", "--", "/dev/null", f]);
    out += nd.stdout;
  }
  return redact(out.length > 400_000 ? out.slice(0, 400_000) + "\n…(diff kısaltıldı)\n" : out);
}

/** session.json + diff.patch: uygulama kapansa da oturum ve diff diskten geri gelir. */
export async function snapshotSession(dir: string, worktree: string | null, data: unknown) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, "session.json"), JSON.stringify(data, null, 2), { mode: 0o600 });
  if (worktree && existsSync(worktree)) writeFileSync(join(dir, "diff.patch"), await fullDiff(worktree), { mode: 0o600 });
}

export function readSnapshotDiff(dir: string): string | null {
  const f = join(dir, "diff.patch");
  return existsSync(f) ? readFileSync(f, "utf8") : null;
}
