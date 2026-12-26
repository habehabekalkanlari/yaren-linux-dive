import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db";
import { Security, isAllowed } from "../src/security";
import {
  MAX_STALE,
  describeStep,
  pendingApproval,
  raiseRisk,
  stepRisk,
  type RiskTier,
} from "../src/vision-approval";
import { visionLoop, type VisionFrame, type VisionStep } from "../src/vision-loop";

/* ------------------------------ ortak yardımcılar ------------------------------ */

const freshSec = (timeoutMs = 120_000) => {
  const db = openDb(join(mkdtempSync(join(tmpdir(), "yaren-vappr-")), "t.db"));
  const cards: any[] = [];
  const sec = new Security(db, (ev, data) => {
    if (ev === "permission") cards.push(data);
  }, timeoutMs);
  return { sec, cards, db };
};

const BOUNDS = { x: 0, y: 0, width: 1920, height: 1080 };
const FRAME: VisionFrame = { base64: "S0FQVEVERS1B", mime: "image/png", width: 1280, height: 720 };

const click = (x = 500, y = 250): VisionStep => ({ action: "click", x, y });

/* ------------------------------ risk kademesi ------------------------------ */

describe("stepRisk: risk yalnız ARTAR, asla düşmez", () => {
  test("v1 taban: type yüksek (consequential), click/scroll orta (reversible)", () => {
    expect(stepRisk({ action: "type", text: "merhaba" })).toBe("consequential");
    expect(stepRisk(click())).toBe("reversible");
    expect(stepRisk({ action: "scroll", dy: 200 })).toBe("reversible");
  });

  test("modelin beyanı riski artırabilir ama ASLA düşüremez", () => {
    // click tabanı reversible; forbidden beyanı yükseltir
    expect(stepRisk(click(), "forbidden")).toBe("forbidden");
    expect(stepRisk(click(), "consequential")).toBe("consequential");
    // type tabanı consequential; "safe" beyanı onu DÜŞÜREMEZ
    expect(stepRisk({ action: "type", text: "x" }, "safe")).toBe("consequential");
    expect(stepRisk({ action: "type", text: "x" }, "reversible")).toBe("consequential");
  });

  test("raiseRisk sıralamaya göre maksimumu döner", () => {
    const order: RiskTier[] = ["safe", "reversible", "consequential", "forbidden"];
    for (const a of order) for (const b of order) {
      const expected = order[Math.max(order.indexOf(a), order.indexOf(b))];
      expect(raiseRisk(a, b)).toBe(expected);
    }
  });
});

/* ------------------------------ onay kartı içeriği ------------------------------ */

describe("describeStep: onay kartında ne yapılacağı açıkça yazar", () => {
  test("click: koordinat (0..1000 ve piksel) ve açıklama", () => {
    const d = describeStep(click(500, 250), { bounds: BOUNDS, scale: 2 });
    expect(d.action).toBe("click");
    expect(d.summary).toContain("Tıkla");
    expect(d.detail).toContain("500");
    expect(d.detail).toContain("250");
    expect(d.detail).toContain("1920x1080"); // normalize alan
    expect(d.risk).toBe("reversible");
  });

  test("type: yazılacak metin AYNEN görünür (kırpılmadan)", () => {
    const text = "Merhaba dünya, bu uzun bir cümle: 123 — şğüiöç";
    const d = describeStep({ action: "type", text });
    expect(d.detail).toContain(text);
    expect(d.risk).toBe("consequential");
  });

  test("scroll: yön ve mesafe", () => {
    const d = describeStep({ action: "scroll", dy: -300 });
    expect(d.summary.toLowerCase()).toContain("kaydır");
    expect(d.detail).toContain("300");
    expect(d.risk).toBe("reversible");
  });
});

/* ------------------------------ pending onay kancası ------------------------------ */

describe("pendingApproval: her vision adımı pending karta düşer", () => {
  test("click: kart oluşur, uygulanmadan önce kullanıcı beklenir; onay → true", async () => {
    const { sec, cards } = freshSec();
    const approve = pendingApproval(sec, { bounds: BOUNDS, scale: 1 });
    const p = approve(click());
    // Kart üretilene kadar bekle (SSE yayını senkron değil, DB'den okuyoruz)
    const id = await waitCard(sec, cards);
    expect(cards).toHaveLength(1);
    expect(cards[0].action).toBe("click");
    expect(cards[0].detail).toContain("500");
    sec.decide(id, "allow");
    expect(await p).toBe(true);
  });

  test("type: kart detayında metin aynen; reddet → false", async () => {
    const { sec, cards } = freshSec();
    const approve = pendingApproval(sec);
    const p = approve({ action: "type", text: "gizli olmayan metin" });
    const id = await waitCard(sec, cards);
    expect(cards[0].detail).toContain("gizli olmayan metin");
    sec.decide(id, "deny");
    expect(await p).toBe(false);
  });

  test("scroll da kart ister (mouse_move gibi sessizce geçmez)", async () => {
    const { sec, cards } = freshSec();
    const p = pendingApproval(sec)({ action: "scroll", dy: 300 });
    const id = await waitCard(sec, cards);
    sec.decide(id, "allow");
    expect(await p).toBe(true);
  });

  test("timeout = RED: karar gelmezse adım uygulanmaz", async () => {
    const { sec } = freshSec(60);
    const ok = await pendingApproval(sec)(click());
    expect(ok).toBe(false);
  });

  test("accept_all modunda bile vision adımı ONAY İSTER (kart zorunlu)", async () => {
    const { sec, cards } = freshSec();
    sec.setMode("accept_all");
    const p = pendingApproval(sec)(click());
    const id = await waitCard(sec, cards);
    expect(cards).toHaveLength(1);
    sec.decide(id, "allow");
    expect(await p).toBe(true);
  });

  test("abort sinyali → reddedilmiş sayılır (bekleyen kart kapanır)", async () => {
    const { sec, cards } = freshSec();
    const ac = new AbortController();
    const p = pendingApproval(sec, { signal: ac.signal })(click());
    await waitCard(sec, cards);
    ac.abort();
    expect(await p).toBe(false);
  });
});

/* ------------------------------ döngü ile bütünleşme ------------------------------ */

function loopWith(sec: Security, replies: string[], extra: Partial<Parameters<typeof visionLoop>[0]> = {}) {
  const applied: string[] = [];
  const frames: VisionFrame[] = [];
  const r = visionLoop({
    enabled: true,
    capture: async () => {
      frames.push(FRAME);
      return FRAME;
    },
    ask: async () => replies[Math.min(frames.length - 1, replies.length - 1)],
    bounds: BOUNDS,
    scale: 1,
    approve: pendingApproval(sec, { bounds: BOUNDS, scale: 1 }),
    apply: async (plans) => void applied.push(plans.map((p) => p.kind).join("+")),
    ...extra,
  });
  return { result: r, applied };
}

describe("visionLoop + pending onay: onaysız hiçbir adım uygulanmaz", () => {
  test("onay gelene kadar bekle, onaydan sonra uygula", async () => {
    const { sec, cards } = freshSec();
    const { result, applied } = loopWith(sec, [JSON.stringify({ action: "click", x: 500, y: 250 }), JSON.stringify({ action: "done" })]);

    const id = await waitCard(sec, cards);
    expect(applied).toEqual([]); // ONAYSIZ UYGULANMADI
    sec.decide(id, "allow");
    const r = await result;
    expect(r.reason).toBe("done");
    expect(applied).toEqual(["move+click"]);
  });

  test("reddedilen adım otomatik TEKRAR DENENMEZ: döngü denied ile durur", async () => {
    const { sec, cards } = freshSec();
    const step = JSON.stringify({ action: "click", x: 500, y: 250 });
    const { result, applied } = loopWith(sec, [step, step, JSON.stringify({ action: "done" })]);

    const id = await waitCard(sec, cards);
    sec.decide(id, "deny");
    const r = await result;

    expect(r).toMatchObject({ ok: false, reason: "denied" });
    expect(applied).toEqual([]);
    expect(cards).toHaveLength(1); // ikinci şans / otomatik tekrar YOK
    expect(sec.pending()).toHaveLength(0); // yeni bekleyen kart açılmadı
  });

  test("onay beklerken ekran değiştiyse adım uygulanmaz, döngü yeni kareyle sürer", async () => {
    const { sec, cards } = freshSec();
    let captureNo = 0;
    const applied: string[] = [];
    const r = visionLoop({
      enabled: true,
      capture: async () => {
        captureNo++;
        return { ...FRAME, base64: `kare-${captureNo}` };
      },
      ask: async () =>
        captureNo <= 2
          ? JSON.stringify({ action: "click", x: 500, y: 250 })
          : JSON.stringify({ action: "done" }),
      bounds: BOUNDS,
      scale: 1,
      // Onaydan sonra kare değişmiş sayılsın (ilk adımda)
      sameScreen: (a, b) => a.base64 === b.base64 && captureNo < 2,
      approve: pendingApproval(sec),
      apply: async (plans) => void applied.push(plans.map((p) => p.kind).join("+")),
    });

    const id = await waitCard(sec, cards);
    sec.decide(id, "allow");
    const res = await r;
    expect(applied).toEqual([]); // ekran değişti → uygulanmadı
    expect(res.reason).toBe("done"); // döngü yeni kareyle devam etti
  });

  test("üst üste değişen ekran MAX_STALE kadar sonra açık sebeple durur", async () => {
    const { sec } = freshSec();
    const applied: string[] = [];
    const r = await visionLoop({
      enabled: true,
      capture: async () => FRAME,
      ask: async () => JSON.stringify({ action: "click", x: 100, y: 100 }),
      bounds: BOUNDS,
      scale: 1,
      sameScreen: () => false, // her zaman değişmiş
      approve: async () => true,
      apply: async (plans) => void applied.push(plans.map((p) => p.kind).join("+")),
    });
    expect(r.reason).toBe("screen_changed");
    expect(applied).toEqual([]);
    expect(r.rounds).toBeGreaterThanOrEqual(MAX_STALE);
    void sec;
  });
});

/* ------------------------------ regresyon: mevcut akış ------------------------------ */

describe("Mevcut pending akışı bozulmadı", () => {
  test("force verilmezse accept_all modunda kart üretilmeden geçer (eski davranış)", async () => {
    const { sec, cards } = freshSec();
    sec.setMode("accept_all");
    const d = await sec.request({ action: "click", summary: "Tıkla", detail: "ydotool click 0xC0" });
    expect(isAllowed(d)).toBe(true);
    expect(cards).toHaveLength(0);
  });

  test("mouse_move hâlâ kart istemez", async () => {
    const { sec, cards } = freshSec();
    const d = await sec.request({ action: "mouse_move", summary: "Fareyi taşı", detail: "ydotool mousemove" });
    expect(isAllowed(d)).toBe(true);
    expect(cards).toHaveLength(0);
  });

  test("ask modunda normal click akışı aynı: kart gelir, deny → reddedildi", async () => {
    const { sec, cards } = freshSec();
    const p = sec.request({ action: "click", summary: "Tıkla", detail: "ydotool click 0xC0" });
    const id = await waitCard(sec, cards);
    sec.decide(id, "deny");
    expect(await p).toBe("deny");
  });
});

/* ------------------------------ kuyruk: bekleyen kartı bul ------------------------------ */

async function waitCard(sec: Security, cards: any[]): Promise<string> {
  for (let i = 0; i < 200; i++) {
    const pending = sec.pending();
    if (pending.length) return pending[0].id;
    await Bun.sleep(5);
  }
  throw new Error(`onay kartı gelmedi (yayınlanan: ${cards.length})`);
}
