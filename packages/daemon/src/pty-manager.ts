import { attach, createTerminal, getTerminal, killAllTerminals, killTerminal, listTerminals, resizeTerminal, writeTerminal } from "./terminal";

/**
 * PTY yöneticisi — gömülü zsh oturumları (Bun'ın yerleşik PTY'si), WebSocket ile UI'a bağlanır.
 *
 * Protokol (değişmedi):
 *   WS /terminal/:id
 *   gelen metin  → PTY'ye ham yazılır. \x03 = Ctrl+C (SIGINT), \x0c = Ctrl+L (kabuk ekranı temizler).
 *   "\u0000{json}" → kontrol: {"type":"resize","cols":..,"rows":..}
 *   giden        → ikili çıktık akışı (streaming; chunk'lar sırayla, tekrar yok; tampon 256KB)
 *
 * Yaşam döngüsü:
 *   - Kabuk çıkarsa (exit) veya terminal silinirse bağlı dinleyiciler null alır → WS 1000 ile kapanır → UI yeniden açabilir.
 *   - Daemon kapanırken killAll() tüm PTY'leri kapatır; daemon tekrar açıldığında UI yeni /terminal/create ile taze oturum açar.
 */
export type CreateOpts = { cwd?: string; cols?: number; rows?: number };
export type PtyListener = (data: Uint8Array | null) => void;

export class PtyManager {
  create(opts: CreateOpts = {}) {
    return createTerminal(opts);
  }
  has(id: string) {
    return !!getTerminal(id);
  }
  attach(id: string, listener: PtyListener) {
    return attach(id, listener);
  }
  write(id: string, data: string) {
    writeTerminal(id, data);
  }
  resize(id: string, cols: number, rows: number) {
    resizeTerminal(id, cols, rows);
  }
  kill(id: string) {
    killTerminal(id);
  }
  killAll() {
    killAllTerminals();
  }
  list() {
    return listTerminals();
  }

  /** WebSocket metnini işle: "\u0000{...}" kontrol mesajı ya da ham klavye girdisi. */
  handleMessage(id: string, text: string) {
    if (text.startsWith("\u0000")) {
      try {
        const c = JSON.parse(text.slice(1));
        if (c.type === "resize") this.resize(id, Number(c.cols), Number(c.rows));
      } catch (e) { console.warn(`[pty] kontrol mesajı çözümlenemedi: ${(e as Error).message}`); }
      return;
    }
    this.write(id, text);
  }
}

export const pty = new PtyManager();
