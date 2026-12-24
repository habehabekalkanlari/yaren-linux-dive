import { describe, expect, test } from "bun:test";
import { createEventsHub } from "../src/events-hub";
import { json } from "../src/http";
import { registerEventRoutes, type OnRoute, type Route } from "../src/routes/events";

describe("events-hub — abone ol, broadcast al, kopunca temizlik", () => {
  test("createEventsHub her çağrıda tek örnek döner; abonelere aynı sırayla aynı veriyi yayınlar", () => {
    const hub1 = createEventsHub();
    const hub2 = createEventsHub();
    expect(hub1).not.toBe(hub2);
    expect(hub1.broadcast).toBeTypeOf("function");
    expect(hub1.subscribers).toBeInstanceOf(Set);
    expect(hub1.subscribers.size).toBe(0);

    // abone yokken broadcast hata fırlatmaz
    expect(() => hub1.broadcast("x", { a: 1 })).not.toThrow();

    const a: { ev: string; data: unknown }[] = [];
    const b: { ev: string; data: unknown }[] = [];
    const subA = (ev: string, data: unknown) => void a.push({ ev, data });
    const subB = (ev: string, data: unknown) => void b.push({ ev, data });
    hub1.subscribers.add(subA);
    hub1.subscribers.add(subB);
    expect(hub1.subscribers.size).toBe(2);

    hub1.broadcast("step", { text: "merhaba" });
    hub1.broadcast("done", { reason: "stop" });
    expect(a).toEqual([
      { ev: "step", data: { text: "merhaba" } },
      { ev: "done", data: { reason: "stop" } },
    ]);
    expect(b).toEqual(a);

    // abonelikten çıkma: sadece kalan abone alır
    hub1.subscribers.delete(subA);
    expect(hub1.subscribers.size).toBe(1);
    hub1.broadcast("step", { text: "sonra" });
    expect(a.length).toBe(2);
    expect(b.at(-1)).toEqual({ ev: "step", data: { text: "sonra" } });
    expect(hub2.subscribers.size).toBe(0); // diğer örnek etkilenmez
  });

  test("events route'u aynı hub örneğini kullanır: bağlantıda eklenir, broadcast ulaşır, kopmada silinir", () => {
    const routes: [string, RegExp, Route][] = [];
    const on: OnRoute = (method, path, h) => {
      routes.push([method, new RegExp("^" + path.replace(/:[a-z]+/g, "([^/]+)") + "$"), h]);
      return routes.length;
    };
    const hub = createEventsHub();
    let capturedOpts: any = null;
    let delivered: { ev: string; data: unknown }[] = [];
    const fakeSse = ((run: any, opts: any) => {
      capturedOpts = opts;
      const emit = (ev: string, data: unknown) => void delivered.push({ ev, data });
      run(emit);
      return new Response("sse", { status: 200 });
    }) as any;
    registerEventRoutes(on, {
      tickets: { issue: () => ({}) },
      subscribers: hub.subscribers,
      sec: { mode: "ask", liveMode: false, pending: () => [] },
      sessions: { running: new Map() },
      sse: fakeSse,
      json,
    });
    const h = routes.find(([m, re]) => m === "GET" && re.test("/events"))![2];
    h(new Request("http://127.0.0.1:4096/events"), new URL("http://127.0.0.1:4096/events"), []);

    // route, enjekte edilen hub'ın aynı Set'ine ekledi
    expect(hub.subscribers.size).toBe(1);
    // hub üzerinden yayın client emit'ine ulaşır (hello + step)
    hub.broadcast("step", { text: "x" });
    expect(delivered.map((d) => d.ev)).toEqual(["hello", "step"]);
    expect(delivered.at(-1)!.data).toEqual({ text: "x" });

    // bağlantı koptu → onClose → hub Set'inden silinir
    capturedOpts.onClose();
    expect(hub.subscribers.size).toBe(0);
    delivered = [];
    hub.broadcast("step", { text: "y" });
    expect(delivered).toEqual([]);
  });
});
