import { describe, expect, test } from "bun:test";
import { createVoiceSkill } from "../src/voice-skill";

type Opts = {
  taskReply?: any;
  typeReply?: any;
  pressReply?: any;
  match?: any;
  createFails?: boolean;
};

function setup(opts: Opts = {}) {
  const log: string[] = [];
  const c = {
    said: [] as string[],
    broadcasts: [] as { ev: string; data: any }[],
    taskStep: [] as any[],
    typeReplies: [] as any[],
    pressReplies: [] as any[],
    finish: [] as any[],
    voiceIo: null as any,
    created: [] as any[],
    added: [] as any[],
    touched: [] as string[],
    changed: 0,
    logs: [] as string[],
  };
  let pendingTask: any = opts.taskReply ?? null;
  let pendingType: any = opts.typeReply ?? null;
  let pendingPress: any = opts.pressReply ?? null;
  const matchResult = opts.match ?? { matched: false };

  const handler = createVoiceSkill({
    taskService: {
      reply: async (_s: any, text: string, io: any) => {
        log.push("task");
        c.voiceIo = io;
        expect(text).toBeDefined();
        return pendingTask;
      },
    } as any,
    workflows: {
      finishTask: (session: any, outcome: any, io: any) => {
        log.push("workflow");
        c.finish.push({ session, outcome, io });
      },
    } as any,
    typeService: {
      reply: async (_s: any, text: string) => {
        log.push("type");
        expect(text).toBeDefined();
        return pendingType;
      },
    } as any,
    pressService: {
      reply: async (_s: any, text: string) => {
        log.push("press");
        expect(text).toBeDefined();
        return pendingPress;
      },
    } as any,
    taskFeedback: {
      presentTaskStep: (session: string | null, text: string, kind?: string) => void c.taskStep.push({ session, text, kind }),
      presentTypeReply: (r: any) => void c.typeReplies.push(r),
      presentPressReply: (r: any) => void c.pressReplies.push(r),
    } as any,
    matchAndRunSkill: (async (_text: string) => {
      log.push("skill");
      return matchResult;
    }) as any,
    sayOut: (t: string) => void c.said.push(t),
    sessions: {
      create: async (o: any) => {
        log.push("create");
        if (opts.createFails) throw new Error("db kilitli");
        c.created.push(o);
        return { id: "s-new" };
      },
      addMessage: (session: string, role: string, text: string, meta?: unknown) => {
        c.added.push({ session, role, text, meta });
        return c.added.length;
      },
      touch: (id: string) => void c.touched.push(id),
      changed: () => void c.changed++,
    },
    broadcast: (ev, data) => void c.broadcasts.push({ ev, data }),
  });

  const origLog = console.log;
  console.log = (...a: unknown[]) => void c.logs.push(a.map(String).join(" "));
  return {
    handler,
    log,
    c,
    restore: () => void (console.log = origLog),
    setTask: (v: any) => void (pendingTask = v),
    setType: (v: any) => void (pendingType = v),
    setPress: (v: any) => void (pendingPress = v),
  };
}

describe("voice-skill — sıra, onay akışı ve skill dalları", () => {
  test("bekleyen görev yanıtı: taskService.reply önce çalışır, workflows.finishTask çağrılır ve erken döner", async () => {
    const s = setup({ taskReply: { outcome: "completed", message: "bitti" } });
    try {
      await s.handler("evet");
      expect(s.log).toEqual(["task", "workflow"]);
      expect(s.c.finish.length).toBe(1);
      expect(s.c.finish[0]).toMatchObject({ session: null, outcome: "completed" });
      expect(s.c.finish[0].io.speak).toBeTypeOf("function");
      // voiceIo.step → taskFeedback.presentTaskStep(session ?? null, msg, kind)
      expect(s.c.voiceIo.session).toBeNull();
      s.c.voiceIo.step("adım", "info", "s9");
      expect(s.c.taskStep).toEqual([{ session: "s9", text: "adım", kind: "info" }]);
      s.c.voiceIo.step("adım2", "deny");
      expect(s.c.taskStep.at(-1)).toEqual({ session: null, text: "adım2", kind: "deny" });
      // sayOut doğrudan çağrılmadı; finishTask akışına bırakıldı
      expect(s.c.said).toEqual([]);
    } finally {
      s.restore();
    }
  });

  test("type onayı: taskReply yoksa typeService.reply → presentTypeReply ve erken dönüş", async () => {
    const s = setup({ typeReply: { session: "s1", message: "yazıldı", outcome: "approved" } });
    try {
      await s.handler("evet");
      expect(s.log).toEqual(["task", "type"]);
      expect(s.c.typeReplies).toEqual([{ session: "s1", message: "yazıldı", outcome: "approved" }]);
      expect(s.c.pressReplies).toEqual([]);
      expect(s.c.said).toEqual([]);
    } finally {
      s.restore();
    }
  });

  test("press onayı: task ve type yoksa pressService.reply → presentPressReply ve erken dönüş", async () => {
    const s = setup({ pressReply: { session: "s1", message: "basıldı", outcome: "approved" } });
    try {
      await s.handler("bas");
      expect(s.log).toEqual(["task", "type", "press"]);
      expect(s.c.pressReplies).toEqual([{ session: "s1", message: "basıldı", outcome: "approved" }]);
    } finally {
      s.restore();
    }
  });

  test("eşleşme yoksa: sayOut(text) ve hiçbir oturum/oturum mesajı yok", async () => {
    const s = setup({ match: { matched: false } });
    try {
      await s.handler("hava nasıl");
      expect(s.log).toEqual(["task", "type", "press", "skill"]);
      expect(s.c.said).toEqual(["hava nasıl"]);
      expect(s.c.created).toEqual([]);
      expect(s.c.broadcasts).toEqual([]);
    } finally {
      s.restore();
    }
  });

  test("skill kapalı (enabled:false): log basılır, sayOut(text), çalıştırma yok", async () => {
    const s = setup({ match: { matched: true, enabled: false, skillId: "weather" } });
    try {
      await s.handler("hava durumu");
      expect(s.c.said).toEqual(["hava durumu"]);
      expect(s.c.created).toEqual([]);
      expect(s.c.logs.some((l) => l.includes("[skill] matched=weather enabled=false"))).toBe(true);
    } finally {
      s.restore();
    }
  });

  test("skill hata verirse (error alanı): hata loglanır, sayOut(error), oturum açılmaz", async () => {
    const s = setup({ match: { matched: true, enabled: true, skillId: "weather", error: "servis yok" } });
    try {
      await s.handler("hava durumu");
      expect(s.c.said).toEqual(["servis yok"]);
      expect(s.c.created).toEqual([]);
      expect(s.c.logs.some((l) => l.includes("[skill] matched=weather error=servis yok"))).toBe(true);
    } finally {
      s.restore();
    }
  });

  test("skill başarılı: spoken tercih edilir, oturum açılır, mesajlar + chat:done broadcast, başlık 80 karakter", async () => {
    const s = setup({
      match: { matched: true, enabled: true, skillId: "weather", result: { spoken: "  Güneşli  ", text: "Hava güneşli" } },
    });
    try {
      const longText = "x".repeat(120);
      await s.handler(longText);
      expect(s.c.said).toEqual(["Güneşli"]); // trim edilmiş spoken
      expect(s.log).toEqual(["task", "type", "press", "skill", "create"]);
      expect(s.c.created.length).toBe(1);
      expect(s.c.created[0].title.length).toBe(80);
      expect(s.c.created[0].title.startsWith("🎙 ")).toBe(true);
      expect(s.c.added).toEqual([
        { session: "s-new", role: "user", text: longText, meta: { origin: "voice" } },
        { session: "s-new", role: "assistant", text: "Hava güneşli", meta: { skill: "weather" } },
      ]);
      expect(s.c.touched).toEqual(["s-new"]);
      expect(s.c.changed).toBe(1);
      expect(s.c.broadcasts).toEqual([{ ev: "chat:done", data: { session: "s-new", reason: "skill", skill: "weather" } }]);
      expect(s.c.logs.some((l) => l.includes("[skill] matched=weather enabled=true"))).toBe(true);
    } finally {
      s.restore();
    }
  });

  test("spoken yoksa result.text seslendirilir; oturum açma hatası yutulur ve loglanır", async () => {
    const s = setup({
      match: { matched: true, enabled: true, skillId: "weather", result: { text: "Hava bulutlu" } },
      createFails: true,
    });
    try {
      await expect(s.handler("hava")).resolves.toBeUndefined(); // hata yutulur
      expect(s.c.said).toEqual(["Hava bulutlu"]);
      expect(s.c.logs.some((l) => l.includes("[skill] chat error=db kilitli"))).toBe(true);
      expect(s.c.broadcasts).toEqual([]);
    } finally {
      s.restore();
    }
  });
});
