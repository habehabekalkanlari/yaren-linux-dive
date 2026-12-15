// Daemon (Bun) başlatma + yerel ağ kilidi.
import { session } from "electron";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

export const DAEMON = "http://127.0.0.1:4096";

export async function health(timeoutMs = 800) {
  try {
    const r = await fetch(`${DAEMON}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

function findBun() {
  for (const p of [process.env.YAREN_BUN, "/usr/bin/bun", join(process.env.HOME || "", ".bun/bin/bun")]) if (p && existsSync(p)) return p;
  const r = spawnSync("sh", ["-c", "command -v bun"], { encoding: "utf8" });
  return r.stdout.trim() || null;
}

/** Daemon ayaktaysa ona bağlanır; değilse başlatır. Dönen `child` sadece bizim başlattığımız süreçtir. */
export async function ensureDaemon(root) {
  if (await health()) return { ok: true, child: null };
  const bun = findBun();
  if (!bun) return { ok: false, child: null, error: "bun bulunamadı" };
  const child = spawn(bun, [join(root, "packages/daemon/src/server.ts")], {
    cwd: root,
    stdio: ["ignore", "inherit", "inherit"],
    env: { ...process.env, YAREN_UI_DIST: join(root, "packages/ui/dist") },
  });
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 150));
    if (child.exitCode !== null) return { ok: false, child: null, error: `daemon çıktı (kod ${child.exitCode})` };
    if (await health()) return { ok: true, child };
  }
  return { ok: false, child, error: "daemon zaman aşımı" };
}

/** Renderer yalnızca 127.0.0.1:4096'ya konuşabilir. Diğer her istek iptal. */
export function lockNetwork() {
  const ses = session.defaultSession;
  ses.webRequest.onBeforeRequest((details, cb) => {
    const u = details.url;
    const ok =
      u === DAEMON ||
      u.startsWith(`${DAEMON}/`) ||
      u.startsWith("ws://127.0.0.1:4096/") ||
      u.startsWith("devtools://") ||
      u.startsWith("data:") ||
      u.startsWith("blob:");
    if (!ok) console.warn(`[desktop] engellendi: ${u.slice(0, 120)}`);
    cb({ cancel: !ok });
  });
  // Sadece mikrofon (sesli komut, kullanıcı mikrofon düğmesine basınca). Kamera/ekran/bildirim/konum kapalı.
  // Ses kaydı daemon'a (127.0.0.1) gider, yerel whisper.cpp ile çevrilir; dışarı çıkmaz.
  const audioOnly = (perm, details) => perm === "media" && (details?.mediaTypes ?? ["audio"]).every((t) => t === "audio");
  ses.setPermissionRequestHandler((wc, perm, cb, details) => cb(wc.getURL().startsWith(`${DAEMON}/`) && audioOnly(perm, details)));
  ses.setPermissionCheckHandler((_wc, perm, origin, details) => origin.startsWith(DAEMON) && audioOnly(perm, { mediaTypes: details?.mediaType ? [details.mediaType] : ["audio"] }));
}

export function hardenContents(wc) {
  wc.setWindowOpenHandler(() => ({ action: "deny" }));
  wc.on("will-navigate", (e, url) => {
    if (!url.startsWith(`${DAEMON}/`)) e.preventDefault();
  });
}
