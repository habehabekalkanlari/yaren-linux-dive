import { afterEach, describe, expect, test } from "bun:test";
import { matchSkill, registerSkill, runSkill } from "../src/skills/registry";
import "../src/skills/briefing";

const ENV_KEYS = ["YAREN_SKILLS", "YAREN_LAT", "YAREN_LON"] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]])) as Record<string, string | undefined>;

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}

function makeFetch(handler: (url: string) => Response | Promise<Response>): typeof fetch {
  const f = async (input: any) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return handler(url);
  };
  return f as unknown as typeof fetch;
}

function sentenceCount(text: string) {
  return text
    .split(/[.!?]+/)
    .map((s) => s.trim())
    .filter(Boolean).length;
}

describe("Skill sistemi — eşleştirme, izin kapısı ve etkinleştirme", () => {
  test("matchSkill: Türkçe küçük harf ve noktalama duyarsız eşleşir; alakasız cümle null", () => {
    expect(matchSkill("Yaren bugün ne var")?.id).toBe("briefing");
    expect(matchSkill("Yaren, bugün ne var?")?.id).toBe("briefing");
    expect(matchSkill("GÜNAYDIN!")?.id).toBe("briefing");
    expect(matchSkill("haberler ne?")?.id).toBe("briefing");
    expect(matchSkill("bana bir şiir yaz")).toBeNull();
    expect(matchSkill("")).toBeNull();
  });

  test("network skill kapalıyken runSkill hata verir ve fetch çağrılmaz", async () => {
    delete process.env.YAREN_SKILLS;
    let calls = 0;
    const f = makeFetch(async () => {
      calls++;
      return jsonResponse([]);
    });
    await expect(runSkill("briefing", { now: new Date(), fetch: f })).rejects.toThrow(
      "skill kapalı: briefing (ağ izni gerekli)",
    );
    expect(calls).toBe(0);
  });

  test("YAREN_SKILLS=briefing ile açıkken çalışır", async () => {
    process.env.YAREN_SKILLS = "briefing";
    process.env.YAREN_LAT = "41.01";
    process.env.YAREN_LON = "29.01";
    const f = makeFetch(async (url) => {
      if (url === "https://hacker-news.firebaseio.com/v0/topstories.json") return jsonResponse([1]);
      if (url.endsWith("/v0/item/1.json")) return jsonResponse({ title: "Deneme başlığı" });
      return jsonResponse({
        current: { temperature_2m: 10 },
        daily: { temperature_2m_max: [14], temperature_2m_min: [6] },
      });
    });
    const r = await runSkill("briefing", { now: new Date(), fetch: f });
    expect(r.text).toContain("Deneme başlığı");
    expect(r.text).toContain("10");
    expect(r.spoken).toBeTruthy();
  });

  test("action skill onaysız çalışmaz; onaylıyken çalışır", async () => {
    let ran = 0;
    registerSkill({
      id: "test-action",
      name: "Test Eylemi",
      role: "Test",
      triggers: ["test eylemi yap"],
      permissions: ["action"],
      hardRules: ["Onaysız eylem yok"],
      async run() {
        ran++;
        return { text: "eylem yapıldı" };
      },
    });
    process.env.YAREN_SKILLS = "test-action";
    await expect(runSkill("test-action", { now: new Date() })).rejects.toThrow("onay gerekli: test-action");
    expect(ran).toBe(0);
    const ok = await runSkill("test-action", { now: new Date(), approved: true });
    expect(ok.text).toBe("eylem yapıldı");
    expect(ran).toBe(1);

    // action skill de varsayılan kapalı: onay olsa bile YAREN_SKILLS'te yoksa çalışmaz
    delete process.env.YAREN_SKILLS;
    await expect(runSkill("test-action", { now: new Date(), approved: true })).rejects.toThrow("skill kapalı: test-action");
  });

  test("local skill her zaman açık", async () => {
    registerSkill({
      id: "test-local",
      name: "Yerel Test",
      role: "Test",
      triggers: ["yerel test"],
      permissions: ["local"],
      hardRules: [],
      async run() {
        return { text: "yerel sonuç" };
      },
    });
    delete process.env.YAREN_SKILLS;
    const r = await runSkill("test-local", { now: new Date() });
    expect(r.text).toBe("yerel sonuç");
  });
});

describe("briefing skill — Hacker News + Open-Meteo", () => {
  const headlines = ["Yapay zeka haberi", "Kuantum bilgisayar", "Linux çekirdeği", "Açık kaynak araç", "Uzay görevi"];

  test("sahte fetch ile HN başlıkları + hava metne girer; spoken en fazla 3 cümle", async () => {
    process.env.YAREN_SKILLS = "briefing";
    process.env.YAREN_LAT = "41.01";
    process.env.YAREN_LON = "29.01";
    const requested: string[] = [];
    const f = makeFetch(async (url) => {
      requested.push(url);
      if (url === "https://hacker-news.firebaseio.com/v0/topstories.json") return jsonResponse([1, 2, 3, 4, 5, 6]);
      const m = url.match(/\/v0\/item\/(\d+)\.json$/);
      if (m) {
        const n = Number(m[1]);
        if (n === 6) return jsonResponse({ title: "Altıncı başlık" });
        return jsonResponse({ title: headlines[n - 1] });
      }
      if (url.startsWith("https://api.open-meteo.com/v1/forecast?")) {
        expect(url).toContain("latitude=41.01");
        expect(url).toContain("longitude=29.01");
        expect(url).toContain("current=temperature_2m");
        expect(url).toContain("daily=temperature_2m_max,temperature_2m_min");
        expect(url).toContain("timezone=auto");
        return jsonResponse({
          current: { temperature_2m: 12.5 },
          daily: { temperature_2m_max: [15.2], temperature_2m_min: [7.8] },
        });
      }
      return new Response("yok", { status: 404 });
    });

    const r = await runSkill("briefing", { now: new Date("2026-12-17T08:00:00"), fetch: f });
    for (const h of headlines) expect(r.text).toContain(h);
    expect(r.text).toContain("12.5");
    expect(r.text).toContain("15.2");
    expect(r.text).toContain("7.8");
    expect(r.text).not.toContain("Altıncı başlık");
    expect(requested.some((u) => u.endsWith("/v0/item/6.json"))).toBe(false);

    expect(r.spoken).toBeTruthy();
    const n = sentenceCount(r.spoken!);
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThanOrEqual(3);
    expect(r.spoken).toContain("Hacker News'te 5 başlık sohbette.");
    for (const h of headlines) expect(r.spoken).not.toContain(h);
  });

  test("HN patlarsa hava bölümü yine döner", async () => {
    process.env.YAREN_SKILLS = "briefing";
    process.env.YAREN_LAT = "41.01";
    process.env.YAREN_LON = "29.01";
    const f = makeFetch(async (url) => {
      if (url.includes("hacker-news.firebaseio.com")) throw new Error("ağ yok");
      if (url.startsWith("https://api.open-meteo.com/v1/forecast?")) {
        return jsonResponse({
          current: { temperature_2m: 9.4 },
          daily: { temperature_2m_max: [13.1], temperature_2m_min: [5.2] },
        });
      }
      return new Response("yok", { status: 404 });
    });
    const r = await runSkill("briefing", { now: new Date(), fetch: f });
    expect(r.text).toContain("9.4");
    expect(r.text).toContain("13.1");
    expect(r.text).toContain("5.2");
    expect(r.text).not.toContain("Hacker News");
    expect(r.spoken).toBeTruthy();
    expect(r.spoken).not.toContain("Hacker News");
    expect(sentenceCount(r.spoken!)).toBeLessThanOrEqual(3);
  });

  test("YAREN_LAT/YAREN_LON yoksa hava bölümü atlanır, istek atılmaz", async () => {
    process.env.YAREN_SKILLS = "briefing";
    delete process.env.YAREN_LAT;
    delete process.env.YAREN_LON;
    const requested: string[] = [];
    const f = makeFetch(async (url) => {
      requested.push(url);
      if (url === "https://hacker-news.firebaseio.com/v0/topstories.json") return jsonResponse([1]);
      if (url.endsWith("/v0/item/1.json")) return jsonResponse({ title: "Tek başlık" });
      return new Response("yok", { status: 404 });
    });
    const r = await runSkill("briefing", { now: new Date(), fetch: f });
    expect(r.text).toContain("Tek başlık");
    expect(requested.some((u) => u.includes("open-meteo"))).toBe(false);
    expect(r.spoken).toBe("Hacker News'te 1 başlık sohbette.");
    expect(r.spoken).not.toContain("Tek başlık");
    expect(sentenceCount(r.spoken!)).toBeLessThanOrEqual(3);
  });
});
