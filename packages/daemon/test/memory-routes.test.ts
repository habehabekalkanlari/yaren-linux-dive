import { describe, expect, test } from "bun:test";
import { MemoryStore } from "../src/memory";
import { bad, body, json } from "../src/http";
import { registerMemoryRoutes, type OnRoute, type Route } from "../src/routes/memory";

/** server.ts'teki on() ile aynı regex üretimi; yakalanan route'ları sırayla gezmek için. */
function makeRouter() {
  const routes: [string, RegExp, Route, string][] = [];
  const on: OnRoute = (method, path, h) => {
    routes.push([method, new RegExp("^" + path.replace(/:[a-z]+/g, "([^/]+)") + "$"), h, path]);
    return routes.length;
  };
  const memory = new MemoryStore(":memory:");
  registerMemoryRoutes(on, { memory, json, bad, body });
  async function call(method: string, path: string, payload?: unknown) {
    const url = new URL("http://127.0.0.1:4096" + path);
    const req = new Request(url, {
      method,
      headers: payload !== undefined ? { "content-type": "application/json" } : undefined,
      body: payload !== undefined ? JSON.stringify(payload) : undefined,
    });
    for (const [m, re, h] of routes) {
      if (m !== method) continue;
      const match = url.pathname.match(re);
      if (!match) continue;
      return h(req, url, match.slice(1).map(decodeURIComponent));
    }
    return new Response("bulunamadı", { status: 404 });
  }
  return { routes, call, memory };
}

describe("memory route modülü — kayıt ve temel CRUD regresyonu", () => {
  test("13 route birebir method/path ve aynı sırayla kaydedilir", () => {
    const { routes } = makeRouter();
    expect(routes.map(([m, , , p]) => `${m} ${p}`)).toEqual([
      "GET /memory/tasks",
      "POST /memory/tasks",
      "PATCH /memory/tasks/:id",
      "GET /memory/notes",
      "POST /memory/notes",
      "PATCH /memory/notes/:id",
      "DELETE /memory/notes/:id",
      "POST /memory/notes/clear",
      "GET /memory/search",
      "GET /memory/history",
      "POST /memory/history",
      "DELETE /memory/history/:id",
      "POST /memory/history/clear",
    ]);
  });

  test("görev + not + geçmiş CRUD akışı ve clear route'ları parametreli route'lara takılmaz", async () => {
    const { call } = makeRouter();

    // Görevler
    expect(await (await call("POST", "/memory/tasks", { title: "" })).json()).toEqual({ error: "title gerekli" });
    const created = await call("POST", "/memory/tasks", { title: "regresyon görevi" });
    expect(created.status).toBe(200);
    const task = (await created.json()).task;
    expect(task).toMatchObject({ title: "regresyon görevi", state: "active" });
    expect((await call("PATCH", `/memory/tasks/${task.id}`, { state: "geçersiz" })).status).toBe(400);
    expect((await (await call("PATCH", `/memory/tasks/${task.id}`, { state: "paused" })).json()).task.state).toBe("paused");
    expect((await (await call("GET", "/memory/tasks")).json()).tasks.length).toBe(1);

    // Notlar
    expect((await call("POST", "/memory/notes", { scope: "global", keyPath: "k", content: "v" })).status).toBe(200);
    const notes = (await (await call("GET", "/memory/notes?scope=global")).json()).notes;
    expect(notes.length).toBe(1);
    const noteId = notes[0].id;
    expect((await (await call("PATCH", `/memory/notes/${noteId}`, { content: "yeni değer" })).json()).note.content).toBe("yeni değer");
    expect((await (await call("GET", "/memory/search?q=yeni")).json()).notes.length).toBe(1);
    // /memory/notes/clear POST → clear route'una gitmeli (parametreli route'a değil)
    const clearedNotes = await call("POST", "/memory/notes/clear", { scope: "global" });
    expect(clearedNotes.status).toBe(200);
    expect((await clearedNotes.json()).cleared).toBe(1);
    expect((await (await call("GET", "/memory/notes")).json()).notes.length).toBe(0);
    expect((await call("POST", "/memory/notes/clear", { scope: "geçersiz" })).status).toBe(400);

    // Geçmiş
    expect((await call("POST", "/memory/history", { taskId: task.id, role: "user", text: "merhaba" })).status).toBe(200);
    const hist = (await (await call("GET", "/memory/history")).json()).entries;
    expect(hist.length).toBe(1);
    // /memory/history/clear POST → clear route'una gitmeli
    const clearedHist = await call("POST", "/memory/history/clear", {});
    expect(clearedHist.status).toBe(200);
    expect((await clearedHist.json()).cleared).toBe(1);
    expect((await (await call("GET", "/memory/history")).json()).entries.length).toBe(0);
  });

  test("gizli bilgi içeren not 422 ile reddedilir (davranış korunur)", async () => {
    const { call } = makeRouter();
    const r = await call("POST", "/memory/notes", { scope: "global", keyPath: "token", content: "gho_1234567890abcdef" });
    expect(r.status).toBe(422);
    expect((await r.json()).error).toContain("secretRejected");
  });
});
