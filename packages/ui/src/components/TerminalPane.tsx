import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { api, WS_BASE } from "../api";
import { useStore } from "../store";
import { PastePreview, preparePaste } from "./PastePreview";

/** Zsh terminali (kullanıcının). Arka plan #171717. Ctrl+C → SIGINT, Ctrl+L → temizle, yapıştırma → önce önizleme. */
export default function TerminalPane() {
  const host = useRef<HTMLDivElement>(null);
  const cwd = useStore((s) => s.sessions.find((x) => x.id === s.activeId)?.worktree ?? null);
  const [status, setStatus] = useState("bağlanıyor…");
  const [paste, setPaste] = useState<string | null>(null);
  const sendRef = useRef<(d: string) => void>(() => {});
  const termRef = useRef<Terminal | null>(null);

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
    termRef.current = term;
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host.current);
    fit.fit();
    let ws: WebSocket | null = null;
    let id: string | null = null;
    let disposed = false;
    let retry = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const send = (d: string) => {
      if (ws?.readyState === 1) ws.send(d);
    };
    sendRef.current = send;
    const sendSize = () => send("\u0000" + JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));

    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type !== "keydown") return true;
      const plain = ev.ctrlKey && !ev.shiftKey && !ev.altKey && !ev.metaKey;
      // Ctrl+C → her zaman SIGINT (\x03). Kopyalamak için Ctrl+Shift+C.
      if (plain && ev.key.toLowerCase() === "c") {
        send("\x03");
        return false;
      }
      // Ctrl+L → kabuk ekranı temizler + xterm geri kaydırma tamponu silinir
      if (plain && ev.key.toLowerCase() === "l") {
        term.clear();
        send("\x0c");
        return false;
      }
      return true;
    });

    // Yapıştırma: xterm'den ÖNCE yakalanır (capture), önizleme kartı açılır. Onaysız PTY'ye gitmez.
    const onPaste = (e: ClipboardEvent) => {
      const text = e.clipboardData?.getData("text/plain") ?? "";
      e.preventDefault();
      e.stopImmediatePropagation();
      if (text) setPaste(text);
    };
    const el = host.current;
    el.addEventListener("paste", onPaste, true);

    const scheduleReconnect = (why: string) => {
      if (disposed) return;
      setStatus(why);
      const delay = Math.min(2000, 400 * 2 ** Math.min(retry++, 3)); // 400 → 800 → 1600 → 2000ms
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = setTimeout(() => {
        retryTimer = null;
        void connect();
      }, delay);
    };

    // Daemon restart / kabuk çıkışı: eski oturum temiz kapanır, yeni PTY ile bağlanılır (donma yok)
    async function connect() {
      if (disposed) return;
      try {
        const r = await api<{ id: string; cwd: string }>("/terminal/create", { body: { cwd, cols: term.cols, rows: term.rows } });
        if (disposed) return void api(`/terminal/${r.id}`, { method: "DELETE" }).catch(() => {});
        id = r.id;
        const { ticket } = await api<{ ticket: string }>("/events/ticket", { method: "POST", body: {} });
        if (disposed) return void api(`/terminal/${id}`, { method: "DELETE" }).catch(() => {});
        const socket = new WebSocket(`${WS_BASE}/terminal/${r.id}?ticket=${encodeURIComponent(ticket)}`);
        ws = socket;
        socket.binaryType = "arraybuffer";
        let opened = false;
        socket.onopen = () => {
          opened = true;
          retry = 0;
          setStatus(r.cwd);
          sendSize();
        };
        socket.onmessage = (e) => term.write(typeof e.data === "string" ? e.data : new Uint8Array(e.data));
        socket.onclose = () => {
          if (disposed || ws !== socket) return;
          ws = null;
          const oldId = id;
          id = null;
          if (oldId) api(`/terminal/${oldId}`, { method: "DELETE" }).catch(() => {});
          term.write("\r\n\x1b[2m[oturum kapandı — yeniden bağlanıyor…]\x1b[0m\r\n");
          scheduleReconnect(opened ? "bağlantı koptu — yeniden bağlanıyor…" : "terminal açılamadı — yeniden deneniyor…");
        };
      } catch (e) {
        scheduleReconnect(`terminal açılamadı: ${(e as Error).message}`);
      }
    }
    term.onData(send); // bir kez; yeniden bağlanınca aynı send yeni ws'e yazar
    void connect();

    const ro = new ResizeObserver(() => {
      try {
        fit.fit();
        sendSize();
      } catch { /* terminal henüz ölçülmediyse fit atlanır */ }
    });
    ro.observe(host.current);

    return () => {
      disposed = true;
      if (retryTimer) clearTimeout(retryTimer);
      ro.disconnect();
      el.removeEventListener("paste", onPaste, true);
      ws?.close();
      if (id) api(`/terminal/${id}`, { method: "DELETE" }).catch(() => {});
      term.dispose();
      termRef.current = null;
    };
  }, [cwd]);

  const confirmPaste = (mode: "insert" | "run") => {
    if (paste === null) return;
    sendRef.current(preparePaste(paste, !!termRef.current?.modes.bracketedPasteMode, mode));
    setPaste(null);
    termRef.current?.focus();
  };

  return (
    <div className="h-full flex flex-col bg-term relative">
      <div className="h-7 px-3 flex items-center gap-3 mono text-muted border-b border-line">
        <span className="truncate flex-1">{status}</span>
        <span className="text-[11px] shrink-0">Ctrl+C durdur · Ctrl+L temizle</span>
      </div>
      <div ref={host} className="flex-1 min-h-0" />
      {paste !== null && <PastePreview text={paste} onCancel={() => (setPaste(null), termRef.current?.focus())} onConfirm={confirmPaste} />}
    </div>
  );
}
