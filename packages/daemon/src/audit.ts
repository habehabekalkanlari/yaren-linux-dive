import { appendFileSync, chmodSync, existsSync, readFileSync, statSync } from "node:fs";
import { AUDIT_PATH } from "./config";
import { redact } from "./redact";

export type AuditEntry = {
  model: string | null;
  action: string; // click | type | exec | file_write | mouse_move | mcp | live_mode ...
  command: string;
  result: string; // "çalıştı" | "reddedildi" | "dry-run" | "hata: ..." | ...
  decision?: string;
  mode?: string;
  session?: string | null;
};

/** audit.log: JSON Lines. zaman, model, komut, sonuç. Sırlar maskelenir. */
export function audit(entry: AuditEntry) {
  const line = {
    zaman: new Date().toISOString(),
    model: entry.model ?? "-",
    eylem: entry.action,
    komut: redact(entry.command).slice(0, 2000),
    sonuc: redact(entry.result).slice(0, 2000),
    karar: entry.decision ?? null,
    mod: entry.mode ?? null,
    oturum: entry.session ?? null,
  };
  const fresh = !existsSync(AUDIT_PATH);
  appendFileSync(AUDIT_PATH, JSON.stringify(line) + "\n", { encoding: "utf8" });
  if (fresh) chmodSync(AUDIT_PATH, 0o600);
}

export function tailAudit(limit = 100): unknown[] {
  if (!existsSync(AUDIT_PATH)) return [];
  const size = statSync(AUDIT_PATH).size;
  const text = readFileSync(AUDIT_PATH, "utf8");
  const lines = (size > 2_000_000 ? text.slice(-2_000_000) : text).trim().split("\n").filter(Boolean);
  return lines.slice(-limit).flatMap((l) => {
    try {
      return [JSON.parse(l)];
    } catch {
      return [];
    }
  });
}
