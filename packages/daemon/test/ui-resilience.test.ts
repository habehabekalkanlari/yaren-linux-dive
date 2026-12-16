import { describe, expect, test } from "bun:test";
import { TRANSITION_TIMEOUT_MS, screenStillVisible, transitionWatchdog, withTimeout } from "../../ui/src/transitions";

describe("UI dayanıklılık — geçiş zaman aşımı (donma yok)", () => {
  test("geçiş zaman aşımı 3 saniyedir", () => {
    expect(TRANSITION_TIMEOUT_MS).toBe(3000);
  });

  test("withTimeout: zamanında çözülen söz değeri döner", async () => {
    const r = await withTimeout(Promise.resolve(42), 200);
    expect(r).toEqual({ ok: true, value: 42 });
  });

  test("withTimeout: takılan söz 3 sn yerine kısa sürede timeout döner", async () => {
    const t0 = Date.now();
    const r = await withTimeout(new Promise<number>(() => {}), 60);
    expect(r).toEqual({ ok: false, timedOut: true });
    expect(Date.now() - t0).toBeLessThan(500);
  });

  test("withTimeout: reddedilen söz timeout sayılmaz", async () => {
    const r = await withTimeout(Promise.reject(new Error("x")), 200);
    expect(r).toEqual({ ok: false, timedOut: false });
  });

  test("transitionWatchdog: süre dolunca çağırır; iptal edilirse çağırmaz", async () => {
    let fired = 0;
    await new Promise<void>((resolve) => {
      transitionWatchdog(() => {
        fired++;
        resolve();
      }, 30);
    });
    expect(fired).toBe(1);

    let cancelled = 0;
    const cancel = transitionWatchdog(() => cancelled++, 30);
    cancel();
    await Bun.sleep(80);
    expect(cancelled).toBe(0);
  });

  test("screenStillVisible: HUD penceresi gizlenince (hidden) dönüş tamam sayılır", () => {
    expect(screenStillVisible({ visibilityState: "visible" } as unknown as Document)).toBe(true);
    expect(screenStillVisible({ visibilityState: "hidden" } as unknown as Document)).toBe(false);
  });
});
