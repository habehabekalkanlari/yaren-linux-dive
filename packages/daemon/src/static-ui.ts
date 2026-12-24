import { existsSync } from "node:fs";
import { join, normalize } from "node:path";
import { HOST, PORT, UI_DIST } from "./config";

/**
 * Statik UI servisi (Vite çıktısı). SPA fallback: bilinen dosya yoksa index.html döner.
 * Varsayılanlar config.ts'ten (UI_DIST/HOST/PORT); testler için deps ile ezilebilir.
 */
export const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".wav": "audio/wav",
};

export function buildCsp(host: string = HOST, port: number = PORT): string {
  return [
    "default-src 'self'",
    `connect-src 'self' ws://${host}:${port}`,
    "img-src 'self' data:",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:", // Vite küçük font dosyalarını data: olarak gömer
    "script-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export type ServeStaticDeps = {
  /** Varsayılan: config.UI_DIST */
  uiDist?: string;
  /** Varsayılan: buildCsp() (config.HOST/PORT) */
  csp?: string;
  bad: (message: string, status?: number) => Response;
};

export function createServeStatic(deps: ServeStaticDeps): (pathname: string) => Response {
  const uiDist = deps.uiDist ?? UI_DIST;
  const csp = deps.csp ?? buildCsp();
  return (pathname: string): Response => {
    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return deps.bad("Geçersiz URL", 400);
    }
    const rel = normalize(decoded).replace(/^(\.\.(\/|$))+/, "");
    let file = join(uiDist, rel === "/" ? "index.html" : rel);
    if (!file.startsWith(uiDist + "/") || !existsSync(file) || file.endsWith("/")) file = join(uiDist, "index.html");
    if (!existsSync(file)) return new Response("UI derlenmedi: bun run build:ui", { status: 503 });
    const ext = file.slice(file.lastIndexOf("."));
    const headers: Record<string, string> = { "content-type": MIME[ext] ?? "application/octet-stream", "x-content-type-options": "nosniff" };
    if (ext === ".html") headers["content-security-policy"] = csp;
    if (file.includes("/assets/")) headers["cache-control"] = "public, max-age=31536000, immutable";
    return new Response(Bun.file(file), { headers });
  };
}
