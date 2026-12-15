import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { HOME_DIR, SKILLS_DIR } from "./config";
import { isDeniedPath } from "./security";
import { redact } from "./redact";

/**
 * Composer sözdizimi:
 *   /komut   → satır başında: /ekran /hedef <metin> /canli /temizle /yardim
 *   $beceri  → SKILLS_DIR/<ad>.md sistem istemine eklenir
 *   #not     → oturuma not olarak kaydedilir (#"çok kelimeli not" veya #tek-kelime)
 *   @dosya   → dosya içeriği bağlama eklenir (DENY yolları asla okunmaz)
 */
export type Parsed = {
  command: { name: string; arg: string } | null;
  skills: { name: string; content: string | null }[];
  notes: string[];
  files: { path: string; content: string | null; error?: string }[];
  text: string;
};

const MAX_FILE = 48 * 1024;

export function parseComposer(input: string, cwd: string | null): Parsed {
  let text = input.trim();
  let command: Parsed["command"] = null;
  const cm = text.match(/^\/([a-zçğıöşü]+)(?:\s+([\s\S]*))?$/i);
  if (cm) {
    command = { name: cm[1].toLowerCase(), arg: (cm[2] ?? "").trim() };
    text = command.arg;
  }
  const skills: Parsed["skills"] = [];
  const notes: string[] = [];
  const files: Parsed["files"] = [];

  text = text.replace(/(^|\s)#"([^"]+)"/g, (_m, sp, n) => (notes.push(n.trim()), sp));
  text = text.replace(/(^|\s)#([^\s#]+)/g, (m, sp, n) => (/^\d+$/.test(n) ? m : (notes.push(n), sp)));
  text = text.replace(/(^|\s)\$([a-zA-Z0-9_-]+)/g, (_m, sp, name) => {
    skills.push({ name, content: loadSkill(name) });
    return sp;
  });
  text = text.replace(/(^|\s)@([^\s]+)/g, (_m, sp, p) => {
    files.push(readAttachment(p, cwd));
    return `${sp}@${p}`;
  });
  return { command, skills, notes, files, text: text.trim() };
}

export function loadSkill(name: string): string | null {
  const f = join(SKILLS_DIR, `${name.replace(/[^a-zA-Z0-9_-]/g, "")}.md`);
  return existsSync(f) ? readFileSync(f, "utf8").slice(0, 16_000) : null;
}

export function listSkills(): string[] {
  try {
    return readdirSync(SKILLS_DIR).filter((f) => f.endsWith(".md")).map((f) => f.slice(0, -3));
  } catch {
    return [];
  }
}

function readAttachment(p: string, cwd: string | null) {
  const expanded = p.replace(/^~(?=\/|$)/, HOME_DIR);
  const abs = isAbsolute(expanded) ? expanded : resolve(cwd ?? HOME_DIR, expanded);
  if (isDeniedPath(abs)) return { path: p, content: null, error: "yasak yol (varsayılan DENY)" };
  try {
    const st = statSync(abs);
    if (!st.isFile()) return { path: p, content: null, error: "dosya değil" };
    const buf = readFileSync(abs);
    if (buf.subarray(0, 8000).includes(0)) return { path: p, content: null, error: "ikili dosya" };
    const s = buf.toString("utf8");
    return { path: p, content: redact(s.length > MAX_FILE ? s.slice(0, MAX_FILE) + "\n…(kısaltıldı)" : s) };
  } catch {
    return { path: p, content: null, error: "okunamadı" };
  }
}

export const SLASH_COMMANDS = [
  { name: "ekran", desc: "Ekran görüntüsü al ve bağlama ekle" },
  { name: "hedef", desc: "Oturum hedefini ayarla" },
  { name: "canli", desc: "Canlı fare/klavye modunu aç/kapat (onay ister)" },
  { name: "temizle", desc: "Sohbet geçmişini temizle" },
  { name: "yardim", desc: "Komutları göster" },
];
