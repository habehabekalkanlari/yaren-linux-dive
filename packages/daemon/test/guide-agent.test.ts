import { describe, expect, test } from "bun:test";
import { runAction, validateAction } from "../src/actions";
import {
  guideAgentSpeechText,
  guideSpeechText,
  runGuideFlow,
  type GuideResult,
} from "../src/guide";
import { extractGuideQuery, isGuideLookupIntent } from "../src/intent";

const CLOSE_TAB: GuideResult = { found: true, name: "Close Tab", role: "button", x: 735, y: 1, width: 24, height: 24 };

describe("Guide — agent guide_element aracı (mock)", () => {
  test("validateAction guide_element query'yi kırpar; boş/eksik sorguyu reddeder", () => {
    expect(validateAction({ action: "guide_element", query: "  Close Tab  " })).toEqual({
      action: "guide_element",
      query: "Close Tab",
    });
    expect(validateAction({ action: "guide_element", query: "   " })).toBeNull();
    expect(validateAction({ action: "guide_element" })).toBeNull();
    expect(validateAction({ action: "guide_element", query: 42 })).toBeNull();
  });

  test("runAction guide_element mock ctx.guide akışını çağırır, kısa cevabı döndürür", async () => {
    const calls: string[] = [];
    const r = await runAction(
      { action: "guide_element", query: "Close Tab" },
      {
        guide: async (q: string) => {
          calls.push(q);
          return { result: CLOSE_TAB, speech: guideAgentSpeechText(CLOSE_TAB) };
        },
      } as any,
    );
    expect(calls).toEqual(["Close Tab"]);
    expect(r.status).toBe("executed");
    expect(r.message).toBe("Close Tab burada abi.");
    expect(JSON.parse(r.output!)).toMatchObject({ found: true, name: "Close Tab", role: "button" });
  });

  test("runGuideFlow tek akış: lookup mock → sesli metin → konuşma + SSE yayını", async () => {
    const spoken: string[] = [];
    const events: { ev: string; data: unknown }[] = [];
    const r = await runGuideFlow("Close Tab", {
      lookup: async () => CLOSE_TAB,
      speak: (t) => spoken.push(t),
      broadcast: (ev, data) => events.push({ ev, data }),
      speechText: guideAgentSpeechText,
    });
    expect(r.speech).toBe("Close Tab burada abi.");
    expect(spoken).toEqual(["Close Tab burada abi."]);
    expect(events).toEqual([{ ev: "guide", data: { query: "Close Tab", ...CLOSE_TAB } }]);
    expect(guideAgentSpeechText({ found: false })).toBe("Bulamadım abi, ekranda göremiyorum.");
  });

  test("tooBroad/noCoords mevcut sesli metinlerini korur", () => {
    const broad: GuideResult = {
      found: true,
      name: "Yeni sohbet",
      role: "window",
      x: 0,
      y: 0,
      width: 2304,
      height: 1200,
      tooBroad: true,
    };
    const noCoords: GuideResult = {
      found: true,
      name: "Close Tab",
      role: "button",
      x: 0,
      y: 0,
      width: 24,
      height: 24,
      noCoords: true,
    };
    expect(guideAgentSpeechText(broad)).toBe(guideSpeechText(broad));
    expect(guideAgentSpeechText(broad)).toBe("Yeni sohbet penceresini buldum ama düğmeyi göremiyorum.");
    expect(guideAgentSpeechText(noCoords)).toBe(guideSpeechText(noCoords));
    expect(guideAgentSpeechText(noCoords)).toBe("Bulamadım.");
  });

  test("runAction varsayılan akışı mock ağaçla bulur ve bulunamayınca kısa cevap verir", async () => {
    const old = process.env.YAREN_GUIDE_MOCK_JSON;
    process.env.YAREN_GUIDE_MOCK_JSON = JSON.stringify([
      { name: "Close Tab", role: "button", x: 735, y: 1, width: 24, height: 24 },
    ]);
    try {
      const found = await runAction({ action: "guide_element", query: "Close Tab" }, {} as any);
      expect(found.status).toBe("executed");
      expect(found.message).toBe("Close Tab burada abi.");
      const miss = await runAction({ action: "guide_element", query: "olmayan düğme" }, {} as any);
      expect(miss.status).toBe("executed");
      expect(miss.message).toBe("Bulamadım abi, ekranda göremiyorum.");
    } finally {
      if (old === undefined) delete process.env.YAREN_GUIDE_MOCK_JSON;
      else process.env.YAREN_GUIDE_MOCK_JSON = old;
    }
  });
});

describe("Guide — niyet tanıma (guide_element tetikleme)", () => {
  test("ekrandaki öğe soruları tetikler ve öğe adını çıkarır", () => {
    expect(extractGuideQuery("Close Tab nerede")).toBe("Close Tab");
    expect(extractGuideQuery("Close Tab nerede abi")).toBe("Close Tab");
    expect(extractGuideQuery("Close Tab'ı göster")).toBe("Close Tab");
    expect(extractGuideQuery("Yeni sohbet nerede abi")).toBe("Yeni sohbet");
    expect(extractGuideQuery("Ayarlar'ı göster")).toBe("Ayarlar");
    expect(isGuideLookupIntent("Close Tab nerede")).toBe(true);
    expect(isGuideLookupIntent("Yeni sohbet nerede")).toBe(true);
  });

  test("'nerede' geçen her cümle tetiklemez: ekran dışı sorular null döner", () => {
    expect(extractGuideQuery("ev nerede")).toBeNull();
    expect(extractGuideQuery("Ev nerede abi")).toBeNull();
    expect(extractGuideQuery("hava durumu nerede")).toBeNull();
    expect(extractGuideQuery("bugün nereye gidelim")).toBeNull();
    expect(extractGuideQuery("resim göster")).toBeNull();
    expect(isGuideLookupIntent("ev nerede")).toBe(false);
    expect(isGuideLookupIntent("hava durumu nerede")).toBe(false);
  });
});
