/**
 * Adım arası yerleşme beklemesi — press/type sonrası pencere açılma/kapanma/değişme
 * sürerken sıradaki adım erken başlamasın diye AT-SPI pencere listesini kısa
 * aralıklarla yoklar.
 *
 * - 150 ms aralıkla pencere başlıkları + aktif pencere okunur.
 * - İki ardışık yoklama aynıysa yerleşti sayılır ve hemen devam edilir.
 * - En fazla 3 saniye beklenir; süre dolarsa yerleşmese de devam edilir (zincir durmaz).
 * - Bekleme 1 saniyeyi geçerse onNotice bir kez çağrılır.
 * - İptal sinyali (dur/iptal/Esc, /task/cancel) bekleme uykusunu hemen bitirir.
 */

export const SETTLE_INTERVAL_MS = 150;
export const SETTLE_MAX_MS = 3000;
export const SETTLE_NOTICE_MS = 1000;
export const WINDOW_WAIT_NOTICE = "Pencerenin açılmasını bekledim abi.";

export type WindowSnapshot = { titles: string[]; active: string | null };

export type SettleConfig = {
  /** Pencere listesi yoklaması; hata durumunda null dönebilir. */
  probe?: () => Promise<WindowSnapshot | null>;
  /** Test için sahte zamanlayıcı. Verilmezse setTimeout + AbortSignal kullanılır. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  intervalMs?: number;
  maxMs?: number;
  noticeAfterMs?: number;
  signal?: AbortSignal;
  onNotice?: () => void;
};

export type SettleResult = {
  settled: boolean;
  cancelled: boolean;
  changed: boolean;
  elapsedMs: number;
  polls: number;
  noticed: boolean;
};

function snapshotKey(s: WindowSnapshot | null): string {
  if (!s) return "";
  return JSON.stringify([s.titles, s.active]);
}

/** Uyku; iptal sinyali gelirse hemen çözülür (bekleme iptali geciktirmez). */
function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    timer.unref?.();
    signal?.addEventListener("abort", finish, { once: true });
  });
}

export async function waitForSettle(opts: SettleConfig = {}): Promise<SettleResult> {
  const probe = opts.probe;
  const now = opts.now ?? (() => Date.now());
  const intervalMs = Math.max(1, Math.floor(opts.intervalMs ?? SETTLE_INTERVAL_MS));
  const maxMs = Math.max(0, Math.floor(opts.maxMs ?? SETTLE_MAX_MS));
  const noticeAfterMs = Math.max(0, Math.floor(opts.noticeAfterMs ?? SETTLE_NOTICE_MS));
  const started = now();
  const elapsed = () => Math.max(0, now() - started);
  const result = (settled: boolean, cancelled: boolean, changed: boolean, polls: number, noticed: boolean): SettleResult => ({
    settled,
    cancelled,
    changed,
    elapsedMs: elapsed(),
    polls,
    noticed,
  });

  if (!probe) return result(true, false, false, 0, false);
  if (opts.signal?.aborted) return result(false, true, false, 0, false);

  const read = async (): Promise<string> => {
    try {
      return snapshotKey(await probe());
    } catch {
      return "";
    }
  };
  const nap = (ms: number) => (opts.sleep ? opts.sleep(ms, opts.signal) : defaultSleep(ms, opts.signal));

  let prev = await read();
  let polls = 1;
  let changed = false;
  let noticed = false;
  const maybeNotice = () => {
    if (noticed || elapsed() < noticeAfterMs) return;
    noticed = true;
    opts.onNotice?.();
  };

  while (true) {
    if (opts.signal?.aborted) return result(false, true, changed, polls, noticed);
    const remaining = maxMs - elapsed();
    if (remaining <= 0) {
      maybeNotice();
      return result(false, false, changed, polls, noticed);
    }
    await nap(Math.min(intervalMs, remaining));
    if (opts.signal?.aborted) return result(false, true, changed, polls, noticed);
    maybeNotice();
    const cur = await read();
    polls++;
    if (cur === prev) return result(true, false, changed, polls, noticed);
    changed = true;
    prev = cur;
  }
}
