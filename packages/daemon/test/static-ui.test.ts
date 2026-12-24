import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bad } from "../src/http";
import { buildCsp, createServeStatic } from "../src/static-ui";

function makeDist() {
  const dir = mkdtempSync(join(tmpdir(), "yaren-ui-"));
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "index.html"), "<html>INDEX</html>");
  writeFileSync(join(dir, "app.js"), "console.log('ok');");
  writeFileSync(join(dir, "assets", "main.css"), "body{}");
  writeFileSync(join(dir, "assets", "logo.svg"), "<svg/>");
  writeFileSync(join(dir, "data.bin"), "bin");
  return dir;
}

describe("static-ui — statik dosya, header'lar, SPA fallback, 404/503", () => {
  test("kök ve dosyalar: MIME, nosniff, CSP yalnız HTML'de, assets cache-control", async () => {
    const uiDist = makeDist();
    const serve = createServeStatic({ uiDist, bad });

    const root = serve("/");
    expect(root.status).toBe(200);
    expect(root.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(root.headers.get("x-content-type-options")).toBe("nosniff");
    expect(root.headers.get("content-security-policy")).toBe(buildCsp());
    expect(root.headers.get("cache-control")).toBeNull();
    expect(await root.text()).toBe("<html>INDEX</html>");

    const js = serve("/app.js");
    expect(js.status).toBe(200);
    expect(js.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(js.headers.get("content-security-policy")).toBeNull();
    expect(js.headers.get("cache-control")).toBeNull();
    expect(await js.text()).toBe("console.log('ok');");

    const css = serve("/assets/main.css");
    expect(css.headers.get("content-type")).toBe("text/css; charset=utf-8");
    expect(css.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(await css.text()).toBe("body{}");

    const svg = serve("/assets/logo.svg");
    expect(svg.headers.get("content-type")).toBe("image/svg+xml");

    const bin = serve("/data.bin");
    expect(bin.headers.get("content-type")).toBe("application/octet-stream");
    expect(await bin.text()).toBe("bin");
  });

  test("SPA fallback: bilinmeyen yol ve dizin isteği index.html döner", async () => {
    const uiDist = makeDist();
    const serve = createServeStatic({ uiDist, bad });

    for (const p of ["/bilinmeyen/yol", "/assets/", "/missing.png"]) {
      const r = serve(p);
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(await r.text()).toBe("<html>INDEX</html>");
    }
  });

  test("path güvenliği: ../ kaçışı index.html'e düşer, dışarıdan dosya okunmaz; bozuk URL 400", async () => {
    const uiDist = makeDist();
    const serve = createServeStatic({ uiDist, bad });

    for (const p of ["/../../etc/passwd", "/..%2f..%2fetc%2fpasswd", "/assets/../../../index.html"]) {
      const r = serve(p);
      expect(r.status).toBe(200);
      expect(await r.text()).toBe("<html>INDEX</html>"); // UI dışına çıkılamaz
    }

    const invalid = serve("/%E0%A4%A");
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: "Geçersiz URL" });
  });

  test("UI derlenmemişse 503 ve açıklayıcı gövde", async () => {
    const empty = mkdtempSync(join(tmpdir(), "yaren-ui-empty-"));
    const serve = createServeStatic({ uiDist: empty, bad });
    const r = serve("/");
    expect(r.status).toBe(503);
    expect(await r.text()).toBe("UI derlenmedi: bun run build:ui");
  });

  test("buildCsp verilen host/port ile connect-src üretir", () => {
    const csp = buildCsp("127.0.0.1", 4096);
    expect(csp).toContain("connect-src 'self' ws://127.0.0.1:4096");
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
  });
});
