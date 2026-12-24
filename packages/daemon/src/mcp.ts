import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { HOME_DIR, MCP_CONFIG } from "./config";
import { cleanEnv, sandboxArgv } from "./sandbox";

/**
 * Yerel MCP host — SADECE stdio sunucuları (uzak/HTTP MCP yok).
 * Yapılandırma: ~/.local/share/yaren-linux-dive/mcp.json
 *   { "servers": { "fs": { "command": "bunx", "args": ["..."], "enabled": true } } }
 * Sunucular bwrap sandbox'ında, ağsız, ~/.config/.ssh/.gnupg maskeli çalışır.
 * Tembel başlatılır (düşük RAM): ilk /mcp/tools çağrısında açılır, 10 dk boşta kalınca kapanır.
 */
type ServerCfg = { command: string; args?: string[]; env?: Record<string, string>; enabled?: boolean; cwd?: string };
export type McpTool = { server: string; name: string; description?: string; inputSchema?: unknown };

const IDLE_MS = 10 * 60_000;

class StdioClient {
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  private nextId = 1;
  private pending = new Map<number, { res: (v: any) => void; rej: (e: Error) => void }>();
  private idle: ReturnType<typeof setTimeout> | null = null;
  tools: McpTool[] = [];
  error: string | null = null;

  constructor(public name: string, private cfg: ServerCfg) {}

  private async start() {
    if (this.proc) return;
    const argv = sandboxArgv([this.cfg.command, ...(this.cfg.args ?? [])], this.cfg.cwd ?? HOME_DIR);
    const proc = Bun.spawn(argv, { stdin: "pipe", stdout: "pipe", stderr: "ignore", env: cleanEnv(this.cfg.env ?? {}) });
    this.proc = proc;
    (async () => {
      const dec = new TextDecoder();
      let buf = "";
      for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
        buf += dec.decode(chunk, { stream: true });
        let i: number;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line) continue;
          try {
            const msg = JSON.parse(line);
            const p = msg.id != null ? this.pending.get(msg.id) : undefined;
            if (p) {
              this.pending.delete(msg.id);
              msg.error ? p.rej(new Error(msg.error.message ?? "MCP hata")) : p.res(msg.result);
            }
          } catch (e) { console.warn(`[mcp] ${this.name} satırı çözümlenemedi: ${(e as Error).message}`); }
        }
      }
    })();
    proc.exited.then(() => {
      this.proc = null;
      for (const p of this.pending.values()) p.rej(new Error("MCP sunucusu kapandı"));
      this.pending.clear();
    });
    await this.rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "yaren-linux-dive", version: "0.1.0" },
    });
    this.notify("notifications/initialized", {});
  }

  private send(obj: unknown) {
    const sink = this.proc!.stdin as import("bun").FileSink;
    sink.write(JSON.stringify(obj) + "\n");
    sink.flush();
  }
  private notify(method: string, params: unknown) {
    this.send({ jsonrpc: "2.0", method, params });
  }
  private rpc(method: string, params: unknown, timeoutMs = 20_000): Promise<any> {
    const id = this.nextId++;
    return new Promise((res, rej) => {
      const t = setTimeout(() => {
        this.pending.delete(id);
        rej(new Error(`MCP zaman aşımı: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { res: (v) => (clearTimeout(t), res(v)), rej: (e) => (clearTimeout(t), rej(e)) });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }
  private touch() {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => this.stop(), IDLE_MS);
  }

  async listTools(): Promise<McpTool[]> {
    try {
      await this.start();
      this.touch();
      const r = await this.rpc("tools/list", {});
      this.tools = (r?.tools ?? []).map((t: any) => ({ server: this.name, name: t.name, description: t.description, inputSchema: t.inputSchema }));
      this.error = null;
    } catch (e) {
      this.error = (e as Error).message;
      this.stop();
    }
    return this.tools;
  }

  async call(tool: string, args: unknown) {
    await this.start();
    this.touch();
    return this.rpc("tools/call", { name: tool, arguments: args ?? {} }, 60_000);
  }

  stop() {
    try { this.proc?.kill(); } catch { /* süreç zaten kapanmış olabilir */ }
    this.proc = null;
  }
}

const clients = new Map<string, StdioClient>();

export function readMcpConfig(): Record<string, ServerCfg> {
  if (!existsSync(MCP_CONFIG)) {
    writeFileSync(MCP_CONFIG, JSON.stringify({ servers: {} }, null, 2) + "\n", { mode: 0o600 });
    return {};
  }
  try {
    const raw = JSON.parse(readFileSync(MCP_CONFIG, "utf8"));
    const servers = raw.servers ?? raw.mcpServers ?? {};
    // Uzak (url) sunucular yok sayılır: sıfır bulut.
    return Object.fromEntries(Object.entries<ServerCfg>(servers).filter(([, c]) => c && typeof c.command === "string"));
  } catch {
    return {};
  }
}

export async function listAllTools() {
  const cfg = readMcpConfig();
  const servers = [];
  for (const [name, c] of Object.entries(cfg)) {
    if (c.enabled === false) {
      servers.push({ name, enabled: false, tools: [] as McpTool[], error: null as string | null });
      continue;
    }
    let cl = clients.get(name);
    if (!cl) clients.set(name, (cl = new StdioClient(name, c)));
    const tools = await cl.listTools();
    servers.push({ name, enabled: true, tools, error: cl.error });
  }
  return { config: MCP_CONFIG, servers };
}

export async function callTool(server: string, tool: string, args: unknown) {
  const cfg = readMcpConfig()[server];
  if (!cfg || cfg.enabled === false) throw new Error(`MCP sunucusu yok/kapalı: ${server}`);
  let cl = clients.get(server);
  if (!cl) clients.set(server, (cl = new StdioClient(server, cfg)));
  return cl.call(tool, args);
}

export function stopAllMcp() {
  for (const c of clients.values()) c.stop();
}
