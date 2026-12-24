import { describe, expect, test } from "bun:test";
import { BadJsonError, body, guardBody, resolveRequestId } from "../src/http";
import { containsSecret as redactContainsSecret, registerSecret } from "../src/redact";
import { containsSecret as memoryContainsSecret } from "../src/memory";
import { BargeDetector as EarBarge } from "../src/voice-ear";
import { BargeDetector } from "../src/barge";
import { AgentTasks as AgentReexport } from "../src/agent";
import { AgentTasks } from "../src/agent-tasks";
import { fetchWeather, webSearch } from "../src/web";
import { startDaemon } from "./helpers";

describe("sertleştirme — http yardımcıları", () => {
  test("body(): boş gövde → {}, bozuk JSON → BadJsonError", async () => {
    expect(await body(new Request("http://127.0.0.1:4096/x", { method: "POST", body: "" }))).toEqual({});
    expect(await body(new Request("http://127.0.0.1:4096/x", { method: "POST", body: "   " }))).toEqual({});
    expect(await body(new Request("http://127.0.0.1:4096/x", { method: "POST", body: '{"a":1}' }))).toEqual({ a: 1 });
    await expect(body(new Request("http://127.0.0.1:4096/x", { method: "POST", body: "{bozuk" }))).rejects.toBeInstanceOf(BadJsonError);
  });

  test("resolveRequestId(): geçerli başlığı korur, geçersiz/boş için yeni üretir", () => {
    expect(resolveRequestId(new Request("http://127.0.0.1:4096/", { headers: { "x-request-id": "req-abc_123" } }))).toBe("req-abc_123");
    const generated = resolveRequestId(new Request("http://127.0.0.1:4096/", { headers: { "x-request-id": "bad id!" } }));
    expect(generated.length).toBe(12);
    expect(generated).not.toContain(" ");
    expect(resolveRequestId(new Request("http://127.0.0.1:4096/")).length).toBe(12);
  });

  test("guardBody(): /voice/transcribe parametreli octet-stream kabul eder, diğerlerini reddeder", () => {
    const okVoice = new Request("http://127.0.0.1:4096/voice/transcribe", {
      method: "POST",
      headers: { "content-type": "application/octet-stream; charset=binary" },
    });
    expect(guardBody(okVoice)).toBeNull();
    const badText = new Request("http://127.0.0.1:4096/sessions", {
      method: "POST",
      headers: { "content-type": "text/plain" },
    });
    expect(guardBody(badText)?.status).toBe(415);
  });
});

describe("sertleştirme — web.ts sınırlar ve redirect", () => {
  test("fetchWeather ve webSearch redirect: error gönderir ve boyut sınırını uygular", async () => {
    const seenRedirects: (RequestRedirect | undefined)[] = [];
    const huge = "x".repeat(3 * 1024 * 1024);
    const f = (async (_url: any, init?: RequestInit) => {
      seenRedirects.push(init?.redirect);
      return new Response(huge, { status: 200 });
    }) as unknown as typeof fetch;

    await expect(fetchWeather("Istanbul", f)).rejects.toThrow("Yanıt boyutu sınırı aşıldı");
    await expect(webSearch("test", 3, f)).rejects.toThrow("Yanıt boyutu sınırı aşıldı");
    expect(seenRedirects).toEqual(["error", "error"]);
  });
});

describe("sertleştirme — tek kaynak ve yeniden dışa aktarımlar", () => {
  test("memory.containsSecret ve redact.containsSecret aynı fonksiyon; yeni token tiplerini yakalar", () => {
    expect(memoryContainsSecret).toBe(redactContainsSecret);
    expect(redactContainsSecret("gho_1234567890abcdef")).toBe(true);
    expect(redactContainsSecret("glpat-1234567890abcdef")).toBe(true);
    registerSecret("yaren-custom-secret-token");
    expect(redactContainsSecret("burada yaren-custom-secret-token var")).toBe(true);
  });

  test("barge.ts ve agent-tasks.ts geriye dönük re-export kimliğini korur", () => {
    expect(EarBarge).toBe(BargeDetector);
    expect(AgentReexport).toBe(AgentTasks);
  });
});

describe("sertleştirme — daemon uçtan uca", () => {
  test("x-request-id döner, bozuk JSON ve bozuk URL 400 verir (500 değil)", async () => {
    const d = await startDaemon({
      port: 14991,
      providerPorts: [14992, 14993, 14994],
      env: { YAREN_SCHEDULER: "0", YAREN_BRIEFING: "0", YAREN_WAKE: "0" },
    });
    try {
      const h = await fetch(`${d.base}/health`, { headers: { "x-request-id": "test-req-01" } });
      expect(h.status).toBe(200);
      expect(h.headers.get("x-request-id")).toBe("test-req-01");

      const badJson = await fetch(`${d.base}/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not-json",
      });
      expect(badJson.status).toBe(400);
      expect(badJson.headers.get("x-request-id")).toBeTruthy();

      const badUrl = await fetch(`${d.base}/%E0%A4%A`);
      expect(badUrl.status).toBe(400);
    } finally {
      await d.stop();
    }
  });
});
