import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { api, WS_BASE } from "../api";
import { useStore } from "../store";

/** Zsh terminali (kullanıcının). Arka plan #171717 — karttan koyu. */
export default function TerminalPane() {
  const host = useRef<HTMLDivElement>(null);
  const cwd = useStore((s) => s.sessions.find((x) => x.id === s.activeId)?.worktree ?? null);
  const [status, setStatus] = useState("bağlanıyor…");

  useEffect(() => {
    if (!host.current) return;
    const term = new Terminal({
      fontFamily: '"JetBrains Mono", monospace',
      fontSize: 12.5,
      cursorBlink: true,
      scrollback: 2000, // düşük RAM
      theme: {
        background: "#171717",
        foreground: "#ebebeb",
        cursor: "#ebebeb",
        selectionBackground: "#353535",
        black: "#202020",
        brightBlack: "#9a9a9a",
        white: "#ebebeb",
        brightWhite: "#ebebeb",
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host.current);
    fit.fit();
    let ws: WebSocket | null = null;
    let id: string | null = null;
    let disposed = false;

    const sendSize = () => ws?.readyState === 1 && ws.send("\u0000" + JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));

    (async () => {
      try {
        const r = await api<{ id: string; cwd: string }>("/terminal/create", { body: { cwd, cols: term.cols, rows: term.rows } });
        if (disposed) return void api(`/terminal/${r.id}`, { method: "DELETE" }).catch(() => {});
        id = r.id;
        ws = new WebSocket(`${WS_BASE}/terminal/${r.id}`);
        ws.binaryType = "arraybuffer";
        ws.onopen = () => (setStatus(r.cwd), sendSize());
        ws.onmessage = (e) => term.write(typeof e.data === "string" ? e.data : new Uint8Array(e.data));
        ws.onclose = () => setStatus("oturum kapandı");
        term.onData((d) => ws?.readyState === 1 && ws.send(d));
      } catch (e) {
        setStatus(`terminal açılamadı: ${(e as Error).message}`);
      }
    })();

    const ro = new ResizeObserver(() => {
      try {
        fit.fit();
        sendSize();
      } catch {}
    });
    ro.observe(host.current);

    return () => {
      disposed = true;
      ro.disconnect();
      ws?.close();
      if (id) api(`/terminal/${id}`, { method: "DELETE" }).catch(() => {});
      term.dispose();
    };
  }, [cwd]);

  return (
    <div className="h-full flex flex-col bg-term">
      <div className="h-7 px-3 flex items-center mono text-muted border-b border-line truncate">{status}</div>
      <div ref={host} className="flex-1 min-h-0" />
    </div>
  );
}
