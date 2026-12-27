// Ada (Floating Island) görünürlük politikası — Hyprland'de pin + üst sıra.
//
// Wayland'de Electron `alwaysOnTop` çoğu compositor'da etkisizdir. Hyprland'de yeni açılan
// floating bir pencere (ör. vision koşusunun açtığı uygulama/dialog) Ada'nın üstüne binebilir;
// pin Ada'yı tüm çalışma alanlarında ve diğer pencerelerin üstünde tutar. Pin toggle'dır:
// zaten pinliyse tekrar çağırmak pini kaldırır — bu yüzden önce `hyprctl clients` okunur.
//
// Saf fonksiyonlar + enjekteli komut çalıştırıcı (Electron'suz — bun test ile test edilir).
import { execFileSync } from "node:child_process";

export const HYPRLAND_ISLAND_TITLE = "Yaren Ada";
const ISLAND_WIDTH = 568;
const ISLAND_HEIGHTS = new Set([216, 368]);

/** Hyprland oturumu mu? `YAREN_HYPRLAND=0/1` test/override kancası. */
export function hyprlandActive(env = process.env) {
  if (env.YAREN_HYPRLAND === "0") return false;
  if (env.YAREN_HYPRLAND === "1") return true;
  if (env.HYPRLAND_INSTANCE_SIGNATURE) return true;
  return /hyprland/i.test(String(env.XDG_CURRENT_DESKTOP || ""));
}

/**
 * `hyprctl clients -j` listesinden Ada penceresini bulur.
 * Önce aynı pid + başlık; başlık henüz sayfa tarafından güncellenmediyse aynı pid'in
 * 568x216/568x368 ölçülü floating penceresi. Rastgele pencere Ada sanılmaz.
 */
export function findIslandClient(clients, { pid, title = HYPRLAND_ISLAND_TITLE } = {}) {
  if (!Array.isArray(clients) || typeof pid !== "number") return null;
  const mine = clients.filter((c) => c && c.pid === pid);
  const byTitle = mine.find((c) => String(c.title ?? "") === title);
  if (byTitle) return byTitle;
  return (
    mine.find((c) => {
      if (c.floating !== true || !Array.isArray(c.size)) return false;
      const [w, h] = c.size;
      return w === ISLAND_WIDTH && ISLAND_HEIGHTS.has(h);
    }) ?? null
  );
}

/** Ada'yı görünür/üstte tutmak için Hyprland komutları; pinliyse pin TEKRAR çağrılmaz. */
export function islandOnTopDispatches(client) {
  if (!client || !client.address) return [];
  const win = `address:${client.address}`;
  const cmds = [];
  if (client.pinned !== true) cmds.push(`hl.dsp.window.pin({ window = "${win}" })`);
  cmds.push(`hl.dsp.window.alter_zorder({ window = "${win}", mode = "top" })`);
  return cmds;
}

function defaultRun([cmd, ...args]) {
  try {
    const stdout = execFileSync(cmd, args, {
      encoding: "utf8",
      timeout: 1500,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { code: 0, stdout, stderr: "" };
  } catch (e) {
    return {
      code: typeof e?.status === "number" ? e.status : 1,
      stdout: String(e?.stdout ?? ""),
      stderr: String(e?.stderr ?? e?.message ?? ""),
    };
  }
}

/**
 * Hyprland'e Ada'yı pinle + en üste al köprüsü. Hatalar sessiz `false` döner (pencere
 * henüz eşlenmemişse çağıran kısa gecikmeyle tekrar dener); uydurma komut gönderilmez.
 */
export function createHyprlandVisibility({
  env = process.env,
  run = defaultRun,
  pid = process.pid,
  title = HYPRLAND_ISLAND_TITLE,
} = {}) {
  const available = () => hyprlandActive(env);

  function ensureOnTop() {
    if (!available()) return false;
    const listed = run(["hyprctl", "-j", "clients"]);
    if (listed.code !== 0) return false;
    let clients;
    try {
      clients = JSON.parse(listed.stdout);
    } catch {
      return false;
    }
    const client = findIslandClient(clients, { pid, title });
    if (!client) return false;
    const cmds = islandOnTopDispatches(client);
    let ok = true;
    for (const cmd of cmds) {
      const r = run(["hyprctl", "dispatch", cmd]);
      if (r.code !== 0) ok = false;
    }
    return ok && cmds.length > 0;
  }

  return { available, ensureOnTop };
}
