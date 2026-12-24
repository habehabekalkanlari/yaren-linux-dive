/**
 * Yerel daemon kimlik doğrulaması.
 *  - Token veri dizinindeki `token` dosyasında (32 rastgele bayt, hex, izin 0600).
 *  - Token hiçbir zaman loglanmaz / cevaba yazılmaz; karşılaştırma sabit zamanlıdır.
 *  - SSE/WS gibi başlık gönderemeyen istemciler için kısa ömürlü, tek kullanımlık ticket.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const TOKEN_FILE = "token";
export const TICKET_TTL_MS = 30_000;

export function tokenPath(dataDir: string): string {
  return join(dataDir, TOKEN_FILE);
}

/** Token dosyası varsa aynısını kullanır; yoksa 32 bayt rastgele token üretir (hex, 0600). */
export function ensureToken(dataDir: string): string {
  const p = tokenPath(dataDir);
  if (existsSync(p)) {
    try {
      const existing = readFileSync(p, "utf8").trim();
      if (existing) {
        try {
          chmodSync(p, 0o600);
        } catch (e) { console.warn(`[auth] token izinleri 0600 yapılamadı: ${(e as Error).message}`); }
        return existing;
      }
    } catch (e) { console.warn(`[auth] token dosyası okunamadı, yeni token üretilecek: ${(e as Error).message}`); }
  }
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const token = randomBytes(32).toString("hex");
  writeFileSync(p, token, { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(p, 0o600);
  } catch (e) { console.warn(`[auth] yeni token izinleri 0600 yapılamadı: ${(e as Error).message}`); }
  return token;
}

/** Uzunluk bilgisini sızdırmayan sabit zamanlı karşılaştırma. */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a, "utf8").digest();
  const hb = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(ha, hb);
}

/** Kısa ömürlü, tek kullanımlık ticket deposu (bellekte). */
export class TicketStore {
  private tickets = new Map<string, number>();
  constructor(private readonly ttlMs: number = TICKET_TTL_MS) {}

  issue(now = Date.now()): { ticket: string; expiresInMs: number } {
    this.cleanup(now);
    const ticket = randomBytes(32).toString("hex");
    this.tickets.set(ticket, now + this.ttlMs);
    return { ticket, expiresInMs: this.ttlMs };
  }

  /** Ticket'ı tüketir: geçerliyse true döner ve bir daha kullanılamaz. */
  consume(ticket: string, now = Date.now()): boolean {
    this.cleanup(now);
    if (!ticket) return false;
    const exp = this.tickets.get(ticket);
    if (exp === undefined) return false;
    this.tickets.delete(ticket); // tek kullanım: süresi dolmuş olsa da silinir
    return now <= exp;
  }

  private cleanup(now: number) {
    for (const [k, exp] of this.tickets) if (now > exp) this.tickets.delete(k);
  }
}

/**
 * HTTP kimlik doğrulama yardımcıları: Authorization: Bearer <token> veya (yalnızca izin verilen
 * uçlarda) tek kullanımlık SSE/WS ticket'ı. TOKEN ve ticket deposu dışarıdan enjekte edilir.
 */
export type AuthorizerDeps = {
  token: string;
  tickets: { consume(ticket: string): boolean };
};

export function createAuthorizer(deps: AuthorizerDeps) {
  const { token, tickets } = deps;

  const yetkiYok = () =>
    new Response(JSON.stringify({ error: "yetki yok" }), {
      status: 401,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    });

  function bearerToken(req: Request): string | null {
    const h = (req.headers.get("authorization") ?? "").trim();
    const m = /^Bearer\s+(.+)$/i.exec(h);
    return m ? m[1].trim() : null;
  }

  function authorized(req: Request, url: URL, ticketAllowed: boolean): boolean {
    const b = bearerToken(req);
    if (b && safeEqual(b, token)) return true;
    if (ticketAllowed) {
      const t = url.searchParams.get("ticket");
      if (t && tickets.consume(t)) return true;
    }
    return false;
  }

  return { yetkiYok, bearerToken, authorized };
}
