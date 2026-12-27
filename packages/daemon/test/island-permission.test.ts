import { describe, expect, test } from "bun:test";

const renderToStaticMarkup = (await import("../../ui/node_modules/react-dom/server.bun.js")).renderToStaticMarkup;
const { createElement } = await import("../../ui/node_modules/react/index.js");

const CARD = {
  id: "p1",
  session_id: null,
  action: "exec",
  summary: "Komut çalıştır",
  detail: "echo merhaba",
  danger: false,
  created_at: 1,
};
const CARD2 = { ...CARD, id: "p2", summary: "Tıklama izni", detail: "tıkla: 10,20" };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("Ada maskot — bekleyen izin kartı", () => {
  test("kart özet + detay + İzin Ver / Reddet düğmelerini gösterir", async () => {
    const { IslandPermissionCard } = await import("../../ui/src/components/IslandPermissionCard.tsx");
    const html = renderToStaticMarkup(createElement(IslandPermissionCard, { card: CARD, onDecide: () => {} }));
    expect(html).toContain("Komut çalıştır");
    expect(html).toContain("echo merhaba");
    expect(html).toContain('aria-label="İzin Ver"');
    expect(html).toContain('aria-label="Reddet"');
    expect(html).toContain('role="alertdialog"');
  });

  test("polling aralığı makul; GET /permissions'tan ilk bekleyeni seçer, hata sessiz", async () => {
    const { PERMISSION_POLL_MS, fetchPendingPermission } = await import("../../ui/src/islandPermissionLogic.ts");
    expect(PERMISSION_POLL_MS).toBeGreaterThanOrEqual(1000);
    expect(PERMISSION_POLL_MS).toBeLessThanOrEqual(5000);

    const called: string[] = [];
    const got = await fetchPendingPermission(async (path: string) => {
      called.push(path);
      return { pending: [CARD, CARD2] };
    });
    expect(called).toEqual(["/permissions"]);
    expect(got).toEqual(CARD);

    expect(await fetchPendingPermission(async () => ({ pending: [] }))).toBeNull();
    expect(
      await fetchPendingPermission(async () => {
        throw new Error("daemon kapalı");
      }),
    ).toBeNull();
  });

  test("karar düğmesi POST /permissions/:id çağırır; hata sessiz", async () => {
    const { sendPermissionDecision } = await import("../../ui/src/islandPermissionLogic.ts");
    const calls: any[] = [];
    const fetcher = async (path: string, opts?: any) => {
      calls.push({ path, opts });
      return { ok: true };
    };
    expect(await sendPermissionDecision("p1", "allow", fetcher)).toBe(true);
    expect(calls[0]).toEqual({ path: "/permissions/p1", opts: { body: { decision: "allow" } } });
    expect(await sendPermissionDecision("p2", "deny", fetcher)).toBe(true);
    expect(calls[1]).toEqual({ path: "/permissions/p2", opts: { body: { decision: "deny" } } });
    expect(
      await sendPermissionDecision("p1", "allow", async () => {
        throw new Error("daemon kapalı");
      }),
    ).toBe(false);
  });

  test("yeni kart gelince görünür, karar sonrası kaybolur, daemon kapalıyken sessiz", async () => {
    const { createPermissionWatcher } = await import("../../ui/src/islandPermissionLogic.ts");
    let next: any = null;
    let fail = false;
    const seen: (string | null)[] = [];
    const decisions: any[] = [];
    const w = createPermissionWatcher({
      fetchPending: async () => {
        if (fail) throw new Error("daemon kapalı");
        return next;
      },
      decide: async (id, decision) => {
        decisions.push({ id, decision });
        return true;
      },
      onChange: (c) => seen.push(c?.id ?? null),
      intervalMs: 10,
    });

    expect(seen).toEqual([]);
    w.start();
    await sleep(30);
    expect(seen).toEqual([]); // bekleyen yok / daemon kapalı: sessiz

    next = CARD;
    await sleep(30);
    expect(seen).toEqual(["p1"]);
    expect(w.current()?.id).toBe("p1");

    await w.decide("allow");
    next = CARD2;
    expect(decisions).toEqual([{ id: "p1", decision: "allow" }]);
    expect(w.current()).toBeNull();
    expect(seen).toEqual(["p1", null]);

    await sleep(30);
    expect(seen).toEqual(["p1", null, "p2"]);

    fail = true;
    await sleep(30);
    expect(seen).toEqual(["p1", null, "p2", null]);
    w.stop();
  });

  test("Ada mevcut görünümü korunur: hap durur, kart yokken izin kartı görünmez", async () => {
    (globalThis as any).location ??= { protocol: "http:", host: "127.0.0.1:4096" };
    (globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
    const { Island } = await import("../../ui/src/components/Island.tsx");
    const html = renderToStaticMarkup(createElement(Island));
    expect(html).toContain('aria-label="Yaren Ada"');
    expect(html).toContain("island-pill");
    expect(html).not.toContain("İzin isteği");
  });
});
