import { describe, expect, test } from "bun:test";
import { json, sse } from "../src/http";
import { registerEventRoutes, type OnRoute, type Route } from "../src/routes/events";

/** server.ts'teki on() ile aynı regex üretimi; yakalanan route'ları sırayla gezmek için. */
function makeRouter() {
  const routes: [string, RegExp, Route, string][] = [];
  const on: OnRoute = (method, path, h) => {
    routes.push([method, new RegExp("^" + path.replace(/:[a-z]+/g, "([^/]+)") + "$"), h, path]);
    return routes.length;
  };
  async function call(method: string, path: string) {
    const url = new URL("http://127.0.0.1:4096" + path);
    const req = new Request(url, { method });
    for (const [m, re, h] of routes) {
      if (m !== method) continue;
      const match = url.pathname.match(re);
      if (!match) continue;
      return h(req, url, match.slice(1).map(decodeURIComponent));
    }
    return new Response("bulunamadı", { status: 404 });
  }
  return { routes, on, call };
}

const tick = () => new Promise((r) => setTimeout(r, 10));

describe("events route modülü — kayıt, SSE bağlantısı, broadcast ve temizlik", () => {
  test("2 route birebir method/path ve aynı sırayla kaydedilir", () => {
    const { routes, on } = makeRouter();
    registerEventRoutes(on, {
      tickets: { issue: () => ({}) },
      subscribers: new Set(),
      sec: { mode: "ask", liveMode: false, pending: () => [] },
      sessions: { running: new Map() },
      sse,
      json,
    });
    expect(routes.map(([m, , , p]) => `${m} ${p}`)).toEqual(["POST /events/ticket", "GET /events"]);
  });

  test("POST /events/ticket ticket döndürür", async () => {
    const { on, call } = makeRouter();
    registerEventRoutes(on, {
      tickets: { issue: () => ({ ticket: "t-1", expiresInMs: 30000 }) },
      subscribers: new Set(),
      sec: { mode: "ask", liveMode: false, pending: () => [] },
      sessions: { running: new Map() },
      sse,
      json,
    });
    const res = await call("POST", "/events/ticket");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ticket: "t-1", expiresInMs: 30000 });
  });

  test("GET /events: header'lar, open+hello, broadcast'in client'a ulaşması ve kopmada set temizliği", async () => {
    const { on, call } = makeRouter();
    // server.ts'teki mevcut abone kümesi tek örnek olarak enjekte edilir
    const subscribers = new Set<(ev: string, data: unknown) => void>();
    const broadcast = (ev: string, data: unknown) => {
      for (const s of subscribers) s(ev, data);
    };
    const running = new Map<string, AbortController>([["s1", new AbortController()]]);

    registerEventRoutes(on, {
      tickets: { issue: () => ({ ticket: "t", expiresInMs: 1 }) },
      subscribers,
      sec: { mode: "safety_net", liveMode: true, pending: () => [{ id: "p1" }] },
      sessions: { running },
      sse,
      json,
    });

    const res = await call("GET", "/events");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-accel-buffering")).toBe("no");

    // client set'e eklenmiş olmalı (aynı Set örneği)
    expect(subscribers.size).toBe(1);

    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = "";
    const readUntil = async (pred: (b: string) => boolean) => {
      const deadline = Date.now() + 1500;
      while (!pred(buf) && Date.now() < deadline) {
        const r: any = await Promise.race([reader.read(), new Promise((ok) => setTimeout(() => ok({ timeout: true }), 100))]);
        if (r.timeout) continue;
        if (r.done) break;
        if (r.value) buf += dec.decode(r.value, { stream: true });
      }
      return buf;
    };

    await readUntil((b) => b.includes("event: hello"));
    // sse() standart gövdeleri: önce open, sonra hello
    expect(buf).toContain("event: open\ndata: {}\n\n");
    expect(buf).toContain(
      `event: hello\ndata: ${JSON.stringify({ mode: "safety_net", live: true, pending: [{ id: "p1" }], running: ["s1"] })}\n\n`,
    );

    // broadcast client'a ulaşır
    broadcast("step", { text: "merhaba" });
    await readUntil((b) => b.includes("event: step"));
    expect(buf).toContain(`event: step\ndata: ${JSON.stringify({ text: "merhaba" })}\n\n`);

    // bağlantı kopunca (reader.cancel → onClose) abone set'ten çıkarılır
    await reader.cancel();
    await tick();
    expect(subscribers.size).toBe(0);
    // sonraki broadcast hiçbir şey yapmaz / hata fırlatmaz
    expect(() => broadcast("step", { text: "sonra" })).not.toThrow();
  });
});
