import { existsSync, readFileSync, readlinkSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { activeWindow, run, which, type ActiveWindow } from "./desktop";

/**
 * Context-sniffer — tek çağrıda 4 veri (<30ms sıcak yol):
 *   1) aktif pencere başlığı + appClass + pid  (KWin betiği + journal; önbellekten)
 *   2) /proc/<pid>/cwd
 *   3) seçili metin (Primary Selection: wl-paste --primary --no-newline; yoksa "")
 *   4) git branch + dirtyFiles (cwd'de .git varsa)
 * KDE + Wayland gerçeği: GNOME Eval / xdotool / xwininfo / mss YOK.
 * Pencere okunamazsa "Pencere okunamadı" denir; uydurulmaz.
 */
export type ContextPayload = {
  timestamp: number;
  windowTitle: string;
  appClass: string;
  pid: number;
  cwd: string;
  selectedText: string;
  gitBranch?: string;
  dirtyFiles?: string[];
};

/* ------------------------------ Pencere watcher'ı (KWin betiği + journal) ------------------------------ */

const SELF_APPS = new Set(["io.yaren.linuxdive", "yaren linux dive", "electron"]);
const isSelf = (w: ActiveWindow) => w.ok && (SELF_APPS.has(w.app.toLowerCase()) || w.pid === process.ppid);

let watcherWin: ActiveWindow | null = null;
let lastForeign: { win: ActiveWindow & { ok: true }; at: number } | null = null;
let watcher: { name: string; file: string; journal: ReturnType<typeof Bun.spawn> } | null = null;
let watcherStarting: Promise<void> | null = null;

function noteWindow(w: ActiveWindow) {
  watcherWin = w;
  if (w.ok && !isSelf(w)) lastForeign = { win: w, at: Date.now() };
}

/**
 * Bellekteki son aktif pencere başlığı (watcher'dan, <1ms). Süreç/journalk başlatmaz.
 * KDE Wayland'de AT-SPI pencere düğümleri ACTIVE/FOCUSED durumu vermediğinde yedek.
 */
export function cachedActiveWindowTitle(): string | null {
  if (watcherWin?.ok && watcherWin.title) return watcherWin.title;
  if (lastForeign && Date.now() - lastForeign.at < 10 * 60_000 && lastForeign.win.title) return lastForeign.win.title;
  return null;
}

async function kwinUnload(name: string) {
  await run(["gdbus", "call", "--session", "--dest", "org.kde.KWin", "--object-path", "/Scripting", "--method", "org.kde.kwin.Scripting.unloadScript", name], { timeoutMs: 2000 });
}

async function kwinRunScript(name: string, file: string): Promise<boolean> {
  await kwinUnload(name);
  const load = await run(["gdbus", "call", "--session", "--dest", "org.kde.KWin", "--object-path", "/Scripting", "--method", "org.kde.kwin.Scripting.loadScript", file, name], { timeoutMs: 3000 });
  const id = load.stdout.match(/-?\d+/)?.[0];
  if (load.code !== 0 || !id || id === "-1") return false;
  const r = await run(["gdbus", "call", "--session", "--dest", "org.kde.KWin", "--object-path", `/Scripting/Script${id}`, "--method", "org.kde.kwin.Script.run"], { timeoutMs: 3000 });
  return r.code === 0;
}

/**
 * KWin betiği `workspace.windowActivated` sinyaline bağlanır ve her değişimde journal'a tek satır basar.
 * journalctl -f bu satırları anında daemon'a akıtır → pencere bilgisi bellekte hazır, okuma <1ms.
 */
export async function startWindowWatcher(): Promise<void> {
  if (watcher) return;
  if (process.env.YAREN_SNIFF_WATCHER === "0") return; // test kancası: watcher kapalı (fallback yol)
  if (process.env.XDG_SESSION_TYPE !== "wayland") return;
  if (!(process.env.XDG_CURRENT_DESKTOP || "").toUpperCase().includes("KDE")) return;
  if (!which("gdbus") || !which("journalctl")) return;
  if (watcherStarting) return watcherStarting;

  watcherStarting = (async () => {
    const token = `YAREN_CTXW_${crypto.randomUUID().slice(0, 8)}`;
    const name = `yaren-ctxw-${process.pid}`;
    const file = join(tmpdir(), `${name}.js`);
    writeFileSync(
      file,
      [
        "function yarenCtxEmit() {",
        "  var w = workspace.activeWindow;",
        "  var o = w ? { title: w.caption, app: String(w.resourceClass || w.resourceName || ''), pid: w.pid } : null;",
        `  print(${JSON.stringify(token)} + JSON.stringify(o));`,
        "}",
        "workspace.windowActivated.connect(yarenCtxEmit);",
        "yarenCtxEmit();",
      ].join("\n") + "\n",
    );
    const journal = Bun.spawn(["journalctl", "--user", "-f", "-n", "0", "-o", "cat", "--no-pager", "-g", token], {
      stdout: "pipe",
      stderr: "ignore",
    });
    (async () => {
      try {
        const dec = new TextDecoder();
        let buf = "";
        for await (const chunk of journal.stdout as ReadableStream<Uint8Array>) {
          buf += dec.decode(chunk, { stream: true });
          let i: number;
          while ((i = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, i);
            buf = buf.slice(i + 1);
            const at = line.indexOf(token);
            if (at < 0) continue;
            try {
              const d = JSON.parse(line.slice(at + token.length));
              noteWindow(
                d
                  ? { ok: true, title: String(d.title ?? ""), app: String(d.app ?? ""), pid: Number(d.pid ?? 0), source: "kwin-watcher" }
                  : { ok: false, error: "Pencere okunamadı (aktif pencere yok)" },
              );
            } catch (e) { console.warn(`[context-sniffer] pencere satırı çözümlenemedi: ${(e as Error).message}`); }
          }
        }
      } catch (e) { console.warn(`[context-sniffer] pencere akışı okunamadı: ${(e as Error).message}`); }
    })();
    await Bun.sleep(200); // journalctl -f aboneliği otursun (ilk satır kaçmasın)
    watcher = { name, file, journal };
    await kwinRunScript(name, file);
    await Bun.sleep(250);
    if (!watcherWin) await kwinRunScript(name, file); // ilk değer gelmediyse bir kez daha (yükleme yarışı)
  })().finally(() => {
    watcherStarting = null;
  });
  return watcherStarting;
}

export async function stopWindowWatcher() {
  if (watcher) {
    const { name, file, journal } = watcher;
    watcher = null;
    try { journal.kill(); } catch { /* journal zaten kapanmış olabilir */ }
    await kwinUnload(name);
    try { unlinkSync(file); } catch { /* geçici kural dosyası zaten silinmiş olabilir */ }
  }
  watcherWin = null;
  lastForeign = null;
}

async function waitWatcher(ms: number) {
  const t0 = Date.now();
  while (!watcherWin && Date.now() - t0 < ms) await Bun.sleep(10);
}

async function currentWindow(waitMs: number): Promise<ActiveWindow> {
  if (!watcher && !watcherStarting) void startWindowWatcher();
  if (watcher || watcherStarting) {
    if (!watcherWin && waitMs > 0) await waitWatcher(waitMs);
    if (watcherWin) {
      if (isSelf(watcherWin)) {
        return lastForeign && Date.now() - lastForeign.at < 10 * 60_000
          ? { ...lastForeign.win, source: "kwin-watcher (son yabancı pencere)" }
          : { ok: false, error: "Pencere okunamadı (odak Yaren'de, önceki pencere bilinmiyor)" };
      }
      return watcherWin;
    }
  }
  return activeWindow(); // watcher yok (KDE değil / kapalı): mevcut KWin betiği; o da yoksa "Pencere okunamadı"
}

/* ------------------------------ CWD (/proc/<pid>/cwd) ------------------------------ */

/** /proc/<pid>/cwd bir symlink'tir; okunamazsa boş string. */
export function cwdOfPid(pid: number): string {
  if (!Number.isInteger(pid) || pid <= 0) return "";
  try {
    return readlinkSync(`/proc/${pid}/cwd`).replace(/ \(deleted\)$/, "");
  } catch {
    return "";
  }
}

/* ------------------------------ Seçili metin (Primary Selection) ------------------------------ */

let wlPaste: boolean | null = null;

export async function readPrimarySelection(): Promise<string> {
  // Test kancası: gerçek pano/seçim okunmadan sabit değer döner (YAREN_PRIMARY_SELECTION="" → yok)
  const override = process.env.YAREN_PRIMARY_SELECTION;
  if (override !== undefined) return override.replace(/\0/g, "").slice(0, 8000);
  if (wlPaste === null) wlPaste = which("wl-paste");
  if (!wlPaste) return "";
  try {
    const r = await run(["wl-paste", "--primary", "--no-newline"], { timeoutMs: 250 });
    if (r.code !== 0) return "";
    return r.stdout.replace(/\0/g, "").slice(0, 8000);
  } catch {
    return "";
  }
}

/* ------------------------------ Git (branch + dirtyFiles) ------------------------------ */

type GitCache = { branch: string; dirty: string[]; at: number; pending?: Promise<void> };
const gitCaches = new Map<string, GitCache>();
const GIT_TTL_MS = 1500;

/** .git dizini ya da worktree `.git` dosyasından HEAD'in dal adını okur (spawn yok, <1ms). */
export function readGitBranchFast(cwd: string): string {
  try {
    let head = join(cwd, ".git", "HEAD");
    if (!existsSync(head)) {
      const dotGit = join(cwd, ".git");
      if (!existsSync(dotGit) || statSync(dotGit).isDirectory()) return "";
      const m = /^gitdir:\s*(.+)\s*$/m.exec(readFileSync(dotGit, "utf8"));
      if (!m) return "";
      const gitDir = resolve(cwd, m[1].trim());
      head = join(gitDir, "HEAD");
    }
    const raw = readFileSync(head, "utf8").trim();
    const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(raw);
    return ref ? ref[1] : ""; // detached HEAD → boş (git branch --show-current gibi)
  } catch {
    return "";
  }
}

function refreshGit(cwd: string): Promise<void> {
  const cur = gitCaches.get(cwd);
  if (cur?.pending) return cur.pending;
  const env = { GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };
  const pending = (async () => {
    const [b, s] = await Promise.all([
      run(["git", "-C", cwd, "branch", "--show-current"], { timeoutMs: 8000, env }),
      run(["git", "-C", cwd, "status", "--short"], { timeoutMs: 8000, env }),
    ]);
    const prev = gitCaches.get(cwd);
    const branch = b.code === 0 && b.stdout.trim() ? b.stdout.trim() : readGitBranchFast(cwd);
    const dirty = s.code === 0 ? s.stdout.split("\n").map((l) => l.trimEnd()).filter(Boolean) : (prev?.dirty ?? []);
    gitCaches.set(cwd, { branch, dirty, at: Date.now() });
  })().finally(() => {
    const c = gitCaches.get(cwd);
    if (c) c.pending = undefined;
  });
  gitCaches.set(cwd, { branch: cur?.branch ?? readGitBranchFast(cwd), dirty: cur?.dirty ?? [], at: cur?.at ?? 0, pending });
  return pending;
}

/** bütçe kadar bekle; git yavaşsa önbellekten (ya da HEAD'den) dön, yenileme arka planda sürer. */
async function gitInfo(cwd: string, budgetMs: number): Promise<{ branch: string; dirty: string[] }> {
  let c = gitCaches.get(cwd);
  const stale = !c || c.at === 0 || Date.now() - c.at > GIT_TTL_MS;
  if (stale) {
    const p = refreshGit(cwd);
    if (!c || c.at === 0) await Promise.race([p, Bun.sleep(budgetMs)]);
    c = gitCaches.get(cwd);
  }
  return { branch: c?.branch || readGitBranchFast(cwd), dirty: c?.dirty ?? [] };
}

/* ------------------------------ Tek çağrı: sniff ------------------------------ */

export type SniffOptions = {
  /** Test kancası: pencereyi KWin'e sormadan ver (pid/cwd testleri için). */
  window?: { title: string; appClass: string; pid: number };
  /** watcher ilk değeri için beklenecek süre (ms). Sıcak yolda bekleme yok. */
  waitWindowMs?: number;
  /** git ilk çağrıda en fazla bu kadar beklenir; yetişmezse arka planda yenilenir. */
  gitBudgetMs?: number;
  /** Test kancası: pano/seçim okumadan bu metni kullan. */
  selectedText?: string;
};

export async function sniffContext(opts: SniffOptions = {}): Promise<ContextPayload> {
  const timestamp = Date.now();
  const [win, selectedText] = await Promise.all([
    opts.window
      ? Promise.resolve<ActiveWindow>({ ok: true, title: opts.window.title, app: opts.window.appClass, pid: opts.window.pid, source: "override" })
      : currentWindow(opts.waitWindowMs ?? 1200),
    opts.selectedText !== undefined ? Promise.resolve(opts.selectedText) : readPrimarySelection(),
  ]);
  const w = win.ok
    ? { title: win.title, app: win.app, pid: win.pid }
    : { title: win.error.startsWith("Pencere okunamadı") ? win.error : `Pencere okunamadı (${win.error})`, app: "", pid: 0 };
  const cwd = w.pid > 0 ? cwdOfPid(w.pid) : "";
  const payload: ContextPayload = { timestamp, windowTitle: w.title, appClass: w.app, pid: w.pid, cwd, selectedText };
  if (cwd && existsSync(join(cwd, ".git"))) {
    const g = await gitInfo(cwd, opts.gitBudgetMs ?? 20);
    payload.gitBranch = g.branch;
    payload.dirtyFiles = g.dirty;
  }
  return payload;
}

/** Agent sistem istemine enjekte edilecek kısa bağlam bloğu. */
export function formatContextForPrompt(p: ContextPayload): string[] {
  const lines = [
    "Bağlam (context-sniffer, otomatik toplandı; uydurma değil):",
    `- Pencere: ${p.windowTitle}${p.appClass ? ` [${p.appClass}]` : ""}${p.pid ? ` (pid ${p.pid})` : ""}`,
    `- CWD: ${p.cwd || "(okunamadı)"}`,
    `- Seçili metin: ${p.selectedText ? JSON.stringify(p.selectedText.slice(0, 1500)) : "(yok)"}`,
  ];
  if (p.gitBranch !== undefined) {
    lines.push(`- Git: dal ${p.gitBranch || "(detached)"}; değişen dosyalar: ${(p.dirtyFiles ?? []).slice(0, 20).join(", ") || "yok"}`);
  }
  lines.push("Kullanıcı 'bunu' ya da 'seçili metin' derse yukarıdaki seçili metni kullan; göreli dosya yollarında CWD'yi temel al.");
  return lines;
}

