import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeYdotool } from "./fake-ydotool";
import { post, startDaemon, type Daemon } from "./helpers";

const ydo = fakeYdotool();
const OFF = { ...ydo.env, YAREN_SCHEDULER: "0", YAREN_SHELL_ARGS: "-f" };
const PORTS = (p: number): [number, number, number] => [p, p + 1, p + 2];

/** WS terminale bağlan: çıktıyı zaman damgalı topla. */
async function openTerm(base: string, cwd?: string) {
  const { id } = await (await post(base, "/terminal/create", { cols: 80, rows: 24, cwd })).json();
  const { ticket } = await (await post(base, "/events/ticket", {})).json();
  const ws = new WebSocket(`${base.replace("http", "ws")}/terminal/${id}?ticket=${encodeURIComponent(ticket)}`);
  ws.binaryType = "arraybuffer";
  let out = "";
  const chunks: { t: number; text: string }[] = [];
  let closed: { code: number; at: number } | null = null;
  ws.onmessage = (e) => {
    const text = typeof e.data === "string" ? e.data : new TextDecoder().decode(e.data);
    out += text;
    chunks.push({ t: performance.now(), text });
  };
  ws.onclose = (e) => (closed = { code: e.code, at: performance.now() });
  await new Promise<void>((res, rej) => {
    ws.onopen = () => res();
    setTimeout(() => rej(new Error("ws açılmadı")), 5000);
  });
  const waitFor = async (s: string, ms = 10000) => {
    const t0 = performance.now();
    while (!out.includes(s)) {
      if (performance.now() - t0 > ms) throw new Error(`çıktıda yok: ${s}\n--- son ---\n${out.slice(-400)}`);
      await Bun.sleep(30);
    }
    return performance.now() - t0;
  };
  const waitClosed = async (ms = 5000) => {
    const t0 = performance.now();
    while (!closed) {
      if (performance.now() - t0 > ms) throw new Error("WS kapanmadı");
      await Bun.sleep(30);
    }
    return closed;
  };
  return { ws, id, waitFor, waitClosed, get out() { return out; }, get closed() { return closed; }, chunks };
}

describe("Görev 2 — PTY WebSocket: pwd && ls, streaming, tekrar yok", () => {
  let d: Daemon;
  let dir: string;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "yaren-pty-"));
    writeFileSync(join(dir, "merhaba.txt"), "merhaba\n");
    d = await startDaemon({ port: 14303, providerPorts: PORTS(14331), env: OFF });
  });
  afterAll(() => d.stop());

  test("`pwd && ls` çıktısı anlık ve doğru gelir; aynı çıktı tekrar etmez", async () => {
    const t = await openTerm(d.base, dir);
    t.ws.send("pwd && ls\r");
    const ms = await t.waitFor("merhaba.txt");
    expect(t.out).toContain(dir);
    expect(ms).toBeLessThan(4000); // soğuk zsh açılışı dahil anlık

    // tekrar kontrolü: sonuç satırı çıktıda TEK kez
    t.ws.send("echo SONUC_$((40+2))\r");
    await t.waitFor("SONUC_42");
    await Bun.sleep(350);
    expect(t.out.split("SONUC_42").length - 1).toBe(1);

    // streaming: ilk parça hemen, ikinci parça ayrı zamanda gelir (komut bitmeden akmaz/birikmez)
    t.ws.send("printf 'AK%s' A; sleep 0.7; printf 'AK%s\\n' B\r");
    await t.waitFor("AKA");
    const tA = performance.now();
    await t.waitFor("AKB");
    const dt = performance.now() - tA;
    expect(dt).toBeGreaterThanOrEqual(350); // ikinci çıktı gerçekten sonradan aktı
    expect(t.chunks.filter((c) => c.text.includes("AKB")).length).toBeGreaterThanOrEqual(1);

    // Ctrl+C = \x03: çalışan komut kesilir, kabuk yaşar (kural korunuyor)
    t.ws.send("sleep 30; echo BITTI_$((1+1))\r");
    await Bun.sleep(400);
    t.ws.send("\x03");
    t.ws.send("echo DEVAM_$((4+4))\r");
    await t.waitFor("DEVAM_8", 6000);
    expect(t.out).not.toContain("BITTI_2");

    // Ctrl+L = \x0c: kabuğa clear dizisi gider (UI tarafı term.clear() yapar)
    const before = t.out.length;
    t.ws.send("\x0c");
    await Bun.sleep(400);
    expect(t.out.slice(before)).toMatch(/\x1b\[(H|2J|J)/);
    t.ws.close();
  });

  test("DELETE /terminal/:id → bağlı WebSocket temiz (1000) kapanır; liste güncellenir", async () => {
    const t = await openTerm(d.base, dir);
    const list1 = await (await fetch(`${d.base}/terminal`)).json();
    expect(list1.terminals.some((x: any) => x.id === t.id)).toBe(true);
    expect((await fetch(`${d.base}/terminal/${t.id}`, { method: "DELETE" })).status).toBe(200);
    const closed = await t.waitClosed();
    expect(closed.code).toBe(1000);
    const list2 = await (await fetch(`${d.base}/terminal`)).json();
    expect(list2.terminals.some((x: any) => x.id === t.id)).toBe(false);
  });
});

describe("Görev 2 — daemon restart: PTY temiz kapanır, yeniden açılır", () => {
  test("eski WS kapanır; yeni daemon'da yeni oturum açılıp komut çalışır", async () => {
    const port = 14304;
    const providers = PORTS(14334);
    const d1 = await startDaemon({ port, providerPorts: providers, env: OFF });
    const data = d1.data;
    const wt = d1.worktreeRoot;
    const t1 = await openTerm(d1.base);
    t1.ws.send("echo ILK_$((1+1))\r");
    await t1.waitFor("ILK_2");

    await d1.stop(); // daemon kapanınca PTY'ler killAll ile kapanır, WS düşer
    const c1 = await t1.waitClosed(6000);
    expect([1000, 1006, 1001]).toContain(c1.code);

    // aynı port + aynı veri dizini ile yeni daemon
    const d2 = await startDaemon({ port, providerPorts: providers, env: { ...OFF, YAREN_DATA_DIR: data, YAREN_WORKTREE_ROOT: wt } });
    try {
      const t2 = await openTerm(d2.base);
      expect(t2.id).not.toBe(t1.id);
      t2.ws.send("echo YENI_$((2+2))\r");
      await t2.waitFor("YENI_4");
      const list = await (await fetch(`${d2.base}/terminal`)).json();
      expect(list.terminals.some((x: any) => x.id === t2.id && !x.exited)).toBe(true);
      t2.ws.close();
    } finally {
      await d2.stop();
    }
  });
});
