import type { PermissionCard } from "./types";

/** Ada'nın bekleyen izinleri yoklama aralığı (ms) — makul ve düşük yük. */
export const PERMISSION_POLL_MS = 2000;

export type PermissionFetcher = <T = any>(path: string, opts?: { method?: string; body?: unknown }) => Promise<T>;

/** Bekleyen ilk izin kartını getirir; daemon kapalıysa / hata olursa sessizce null döner. */
export async function fetchPendingPermission(fetcher: PermissionFetcher): Promise<PermissionCard | null> {
  try {
    const r = await fetcher<{ pending?: PermissionCard[] }>("/permissions");
    const list = Array.isArray(r?.pending) ? r.pending : [];
    return list[0] ?? null;
  } catch {
    return null;
  }
}

/** Mevcut permissions karar ucunu çağırır; hata sessizce false döner (UI'ı dondurmaz). */
export async function sendPermissionDecision(
  id: string,
  decision: "allow" | "deny",
  fetcher: PermissionFetcher,
): Promise<boolean> {
  try {
    await fetcher(`/permissions/${encodeURIComponent(id)}`, { body: { decision } });
    return true;
  } catch {
    return false;
  }
}

export type PermissionWatcherDeps = {
  fetchPending: () => Promise<PermissionCard | null>;
  decide: (id: string, decision: "allow" | "deny") => Promise<boolean>;
  onChange: (card: PermissionCard | null) => void;
  intervalMs?: number;
};

/**
 * Ada izin kartı izleyicisi: periyodik yoklar, yeni kart gelince haber verir,
 * karar sonrası kartı hemen kaldırır, daemon kapalıyken sessiz kalır.
 */
export function createPermissionWatcher(deps: PermissionWatcherDeps) {
  let current: PermissionCard | null = null;
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  const apply = (next: PermissionCard | null) => {
    const changed = (current?.id ?? null) !== (next?.id ?? null);
    current = next;
    if (changed) deps.onChange(next);
  };

  const poll = async () => {
    try {
      const next = await deps.fetchPending();
      if (!stopped) apply(next);
    } catch {
      if (!stopped) apply(null);
    }
  };

  return {
    start() {
      stopped = false;
      void poll();
      timer = setInterval(() => void poll(), deps.intervalMs ?? PERMISSION_POLL_MS);
    },
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
    },
    poll,
    current: () => current,
    async decide(decision: "allow" | "deny") {
      const card = current;
      if (!card) return false;
      apply(null); // karar verildi: kart hemen kaybolsun
      return deps.decide(card.id, decision);
    },
  };
}
