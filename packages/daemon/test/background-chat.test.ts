import { describe, expect, test } from "bun:test";
import { createBackgroundChat } from "../src/background-chat";

function setup(mode: "ok" | "throw" | "replace-ctrl" = "ok", snapshotFails = false) {
  const log: string[] = [];
  const running = new Map<string, AbortController>();
  const snapshots: string[] = [];
  const broadcasts: { ev: string; data: any }[] = [];
  const speakEvents: { session: string; ev: string; data: unknown }[] = [];
  const runCalls: any[] = [];
  let changed = 0;
  const chatDeps = { marker: "deps" } as any;

  const chatSpeak: any = {
    start: (id: string) => void (log.push(`start:${id}`), speakEvents.push({ session: id, ev: "_start", data: null })),
    end: (id: string) => void (log.push(`end:${id}`), speakEvents.push({ session: id, ev: "_end", data: null })),
    event: (session: string, ev: string, data: unknown) => {
      log.push(`event:${ev}`);
      speakEvents.push({ session, ev, data });
    },
  };

  const sessions: any = {
    running,
    changed: () => void changed++,
    snapshot: async (id: string) => {
      snapshots.push(id);
      if (snapshotFails) throw new Error("snapshot hatası");
    },
  };

  const runChat = (async (_deps: any, req: any, emit: (ev: string, data: unknown) => void, signal: AbortSignal) => {
    runCalls.push({ deps: _deps, req, signal });
    if (mode === "throw") throw new Error("model koptu");
    if (mode === "replace-ctrl") {
      running.set(req.session, new AbortController()); // akış sırasında yeni denetleyici kondu
      return;
    }
    emit("token", { text: "mer" });
    emit("done", { reason: "stop" });
  }) as any;

  const runInBackground = createBackgroundChat({
    sessions,
    chatDeps,
    runChat,
    chatSpeak,
    broadcast: (ev, data) => void broadcasts.push({ ev, data }),
  });

  return {
    runInBackground,
    log,
    running,
    snapshots,
    broadcasts,
    speakEvents,
    runCalls,
    chatDeps,
    changed: () => changed,
  };
}

describe("background-chat — arka plan akışı uçtan uca", () => {
  test("başarı yolu: oturum kaydı, chatSpeak start→event→end, broadcast formatı, snapshot ve temizlik", async () => {
    const s = setup("ok");
    await s.runInBackground("s1", "selam", "schedule");

    expect(s.runCalls.length).toBe(1);
    expect(s.runCalls[0].deps).toBe(s.chatDeps);
    expect(s.runCalls[0].req).toEqual({ session: "s1", text: "selam", origin: "schedule" });
    expect(s.runCalls[0].signal).toBeInstanceOf(AbortSignal);

    // sıra: start → olaylar (broadcast+chatSpeak.event) → end
    expect(s.log).toEqual(["start:s1", "event:token", "event:done", "end:s1"]);
    expect(s.broadcasts).toEqual([
      { ev: "chat:token", data: { session: "s1", text: "mer" } },
      { ev: "chat:done", data: { session: "s1", reason: "stop" } },
    ]);
    expect(s.speakEvents.filter((e) => e.ev !== "_start" && e.ev !== "_end")).toEqual([
      { session: "s1", ev: "token", data: { text: "mer" } },
      { session: "s1", ev: "done", data: { reason: "stop" } },
    ]);

    expect(s.running.has("s1")).toBe(false);
    expect(s.snapshots).toEqual(["s1"]);
    expect(s.changed()).toBe(2); // başta + sonda
  });

  test("origin 'voice' aynen geçer", async () => {
    const s = setup("ok");
    await s.runInBackground("s2", "test", "voice");
    expect(s.runCalls[0].req.origin).toBe("voice");
  });

  test("oturum zaten çalışıyorsa hata fırlatır; akış/başlangıç yapılmaz", async () => {
    const s = setup("ok");
    s.running.set("s1", new AbortController());
    await expect(s.runInBackground("s1", "selam", "schedule")).rejects.toThrow("Bu oturumda zaten çalışan bir istek var");
    expect(s.log).toEqual([]);
    expect(s.runCalls).toEqual([]);
    expect(s.snapshots).toEqual([]);
    expect(s.changed()).toBe(0);
  });

  test("hata yolu: runChat reddetse de chatSpeak.end, running temizliği, snapshot ve changed çalışır", async () => {
    const s = setup("throw");
    await expect(s.runInBackground("s1", "selam", "schedule")).rejects.toThrow("model koptu");
    expect(s.log).toEqual(["start:s1", "end:s1"]);
    expect(s.running.has("s1")).toBe(false);
    expect(s.snapshots).toEqual(["s1"]);
    expect(s.changed()).toBe(2);
  });

  test("snapshot hatası yutulur, kapanış tamamlanır", async () => {
    const s = setup("ok", true);
    await expect(s.runInBackground("s1", "selam", "schedule")).resolves.toBeUndefined();
    expect(s.log).toEqual(["start:s1", "event:token", "event:done", "end:s1"]);
    expect(s.running.has("s1")).toBe(false);
    expect(s.snapshots).toEqual(["s1"]);
    expect(s.changed()).toBe(2);
  });

  test("finally, akış sırasında değiştirilen denetleyiciyi silmez", async () => {
    const s = setup("replace-ctrl");
    await s.runInBackground("s1", "selam", "schedule");
    // runChat içinde konan yeni ctrl korunur (kimlik eşleşmediği için silinmez)
    expect(s.running.has("s1")).toBe(true);
    expect(s.log).toEqual(["start:s1", "end:s1"]);
  });
});
