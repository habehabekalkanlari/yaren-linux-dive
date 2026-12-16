// KWin pencere kuralları (KDE Wayland) — Electron penceresi kendi konumunu seçemez.
//
// Ölçüldü (KWin 6.8.4, Plasma 6, Wayland): `setPosition`/`setBounds` etkisiz; pencere KWin tarafından
// ortalanır (2040,1092 istendi → 1032,526), Electron `getBounds()` 0,0 döner. KWin pencere kuralı
// (`kwinrulesrc`, `positionrule=2` Force) pencereyi compositor tarafında yerleştirir (ölçüldü:
// position=2040,1092 → KWin x=2040,y=1092).
//
// KWin kural değerleri (kwin src/rules.h): positionrule (SetRule) Unused=0, DontAffect=1, Force=2, ...
// titlematch (StringMatch) 0=Unimportant, 1=Exact, 2=Substring, 3=RegExp.
// KConfig listesi virgülle ayrılır; General grubu kural sırasını `Order` anahtarında tutar
// (eski `rules`/`count` anahtarları KWin tarafından `Order`'a taşınır — biz de aynı biçime getiririz).
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const MASCOT_RULE_ID = "yaren-mascot";
export const DRAW_RULE_ID = "yaren-draw";
export const ISLAND_RULE_ID = "yaren-island";
export const MASCOT_TITLE = "Yaren Maskot";
export const DRAW_TITLE = "Yaren Çizim";
export const ISLAND_TITLE = "Yaren Ada";
export const KWIN_POSITION_FORCE = "2"; // Rules::Force
export const KWIN_TITLE_SUBSTRING = "2"; // Rules::SubstringMatch

/** KWin kuralı bu ortamda uygulanabilir mi? (KDE Wayland; `YAREN_MASCOT_KWIN_RULE=0` kapatır, `=1` zorlar) */
export function kwinRulesActive(env = process.env) {
  if (env.YAREN_MASCOT_KWIN_RULE === "0") return false;
  if (env.YAREN_MASCOT_KWIN_RULE === "1") return true;
  const wayland = String(env.XDG_SESSION_TYPE || "").toLowerCase() === "wayland" || !!env.WAYLAND_DISPLAY;
  const kde = /kde/i.test(String(env.XDG_CURRENT_DESKTOP || ""));
  return wayland && kde;
}

/** kwinrulesrc yolu (`YAREN_KWINRULES_PATH` test kancası). */
export function kwinRulesPath(env = process.env) {
  if (env.YAREN_KWINRULES_PATH) return env.YAREN_KWINRULES_PATH;
  return join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "kwinrulesrc");
}

/** KConfig QStringList değerini ayrıştır (virgül ayraç, `\,` kaçışı). */
export function parseKconfigList(value) {
  const s = String(value ?? "");
  const out = [];
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\" && i + 1 < s.length) {
      cur += s[++i];
      continue;
    }
    if (c === ",") {
      out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += c;
  }
  out.push(cur.trim());
  return out.filter((x) => x !== "");
}

/** KConfig QStringList değerine çevir (virgül/ters bölü kaçışlı). */
export function joinKconfigList(items) {
  return (items || [])
    .map((it) =>
      String(it)
        .replace(/\\/g, "\\\\")
        .replace(/,/g, "\\,"),
    )
    .join(",");
}

/** Maskot penceresi için kural anahtarları (konum zorla: Force). */
export function mascotRuleKeys(pos) {
  return ruleKeys(MASCOT_TITLE, pos, "Yaren Maskot konumu");
}

/** Çizim katmanı penceresi için kural anahtarları (ekranın sol-üstü). */
export function drawRuleKeys(pos) {
  return ruleKeys(DRAW_TITLE, pos, "Yaren Çizim katmanı");
}

/** Ada penceresi için kural anahtarları (KWin konum kuralı — FAZ 3 mekanizması). */
export function islandRuleKeys(pos) {
  return ruleKeys(ISLAND_TITLE, pos, "Yaren Ada konumu");
}

function ruleKeys(title, pos, description) {
  const x = Math.round(Number(pos?.x) || 0);
  const y = Math.round(Number(pos?.y) || 0);
  return {
    Description: description,
    Enabled: "true",
    title,
    titlematch: KWIN_TITLE_SUBSTRING,
    position: `${x},${y}`,
    positionrule: KWIN_POSITION_FORCE,
  };
}

/* ------------------------------ KConfig (INI) düzenleme ------------------------------ */

function parseBlocks(lines) {
  const blocks = [];
  let cur = null;
  for (let i = 0; i < lines.length; i++) {
    const m = /^\[(.+)\]$/.exec(lines[i].trim());
    if (m) {
      if (cur) {
        cur.end = i;
        blocks.push(cur);
      }
      cur = { name: m[1], start: i, end: lines.length };
    }
  }
  if (cur) blocks.push(cur);
  return blocks;
}

function lineKey(line) {
  const t = line.trim();
  if (!t || t.startsWith("#") || t.startsWith(";")) return null;
  const eq = line.indexOf("=");
  if (eq < 0) return null;
  return line.slice(0, eq).trim();
}

function groupKeys(lines, block) {
  const out = new Map();
  for (let i = block.start + 1; i < block.end; i++) {
    const k = lineKey(lines[i]);
    if (!k) continue;
    out.set(k, lines[i].slice(lines[i].indexOf("=") + 1).trim());
  }
  return out;
}

function setGroupValue(content, key, value) {
  const out = [...content];
  const idx = out.findIndex((l) => lineKey(l) === key);
  if (idx >= 0) {
    out[idx] = `${key}=${value}`;
    return out;
  }
  let at = out.length;
  while (at > 0 && out[at - 1].trim() === "") at--;
  out.splice(at, 0, `${key}=${value}`);
  return out;
}

function removeGroupKey(content, key) {
  return content.filter((l) => lineKey(l) !== key);
}

/**
 * kwinrulesrc metnine kuralı ekler/günceller (saf fonksiyon — dosyaya dokunmaz).
 * - `[General]` `Order` listesine id eklenir (varsa eski `rules`/`count` anahtarları `Order`'a taşınır).
 * - `[<id>]` grubundaki anahtarlar yazılır; diğer kurallar/gruplar/yorumlar korunur.
 */
export function upsertKwinRule(text, id, keys) {
  const lines0 = String(text ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n");
  while (lines0.length && lines0[lines0.length - 1].trim() === "") lines0.pop();
  let lines = lines0;

  let blocks = parseBlocks(lines);
  const general = blocks.find((b) => b.name === "General");
  const generalKeys = general ? groupKeys(lines, general) : new Map();
  const currentOrder = parseKconfigList(generalKeys.get("Order") || generalKeys.get("rules") || "");
  const order = currentOrder.includes(id) ? currentOrder : [...currentOrder, id];

  if (general) {
    let content = lines.slice(general.start + 1, general.end);
    content = setGroupValue(content, "Order", joinKconfigList(order));
    content = removeGroupKey(content, "rules");
    content = removeGroupKey(content, "count");
    lines.splice(general.start + 1, general.end - general.start - 1, ...content);
  } else {
    lines = ["[General]", `Order=${joinKconfigList(order)}`, "", ...lines];
  }

  blocks = parseBlocks(lines);
  const existing = blocks.find((b) => b.name === id);
  const entries = Object.entries(keys || {});
  if (existing) {
    let content = lines.slice(existing.start + 1, existing.end);
    for (const [k, v] of entries) content = setGroupValue(content, k, v);
    lines.splice(existing.start + 1, existing.end - existing.start - 1, ...content);
  } else {
    while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
    if (lines.length) lines.push("");
    lines.push(`[${id}]`);
    for (const [k, v] of entries) lines.push(`${k}=${v}`);
  }
  return lines.join("\n") + "\n";
}

/** KWin'e kural dosyasını yeniden okut (qdbus6 → qdbus → gdbus). `YAREN_KWIN_RECONFIGURE=0` atlar. */
export function reconfigureKwin(env = process.env) {
  if (env.YAREN_KWIN_RECONFIGURE === "0") return { ok: true, skipped: true };
  const attempts = [
    ["qdbus6", ["org.kde.KWin", "/KWin", "reconfigure"]],
    ["qdbus", ["org.kde.KWin", "/KWin", "reconfigure"]],
    ["gdbus", ["call", "--session", "--dest", "org.kde.KWin", "--object-path", "/KWin", "--method", "org.kde.KWin.reconfigure"]],
  ];
  let lastError = "KWin DBus arayüzü bulunamadı";
  for (const [cmd, args] of attempts) {
    try {
      execFileSync(cmd, args, { stdio: "ignore", timeout: 2500 });
      return { ok: true, via: cmd };
    } catch (e) {
      lastError = String(e?.message ?? e);
    }
  }
  return { ok: false, error: lastError };
}

/**
 * Kuralı kwinrulesrc'ye yazar (değiştiyse) ve KWin'e yeniden okutur.
 * Hata fırlatmaz; `{ ok, changed, error? }` döner (sessiz yutma yok — çağıran loglar).
 */
export function applyKwinRule({ id, keys, env = process.env, reconfigure = true } = {}) {
  try {
    const file = kwinRulesPath(env);
    let before = "";
    try {
      before = readFileSync(file, "utf8");
    } catch {}
    const after = upsertKwinRule(before, id, keys);
    const changed = after !== before;
    if (changed) {
      let mode = 0o644;
      try {
        mode = statSync(file).mode & 0o777;
      } catch {}
      mkdirSync(dirname(file), { recursive: true });
      const tmp = `${file}.yaren.tmp`;
      writeFileSync(tmp, after, { mode });
      renameSync(tmp, file);
    }
    if (reconfigure && changed) {
      const r = reconfigureKwin(env);
      if (!r.ok) return { ok: false, changed, error: r.error };
    }
    return { ok: true, changed };
  } catch (e) {
    return { ok: false, changed: false, error: String(e?.message ?? e) };
  }
}
