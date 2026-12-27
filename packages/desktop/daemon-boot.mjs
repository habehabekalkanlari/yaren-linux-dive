// Daemon (Bun) başlatma + yerel ağ kilidi.
import { session } from "electron";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const DAEMON_PORT = Number(process.env.YAREN_PORT || 4096);
export const DAEMON = `http://127.0.0.1:${DAEMON_PORT}`;
const DAEMON_WS = `ws://127.0.0.1:${DAEMON_PORT}`;
const DATA_DIR = process.env.YAREN_DATA_DIR || join(homedir(), ".local/share/yaren-linux-dive");
export const TOKEN_PATH = join(DATA_DIR, "token");

/** Token'ı daemon'dan değil, aynı token dosyasından okur. Loga/hata mesajına yazılmaz. */
export function readToken() {
  try {
    return readFileSync(TOKEN_PATH, "utf8").trim();
  } catch {
    return "";
  }
}

/** Electron ana sürecinden tokenlı daemon isteği (dosyadaki token ile). */
export async function daemonFetch(path, init = {}) {
  const headers = new Headers(init.headers ?? {});
  const t = readToken();
  if (t) headers.set("authorization", `Bearer ${t}`);
  return fetch(`${DAEMON}${path}`, { ...init, headers });
}

/** Başlık gönderemeyen SSE için tek kullanımlık kısa ömürlü ticket alır. */
export async function getEventTicket() {
  const r = await daemonFetch("/events/ticket", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  if (!r.ok) throw new Error("ticket yok");
  const j = await r.json();
  if (!j?.ticket) throw new Error("ticket yok");
  return j.ticket;
}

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
      u.startsWith(`${DAEMON_WS}/`) ||
      u.startsWith("devtools://") ||
      u.startsWith("data:") ||
      u.startsWith("blob:");
    if (!ok) console.warn(`[desktop] engellendi: ${u.slice(0, 120)}`);
    cb({ cancel: !ok });
  });
  // Renderer isteklerine (sayfa, fetch, SSE, WS) token dosyasındaki Bearer başlığını ana süreçte ekle.
  // Token tarayıcıya gömülmez ve localStorage'a yazılmaz.
  ses.webRequest.onBeforeSendHeaders((details, cb) => {
    try {
      const u = details.url;
      const ours = u === DAEMON || u.startsWith(`${DAEMON}/`) || u.startsWith(`${DAEMON_WS}/`);
      const t = ours ? readToken() : "";
      if (t) {
        const headers = { ...details.requestHeaders };
        delete headers.authorization;
        headers.Authorization = `Bearer ${t}`;
        return cb({ requestHeaders: headers });
      }
    } catch { /* token okunamazsa istek kimliksiz gider; daemon 401 döner */ }
    cb({ requestHeaders: details.requestHeaders });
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
