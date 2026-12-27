// Hyprland yedek global kısayol yöneticisi.
//
// Ölçüldü (Hyprland 0.57.2, xdg-desktop-portal-hyprland 1.5.0-2): Electron GlobalShortcutsPortal
// isteği "portal isteği gönderildi" diye döner ama `hyprctl globalshortcuts` ve `hyprctl binds`
// içine hiçbir kayıt düşmez; `registration-resolved` da gelmez. Ayrıca Hyprland 0.57 Lua tabanlıdır:
// `hyprctl keyword bind ...` → "unknown request", çalışan yol `hyprctl eval 'hl.bind(...)'` ve
// `hl.unbind(...)`. Eski (klasik) Hyprland sürümleri için `eval` "unknown request" dönerse
// `hyprctl keyword bind/unbind` yedek yolu kullanılır.
//
// Saf fonksiyonlar + enjekteli komut çalıştırıcı (Electron'suz — bun test ile test edilir).
import { execFileSync } from "node:child_process";
import { hyprlandActive } from "./island-visibility.mjs";

export const YAREN_HYPR_BIND_DESC = "Yaren Ada toggle";

const MOD_MAP = {
  super: { name: "SUPER", mask: 64 },
  meta: { name: "SUPER", mask: 64 },
  win: { name: "SUPER", mask: 64 },
  ctrl: { name: "CTRL", mask: 4 },
  control: { name: "CTRL", mask: 4 },
  alt: { name: "ALT", mask: 8 },
  shift: { name: "SHIFT", mask: 1 },
};

const KEY_MAP = {
  space: "space",
  return: "Return",
  enter: "Return",
  escape: "Escape",
  esc: "Escape",
  tab: "Tab",
};

/** Electron/insan biçimini Hyprland bind tanımına çevirir. Geçersizse null. */
export function toHyprBindSpec(accelText) {
  const raw = String(accelText ?? "").trim();
  if (!raw || /[\r\n\0]/.test(raw)) return null;
  const parts = raw.split("+").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  // Sondaki "+" gibi boş tuşları reddet ("Super+")
  if (raw.endsWith("+")) return null;

  const mods = [];
  let modmask = 0;
  let keyPart = null;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const mod = MOD_MAP[p.toLowerCase()];
    if (mod && i < parts.length - 1) {
      if (!(modmask & mod.mask)) {
        mods.push(mod.name);
        modmask |= mod.mask;
      }
      continue;
    }
    if (keyPart !== null) return null;
    keyPart = p;
  }
  if (!keyPart || !/^[A-Za-z0-9_]+$/.test(keyPart)) return null;
  const mapped = KEY_MAP[keyPart.toLowerCase()];
  const key = mapped ?? (keyPart.length === 1 ? keyPart.toUpperCase() : keyPart);
  const luaKey = [...mods, key].join(" + ");
  const modsText = mods.join(" ");
  const classicSpec = modsText ? `${modsText}, ${key}` : `, ${key}`;
  return {
    luaKey,
    mods: modsText,
    key,
    classicSpec,
    modmask,
    matchKey: key.toLowerCase(),
  };
}

/** Lua çift tırnaklı dizge literali kaçışı. */
export function luaString(s) {
  return `"${String(s)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")}"`;
}

/** POSIX sh tek tırnak kaçışı. */
export function shellQuote(s) {
  return `'${String(s).replace(/'/g, "'\\''")}'`;
}

/**
 * Bind tetiklendiğinde daemon `/island/toggle` ucuna POST atan kabuk komutu.
 * Token komut satırına/bind tanımına GÖMÜLMEZ; çalışma anında token dosyasından okunup
 * `curl -H @-` ile stdin'den geçirilir.
 */
export function buildToggleCommand({ port, tokenPath }) {
  const p = Number(port) || 4096;
  const qToken = shellQuote(tokenPath);
  const url = `http://127.0.0.1:${p}/island/toggle`;
  return `sh -c ${shellQuote(
    `t=$(cat ${qToken} 2>/dev/null) || exit 1; printf 'Authorization: Bearer %s\\n' "$t" | curl -sf -X POST -H @- -H "content-type: application/json" -d "{}" ${url} >/dev/null 2>&1`,
  )}`;
}

/** Aynı modmask + tuşta Yaren'e ait olmayan bir bind var mı? */
export function findConflictingBind(binds, spec, description = YAREN_HYPR_BIND_DESC) {
  if (!Array.isArray(binds) || !spec) return null;
  for (const b of binds) {
    if (!b || typeof b !== "object") continue;
    if (Number(b.modmask) !== spec.modmask) continue;
    if (String(b.key ?? "").toLowerCase() !== spec.matchKey) continue;
    if (String(b.description ?? "") === description) continue;
    return b;
  }
  return null;
}

function defaultRun([cmd, ...args]) {
  try {
    const stdout = execFileSync(cmd, args, {
      encoding: "utf8",
      timeout: 2000,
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

function isUnknownRequest(r) {
  return /unknown request/i.test(`${r?.stdout ?? ""}\n${r?.stderr ?? ""}`);
}

/**
 * Hyprland için yedek global kısayol yöneticisi.
 * Açılışta `register(hotkey)`, kısayol değişince tekrar `register(next)`, kapanışta `unregister()`.
 */
export function createHyprHotkey({
  env = process.env,
  run = defaultRun,
  port = 4096,
  tokenPath,
  description = YAREN_HYPR_BIND_DESC,
} = {}) {
  /** @type {{ spec: ReturnType<typeof toHyprBindSpec>, mode: "lua" | "keyword" } | null} */
  let current = null;

  const available = () => hyprlandActive(env);

  function unregister() {
    if (!current) return false;
    const { spec, mode } = current;
    current = null;
    if (!available()) return false;
    const args =
      mode === "lua"
        ? ["hyprctl", "eval", `hl.unbind(${luaString(spec.luaKey)})`]
        : ["hyprctl", "keyword", "unbind", spec.classicSpec];
    const r = run(args);
    return r.code === 0 && r.stdout.trim() === "ok";
  }

  function register(accelText) {
    if (!available()) return { ok: false, skipped: true, via: "hyprland yok" };
    const spec = toHyprBindSpec(accelText);
    if (!spec) return { ok: false, via: "geçersiz kısayol" };

    // Kısayol yeniden kaydediliyorsa önce kendi eski bind'ımızı kaldır.
    if (current) unregister();

    // Yabancı bind varsa üstüne yazma.
    const listed = run(["hyprctl", "-j", "binds"]);
    if (listed.code === 0) {
      try {
        const binds = JSON.parse(listed.stdout);
        const conflict = findConflictingBind(binds, spec, description);
        if (conflict) {
          return {
            ok: false,
            conflict: true,
            via: `çakışan Hyprland bind'i (${conflict.description || conflict.key})`,
          };
        }
      } catch { /* JSON okunamazsa bind denemesi yapılır */ }
    }

    const cmd = buildToggleCommand({ port, tokenPath });
    const luaExpr = `hl.bind(${luaString(spec.luaKey)}, hl.dsp.exec_cmd(${luaString(cmd)}), { description = ${luaString(description)} })`;
    const evalRes = run(["hyprctl", "eval", luaExpr]);
    if (evalRes.code === 0 && evalRes.stdout.trim() === "ok") {
      current = { spec, mode: "lua" };
      return { ok: true, mode: "lua", via: "hyprctl eval" };
    }

    if (isUnknownRequest(evalRes)) {
      const kwRes = run(["hyprctl", "keyword", "bind", `${spec.classicSpec}, exec, ${cmd}`]);
      if (kwRes.code === 0 && kwRes.stdout.trim() === "ok") {
        current = { spec, mode: "keyword" };
        return { ok: true, mode: "keyword", via: "hyprctl keyword" };
      }
      return { ok: false, via: "hyprctl keyword başarısız", error: (kwRes.stderr || kwRes.stdout).trim() };
    }

    return { ok: false, via: "hyprctl eval başarısız", error: (evalRes.stderr || evalRes.stdout).trim() };
  }

  return { available, register, unregister, current: () => current };
}
