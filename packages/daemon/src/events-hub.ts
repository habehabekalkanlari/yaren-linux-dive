/**
 * Olay yayını (UI'nın /events SSE aboneleri).
 * Tek örnek createEventsHub() ile kurulur; tüm servisler ve route'lar aynı örneği paylaşır.
 */
export type EventListener = (ev: string, data: unknown) => void;

export type EventsHub = {
  subscribers: Set<EventListener>;
  broadcast: (ev: string, data: unknown) => void;
};

export function createEventsHub(): EventsHub {
  const subscribers = new Set<EventListener>();
  const broadcast = (ev: string, data: unknown) => {
    for (const s of subscribers) s(ev, data);
  };
  return { subscribers, broadcast };
}
