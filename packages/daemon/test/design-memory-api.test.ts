import { describe, expect, test } from "bun:test";
import { startDaemon, type Daemon } from "./helpers";

const PORTS: [number, number, number] = [14473, 14474, 14475];
const OFF = { YAREN_PROVIDER_PORTS: "1,1,1", YAREN_SCHEDULER: "0", YAREN_MASCOT_CURSOR: "0", YAREN_VOICE_PREWARM: "0" };
const postJson = (base: string, path: string, body: unknown) =>
  fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const patchJson = (base: string, path: string, body: unknown) =>
  fetch(base + path, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("Tasarım — daemon API: hafıza (görev + kapsamlı not + FTS + geçmiş)", () => {
  let d: Daemon;

  test("görev durumu, not kapsamları, arama, düzenle/unut/temizle, gizli bilgi 422", async () => {
    d = await startDaemon({ port: PORTS[0], providerPorts: PORTS, env: { ...OFF } });
    try {
      const t = await (await postJson(d.base, "/memory/tasks", { title: "terminal görevi" })).json();
      expect(t.task).toMatchObject({ title: "terminal görevi", state: "active" });
      expect((await postJson(d.base, "/memory/tasks", { title: "" })).status).toBe(400);
      const busy = await (await patchJson(d.base, `/memory/tasks/${t.task.id}`, { state: "interrupted" })).json();
      expect(busy.task.state).toBe("interrupted");

      const n = await (await postJson(d.base, "/memory/notes", { scope: "task", taskId: t.task.id, keyPath: "hedef", content: "terminale git" })).json();
      expect(n.ok).toBe(true);
      expect((await postJson(d.base, "/memory/notes", { scope: "preference", keyPath: "dil", content: "Türkçe" })).status).toBe(200);
      const secret = await postJson(d.base, "/memory/notes", { scope: "global", keyPath: "k", content: "sk-abc123456789" });
      expect(secret.status).toBe(422);
      expect((await secret.json()).error).toContain("secretRejected");

      const found = await (await fetch(`${d.base}/memory/search?q=${encodeURIComponent("terminale")}`)).json();
      expect(found.notes.some((x: any) => x.key_path === "hedef")).toBe(true);

      const edited = await (await patchJson(d.base, `/memory/notes/${n.note.id}`, { content: "tarayıcıyı aç" })).json();
      expect(edited.note.content).toBe("tarayıcıyı aç");
      expect((await fetch(`${d.base}/memory/notes/${n.note.id}`, { method: "DELETE" })).status).toBe(200);
      const cleared = await (await postJson(d.base, "/memory/notes/clear", { scope: "preference" })).json();
      expect(cleared.cleared).toBe(1);

      const h = await (await postJson(d.base, "/memory/history", { taskId: t.task.id, role: "user", text: "merhaba" })).json();
      expect(h.ok).toBe(true);
      expect((await postJson(d.base, "/memory/history", { taskId: t.task.id, role: "user", text: "ghp_abcdefghij123456" })).status).toBe(422);
      const hist = await (await fetch(`${d.base}/memory/history?task=${t.task.id}`)).json();
      expect(hist.entries.map((e: any) => e.text)).toEqual(["merhaba"]);
    } finally {
      await d.stop();
    }
  }, 30_000);
});
