// Daemon /events SSE aboneliği (Electron ana süreç): izin bekleyen ada durumu vb.
import { DAEMON, getEventTicket } from "./daemon-boot.mjs";

export function watchDaemonEvents(onEvent) {
  let stopped = false;
  (async () => {
    while (!stopped) {
      try {
        const ticket = await getEventTicket();
        const r = await fetch(`${DAEMON}/events?ticket=${encodeURIComponent(ticket)}`, { headers: { accept: "text/event-stream" } });
        if (!r.ok || !r.body) throw new Error("sse yok");
        const reader = r.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        while (!stopped) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const ev = /^event: (.*)$/m.exec(block)?.[1];
            const raw = /^data: (.*)$/m.exec(block)?.[1];
            if (!ev || ev === "open" || ev === "ping") continue;
            let data = {};
            try {
              data = raw ? JSON.parse(raw) : {};
            } catch {}
            try {
              onEvent(ev, data);
            } catch {}
          }
        }
      } catch {}
      if (!stopped) await new Promise((r) => setTimeout(r, 1500));
    }
  })();
  return () => {
    stopped = true;
  };
}
