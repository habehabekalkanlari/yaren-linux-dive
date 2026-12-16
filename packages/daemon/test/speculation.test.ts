import { describe, expect, test } from "bun:test";
import {
  InstalledApplicationIndex,
  SPEC_TIMING,
  SpeculationCoordinator,
  predictSpeculativeIntent,
  preparePlan,
  speculativePrewarmEnabled,
} from "../src/speculation";

describe("Tasarım — Ses zamanlaması + Speculation (ARCHITECTURE birebir)", () => {
  test("sayılar aynen: 10 ms / 16 kHz / 120 / 300 / 420 / 560 / 25 sn / 950 / 200 / 60 sn", () => {
    expect(SPEC_TIMING).toEqual({
      pcmChunkMs: 10,
      sampleRate: 16000,
      speechStartMs: 120,
      preRollMs: 300,
      shortUtteranceMs: 420,
      longUtteranceMs: 560,
      maxClipMs: 25000,
      partialEveryMs: 950,
      endpointCandidateMs: 200,
      appIndexTtlMs: 60000,
    });
  });

  test("YAREN_SPECULATIVE_PREWARM=0 kapatır; varsayılan açık", () => {
    expect(speculativePrewarmEnabled({})).toBe(true);
    expect(speculativePrewarmEnabled({ YAREN_SPECULATIVE_PREWARM: "1" })).toBe(true);
    expect(speculativePrewarmEnabled({ YAREN_SPECULATIVE_PREWARM: "0" })).toBe(false);
  });

  test("niyet tahmini: fiil + bilinen uygulama/site; soru, olumsuz, vazgeçme, kendini düzeltme önce ele alınır", () => {
    expect(predictSpeculativeIntent("open Spotify")).toMatchObject({ intent: "openApp", target: "spotify", prepareOnly: true });
    expect(predictSpeculativeIntent("abre YouTube")).toMatchObject({ intent: "openApp", target: "youtube", prepareOnly: true });
    expect(predictSpeculativeIntent("open github")).toMatchObject({ intent: "openSite", target: "github.com", prepareOnly: true });
    // sorular
    expect(predictSpeculativeIntent("what time is it?")).toMatchObject({ intent: "none", reason: "question" });
    expect(predictSpeculativeIntent("¿dónde está youtube?")).toMatchObject({ intent: "none", reason: "question" });
    expect(predictSpeculativeIntent("abre YouTube?")).toMatchObject({ intent: "none", reason: "question" });
    // olumsuz / ertelenmiş
    expect(predictSpeculativeIntent("no abras YouTube")).toMatchObject({ intent: "none", reason: "negative" });
    expect(predictSpeculativeIntent("cuando termine abre Spotify")).toMatchObject({ intent: "none", reason: "negative" });
    // vazgeçme
    expect(predictSpeculativeIntent("never mind")).toMatchObject({ intent: "none", reason: "cancelled" });
    expect(predictSpeculativeIntent("olvídalo")).toMatchObject({ intent: "none", reason: "cancelled" });
    // kendini düzeltme: son söylenen hedef geçerli
    expect(predictSpeculativeIntent("abre YouTube, no, mejor Spotify")).toMatchObject({ intent: "openApp", target: "spotify" });
    // bilinmeyen hedef: uydurma yok
    expect(predictSpeculativeIntent("abre bilinmeyenuygulama")).toMatchObject({ intent: "none" });
    expect(predictSpeculativeIntent("")).toMatchObject({ intent: "none" });
  });

  test("hazırlık yalnızca ekranı değiştirmeyen plan: warmAppIndex / resolveHost; tıklama-yazma-açma yok", () => {
    const app = predictSpeculativeIntent("open spotify");
    expect(preparePlan(app)).toEqual({ kind: "warmAppIndex", target: "spotify" });
    const site = predictSpeculativeIntent("open github");
    expect(preparePlan(site)).toEqual({ kind: "resolveHost", target: "github.com" });
    expect(preparePlan({ intent: "none", reason: "question" })).toEqual({ kind: "none" });
  });

  test("uygulama dizini TTL 60 sn: süre içinde önbellek, süre sonunda tazelenir", () => {
    let calls = 0;
    const idx = new InstalledApplicationIndex(() => {
      calls++;
      return { youtube: "youtube", spotify: "spotify" };
    });
    expect(idx.resolve("youtube", 1000)).toBe("youtube");
    expect(idx.resolve("spotify", 30_000)).toBe("spotify");
    expect(calls).toBe(1);
    expect(idx.resolve("youtube", 1000 + 60_001)).toBe("youtube");
    expect(calls).toBe(2);
    expect(idx.resolve("bilinmeyen", 1000 + 60_002)).toBeNull();
  });

  test("sıra koruması + endpointCandidate: eski/iptal söz iş başlatamaz, aday iptal edilebilir", () => {
    const c = new SpeculationCoordinator();
    const u1 = c.beginUtterance();
    expect(u1).toBe(1);
    expect(c.acceptPartial(u1, "abre you")).toBe(true);
    expect(c.offerEndpointCandidate(u1, "clip-1")).toBe(true);
    expect(c.finalClipReusable(u1, "clip-1")).toBe(true);
    expect(c.revokeEndpointCandidate(u1)).toBe(true);
    expect(c.finalClipReusable(u1, "clip-1")).toBe(false);
    // gürültü kilidi sessizlik bitişinden önce gelirse aday verilmez
    expect(c.offerEndpointCandidate(u1, "clip-2", { noiseLockBeforeSilenceEnd: true })).toBe(false);
    expect(c.finishUtterance(u1, "abre youtube")).toBe(true);
    // sonlandırılan söze kısmi transkript kabul edilmez
    expect(c.acceptPartial(u1, "geç")).toBe(false);
    expect(c.finishUtterance(u1, "tekrar")).toBe(false);
    // yeni söz artan kimlik alır; eski söze kısmi kabul edilmez
    const u2 = c.beginUtterance();
    expect(u2).toBe(2);
    expect(c.acceptPartial(u1, "geç")).toBe(false);
    expect(c.acceptPartial(u2, "abre spot")).toBe(true);
    // iptal edilen söze kısmi kabul edilmez
    c.cancelUtterance(u2);
    expect(c.acceptPartial(u2, "yine")).toBe(false);
    expect(c.finishUtterance(u2, "iptal")).toBe(false);
  });
});
