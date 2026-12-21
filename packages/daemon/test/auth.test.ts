import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TicketStore, ensureToken, safeEqual } from "../src/auth";
import { post, rawFetch, startDaemon } from "./helpers";

const OFF = { YAREN_PROVIDER_PORTS: "1,1,1", YAREN_SCHEDULER: "0", YAREN_VOICE_PREWARM: "0" };

function tempDir(tag: string) {
  return mkdtempSync(join(tmpdir(), `yaren-auth-${tag}-`));
}

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

describe("Yerel auth — token dosyası", () => {
  test("token dosyası 32 bayt hex, izin 0600; yeniden açılışta aynı token kalır", () => {
    const dir = tempDir("file");
    try {
      const t1 = ensureToken(dir);
      expect(t1).toMatch(/^[0-9a-f]{64}$/);
      const p = join(dir, "token");
      expect(readFileSync(p, "utf8").trim()).toBe(t1);
      expect(statSync(p).mode & 0o777).toBe(0o600);
      const t2 = ensureToken(dir);
      expect(t2).toBe(t1);
      expect(statSync(p).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("safeEqual doğru ve yanlış token'ı ayırır", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });

  test("daemon ikinci açılışta aynı veri dizinindeki token'ı kullanır", async () => {
    const data = tempDir("reuse");
    const d1 = await startDaemon({ port: 14510, providerPorts: [1, 1, 1], env: { ...OFF, YAREN_DATA_DIR: data } });
    const token1 = d1.token;
    await d1.stop();
    const d2 = await startDaemon({ port: 14510, providerPorts: [1, 1, 1], env: { ...OFF, YAREN_DATA_DIR: data } });
    try {
      expect(token1).toMatch(/^[0-9a-f]{64}$/);
      expect(d2.token).toBe(token1);
      expect(statSync(join(data, "token")).mode & 0o777).toBe(0o600);
      expect((await rawFetch(`${d2.base}/sessions`, { headers: auth(token1) })).status).toBe(200);
    } finally {
      await d2.stop();
      rmSync(data, { recursive: true, force: true });
    }
  }, 20000);
});

describe("Yerel auth — uçlar", () => {
  test("tokensız 401, yanlış token 401, doğru token 200; /health tokensız 200 ve sadece ok", async () => {
    const data = tempDir("endpoints");
    const d = await startDaemon({ port: 14511, providerPorts: [1, 1, 1], env: { ...OFF, YAREN_DATA_DIR: data } });
    try {
      expect(d.token).toMatch(/^[0-9a-f]{64}$/);
      expect(statSync(join(data, "token")).mode & 0o777).toBe(0o600);

      // tokensız 401 + sade gövde
      const noAuth = await rawFetch(`${d.base}/sessions`);
      expect(noAuth.status).toBe(401);
      expect(await noAuth.text()).toBe('{"error":"yetki yok"}');
      const noAuthPost = await rawFetch(`${d.base}/events/ticket`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      expect(noAuthPost.status).toBe(401);
      expect(await noAuthPost.json()).toEqual({ error: "yetki yok" });

      // yanlış token 401
      const wrong = await rawFetch(`${d.base}/sessions`, { headers: auth("yanlis-token") });
      expect(wrong.status).toBe(401);
      expect(await wrong.json()).toEqual({ error: "yetki yok" });

      // doğru token 200
      const ok = await rawFetch(`${d.base}/sessions`, { headers: auth(d.token) });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toHaveProperty("sessions");

      // /health tokensız 200 ve başka veri yok
      const health = await rawFetch(`${d.base}/health`);
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual({ ok: true });

      // token hiçbir cevapta yok
      const status = await (await rawFetch(`${d.base}/status`, { headers: auth(d.token) })).text();
      const sessions = await (await rawFetch(`${d.base}/sessions`, { headers: auth(d.token) })).text();
      const healthText = await (await rawFetch(`${d.base}/health`)).text();
      expect(status).not.toContain(d.token);
      expect(sessions).not.toContain(d.token);
      expect(healthText).not.toContain(d.token);

      // token loglara düşmez
      const logPath = join(data, "logs", "yaren.log");
      expect(existsSync(logPath)).toBe(true);
      expect(readFileSync(logPath, "utf8")).not.toContain(d.token);
      const auditPath = join(data, "audit.log");
      expect(existsSync(auditPath)).toBe(true);
      expect(readFileSync(auditPath, "utf8")).not.toContain(d.token);
    } finally {
      await d.stop();
      rmSync(data, { recursive: true, force: true });
    }
  }, 20000);

  test("ticket: tokenlı POST /events/ticket → tek kullanım; ikinci kullanım 401", async () => {
    const data = tempDir("ticket");
    const d = await startDaemon({ port: 14512, providerPorts: [1, 1, 1], env: { ...OFF, YAREN_DATA_DIR: data } });
    try {
      const tr = await rawFetch(`${d.base}/events/ticket`, {
        method: "POST",
        headers: { ...auth(d.token), "content-type": "application/json" },
        body: "{}",
      });
      expect(tr.status).toBe(200);
      const { ticket, expiresInMs } = await tr.json();
      expect(typeof ticket).toBe("string");
      expect(ticket.length).toBeGreaterThanOrEqual(32);
      expect(expiresInMs).toBe(30_000);

      const first = await rawFetch(`${d.base}/events?ticket=${encodeURIComponent(ticket)}`);
      expect(first.status).toBe(200);
      expect(first.headers.get("content-type")).toContain("text/event-stream");
      await first.body?.cancel().catch(() => {});

      const second = await rawFetch(`${d.base}/events?ticket=${encodeURIComponent(ticket)}`);
      expect(second.status).toBe(401);
      expect(await second.json()).toEqual({ error: "yetki yok" });

      // Bearer başlığıyla /events yine çalışır
      const hdr = await rawFetch(`${d.base}/events`, { headers: auth(d.token) });
      expect(hdr.status).toBe(200);
      await hdr.body?.cancel().catch(() => {});
    } finally {
      await d.stop();
      rmSync(data, { recursive: true, force: true });
    }
  }, 20000);

  test("ticket: 30 sn süresi dolar (kısa TTL ile uçtan uca); geçersiz/rastgele ticket 401", async () => {
    const data = tempDir("expire");
    const d = await startDaemon({
      port: 14513,
      providerPorts: [1, 1, 1],
      env: { ...OFF, YAREN_DATA_DIR: data, YAREN_EVENT_TICKET_TTL_MS: "80" },
    });
    try {
      const { ticket, expiresInMs } = await (
        await rawFetch(`${d.base}/events/ticket`, {
          method: "POST",
          headers: { ...auth(d.token), "content-type": "application/json" },
          body: "{}",
        })
      ).json();
      expect(expiresInMs).toBe(80);
      await Bun.sleep(150);
      const expired = await rawFetch(`${d.base}/events?ticket=${encodeURIComponent(ticket)}`);
      expect(expired.status).toBe(401);
      const random = await rawFetch(`${d.base}/events?ticket=${"a".repeat(64)}`);
      expect(random.status).toBe(401);
    } finally {
      await d.stop();
      rmSync(data, { recursive: true, force: true });
    }
  }, 20000);

  test("TicketStore: birim — tek kullanım ve süre aşımı", () => {
    const store = new TicketStore(1000);
    const { ticket } = store.issue(1000);
    expect(store.consume(ticket, 1500)).toBe(true);
    expect(store.consume(ticket, 1501)).toBe(false); // tek kullanım
    const late = store.issue(2000).ticket;
    expect(store.consume(late, 3001)).toBe(false); // süre doldu
    expect(store.consume("yok", 2000)).toBe(false);
  });

  test("WS /terminal/:id token ya da ticket ister", async () => {
    const data = tempDir("ws");
    const d = await startDaemon({ port: 14514, providerPorts: [1, 1, 1], env: { ...OFF, YAREN_DATA_DIR: data } });
    try {
      const created = await (await post(d.base, "/terminal/create", { cols: 80, rows: 24 })).json();
      const wsUrl = `${d.base.replace("http", "ws")}/terminal/${created.id}`;
      const noAuth = new WebSocket(wsUrl);
      const noAuthStatus = await new Promise<number>((resolve) => {
        noAuth.onopen = () => resolve(101);
        noAuth.onerror = () => resolve(401);
        setTimeout(() => resolve(0), 4000);
      });
      expect(noAuthStatus).not.toBe(101);
      noAuth.close();

      const { ticket } = await (await post(d.base, "/events/ticket", {})).json();
      const ws = new WebSocket(`${wsUrl}?ticket=${encodeURIComponent(ticket)}`);
      const opened = await new Promise<boolean>((resolve) => {
        ws.onopen = () => resolve(true);
        ws.onerror = () => resolve(false);
        setTimeout(() => resolve(false), 4000);
      });
      expect(opened).toBe(true);
      ws.close();
    } finally {
      await d.stop();
      rmSync(data, { recursive: true, force: true });
    }
  }, 20000);
});
