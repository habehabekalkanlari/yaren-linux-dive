import { useEffect, useState } from "react";
import { api } from "../api";

type McpResp = { config: string; servers: { name: string; enabled: boolean; error: string | null; tools: { name: string; description?: string }[] }[] };

const EXAMPLE = `{
  "servers": {
    "dosya": {
      "command": "bunx",
      "args": ["@modelcontextprotocol/server-filesystem", "/home/emrah/Yaren-Worktrees"]
    }
  }
}`;

export function McpPane() {
  const [data, setData] = useState<McpResp | null>(null);
  const [loading, setLoading] = useState(false);
  const load = () => {
    setLoading(true);
    api<McpResp>("/mcp/tools")
      .then(setData)
      .catch(() => setData(null))
      .finally(() => setLoading(false));
  };
  useEffect(load, []);
  return (
    <div className="h-full overflow-y-auto p-3 flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <span className="label">Yerel MCP (stdio, ağsız sandbox)</span>
        <button className="btn-ghost h-6" onClick={load}>
          {loading ? "…" : "Yenile"}
        </button>
      </div>
      {data && data.servers.length === 0 && (
        <div className="text-muted text-[12px] flex flex-col gap-2">
          <span>Tanımlı sunucu yok. Yapılandırma dosyası:</span>
          <span className="mono text-text break-all">{data.config}</span>
          <pre className="mono bg-term border border-line rounded-md p-2">{EXAMPLE}</pre>
        </div>
      )}
      {data?.servers.map((s) => (
        <div key={s.name} className="card p-3 flex flex-col gap-1.5">
          <div className="flex items-center gap-2">
            <span className="font-medium">{s.name}</span>
            <span className="text-muted text-[12px]">{!s.enabled ? "kapalı" : s.error ? "hata" : `${s.tools.length} araç`}</span>
          </div>
          {s.error && <span className="mono text-muted">{s.error}</span>}
          {s.tools.map((t) => (
            <div key={t.name} className="flex flex-col">
              <span className="mono text-text">{t.name}</span>
              {t.description && <span className="text-muted text-[12px] line-clamp-2">{t.description}</span>}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
