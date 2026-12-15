import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseReasoningMode, ThinkSplitter } from "../src/reasoning";
import {
  nextReasoning,
  parseReasoningMode as uiParseMode,
  reasoningHeader,
  REASONING_LABEL,
  REASONING_MODES,
} from "../../ui/src/reasoning";
import { fakeYdotool } from "./fake-ydotool";
import { fakeOllama, post, readSse, startDaemon } from "./helpers";

const ydo = fakeYdotool();
const OFF = { ...ydo.env, YAREN_SCHEDULER: "0" };
const PORTS = (p: number): [number, number, number] => [p, p + 1, p + 2];

describe("Görev 3 — ThinkSplitter ve UI reasoning mantığı", () => {
  test("think bloğu token sınırında bölünse de ayrılır; asıl cevap dışarıda kalır", () => {
    const s = new ThinkSplitter();
    const r1 = s.push("<thi");
    expect(r1).toEqual({ reasoning: "", answer: "" });
    const r2 = s.push("nk>önce düşün</thi");
    expect(r2.reasoning).toBe("önce düşün");
    expect(r2.answer).toBe("");
    const r3 = s.push("nk>Merhaba ");
    expect(r3.reasoning).toBe("");
    expect(r3.answer).toBe("Merhaba ");
    const r4 = s.push("dünya");
    expect(r4.answer).toBe("dünya");
    expect(s.flush()).toEqual({ reasoning: "", answer: "" });
  });

  test("think yoksa düz metin aynen cevap; kapanmamış think akışta reasoning'e düşer; flush tamponu boşaltır", () => {
    const a = new ThinkSplitter();
    expect(a.push("düz cevap < değil")).toEqual({ reasoning: "", answer: "düz cevap < değil" });
    const b = new ThinkSplitter();
    expect(b.push("<think>yarım kaldı")).toEqual({ reasoning: "yarım kaldı", answer: "" });
    expect(b.flush()).toEqual({ reasoning: "", answer: "" });
    // olası etiket yarım kaldıysa (ör. "<thi") flush geri verir
    const c = new ThinkSplitter();
    expect(c.push("abc<thi")).toEqual({ reasoning: "", answer: "abc" });
    expect(c.flush()).toEqual({ reasoning: "", answer: "<thi" });
  });

  test("akıl modu: parse + Low/Med/High etiketleri; başlık biçimi 'Akıl Yürütme - 2.3sn'", () => {
    expect(parseReasoningMode("low")).toBe("low");
    expect(parseReasoningMode("high")).toBe("high");
    expect(parseReasoningMode("med")).toBe("med");
    expect(parseReasoningMode("xyz")).toBe("med");
    expect(parseReasoningMode(undefined)).toBe("med");
    expect(uiParseMode("low")).toBe("low");
    expect(REASONING_MODES).toEqual(["low", "med", "high"]);
    expect(REASONING_LABEL.high).toBe("High");
    expect(reasoningHeader({ ms: 2300, streaming: false })).toBe("Akıl Yürütme - 2.3sn");
    expect(reasoningHeader({ ms: 0, streaming: false })).toBe("Akıl Yürütme - 0.0sn");
    expect(reasoningHeader({ ms: null, streaming: true })).toBe("Akıl Yürütme - düşünüyor…");
  });

  test("UI reasoning durumu: reasoning → reasoning_end → done; sıfırlanınca null", () => {
    let st = nextReasoning(null, "reasoning", { text: "abc" })!;
    expect(st.text).toBe("abc");
    expect(st.streaming).toBe(true);
    st = nextReasoning(st, "reasoning", { text: "def" })!;
    expect(st.text).toBe("abcdef");
    st = nextReasoning(st, "reasoning_end", { ms: 2300 })!;
    expect(st.ms).toBe(2300);
    expect(st.streaming).toBe(false);
    st = nextReasoning(st, "done", {})!;
    expect(st.ms).toBe(2300); // reasoning_end süresi korunur
    expect(nextReasoning(null, "done", {})).toBeNull();
  });
});

describe("Görev 3 — <think> akışı: ana chat temiz, çekmece verisi ayrı, DB/audit'e yazılmaz", () => {
  test("reasoning olayları ayrı gelir; DB'de/audit.log'da/session.json'da thinking yok", async () => {
    const fake = fakeOllama(14341, { reply: "", chunks: ["<thi", "nk>gizli düşünce</thi", "nk>Görünen ", "cevap"], delayMs: 25 });
    const d = await startDaemon({ port: 14342, providerPorts: PORTS(14341), env: OFF });
    try {
      const { session } = await (await post(d.base, "/sessions", { title: "reason" })).json();
      const events = await readSse(await post(d.base, "/chat/stream", { session: session.id, text: "merhaba", reasoning: "high" }));

      const reasoningText = events.filter((e) => e.ev === "reasoning").map((e) => e.data.text).join("");
      const answerText = events.filter((e) => e.ev === "token").map((e) => e.data.text).join("");
      expect(reasoningText).toBe("gizli düşünce");
      expect(answerText).toBe("Görünen cevap"); // ana akışta think YOK
      const re = events.find((e) => e.ev === "reasoning_end");
      expect(re).toBeTruthy();
      expect(typeof re!.data.ms).toBe("number");
      expect(re!.data.ms).toBeGreaterThanOrEqual(0);
      expect(events.some((e) => e.ev === "action")).toBe(false);
      expect(events.find((e) => e.ev === "done")?.data.reason).toBe("stop");

      // High modu sistem istemine direktif olarak gitti
      expect(fake.bodies.at(-1)!.messages[0].content).toContain("Akıl yürütme modu: high");

      // DB: asistan mesajı yalnızca cevap; thinking hiç yok
      const s = await (await fetch(`${d.base}/sessions/${session.id}`)).json();
      const assistant = s.messages.filter((m: any) => m.role === "assistant");
      expect(assistant).toHaveLength(1);
      expect(assistant[0].content).toBe("Görünen cevap");
      expect(JSON.stringify(s)).not.toContain("gizli düşünce");

      // Disk: dive.db (+wal), audit.log, session.json → thinking yazılmadı
      for (const f of ["dive.db", "dive.db-wal", "audit.log", join("sessions", session.id, "session.json")]) {
        const p = join(d.data, f);
        if (existsSync(p)) expect(readFileSync(p, "utf8").includes("gizli düşünce")).toBe(false);
      }
    } finally {
      await d.stop();
      fake.stop();
    }
  });

  test("Low / Med (varsayılan) modları sistem istemine yansır", async () => {
    const fake = fakeOllama(14345, { reply: "Kısa cevap." });
    const d = await startDaemon({ port: 14346, providerPorts: PORTS(14345), env: OFF });
    try {
      const { session } = await (await post(d.base, "/sessions", { title: "mod" })).json();
      await readSse(await post(d.base, "/chat/stream", { session: session.id, text: "bir", reasoning: "low" }));
      expect(fake.bodies.at(-1)!.messages[0].content).toContain("Akıl yürütme modu: low");
      await readSse(await post(d.base, "/chat/stream", { session: session.id, text: "iki" }));
      expect(fake.bodies.at(-1)!.messages[0].content).toContain("Akıl yürütme modu: med"); // varsayılan
    } finally {
      await d.stop();
      fake.stop();
    }
  });

  test("sağlayıcı thinking alanı (Ollama message.thinking) da reasoning'e gider, cevaba karışmaz", async () => {
    const fake = fakeOllama(14347, { reply: "Temiz cevap", thinking: "sağlayıcı düşüncesi" });
    const d = await startDaemon({ port: 14348, providerPorts: PORTS(14347), env: OFF });
    try {
      const { session } = await (await post(d.base, "/sessions", { title: "thinking" })).json();
      const events = await readSse(await post(d.base, "/chat/stream", { session: session.id, text: "selam" }));
      expect(events.filter((e) => e.ev === "reasoning").map((e) => e.data.text).join("")).toBe("sağlayıcı düşüncesi");
      expect(events.filter((e) => e.ev === "token").map((e) => e.data.text).join("")).toBe("Temiz cevap");
      const s = await (await fetch(`${d.base}/sessions/${session.id}`)).json();
      expect(JSON.stringify(s)).not.toContain("sağlayıcı düşüncesi");
      expect(s.messages.find((m: any) => m.role === "assistant").content).toBe("Temiz cevap");
    } finally {
      await d.stop();
      fake.stop();
    }
  });
});
