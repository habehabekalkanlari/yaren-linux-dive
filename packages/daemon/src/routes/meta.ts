import { AUDIT_PATH } from "../config";
import { SLASH_COMMANDS, type listSkills } from "../composer";
import type { listAllTools } from "../mcp";
import type { tailAudit } from "../audit";

/**
 * Salt okunur meta route'ları: MCP araçları, composer komutları, audit kuyruğu.
 * Auth, x-request-id ve guard kontrolleri server.ts (composition root) tarafındadır.
 */
export type Route = (req: Request, url: URL, params: string[]) => Promise<Response> | Response;
export type OnRoute = (method: string, path: string, h: Route) => unknown;

export type MetaRouteDeps = {
  listAllTools: typeof listAllTools;
  listSkills: typeof listSkills;
  tailAudit: typeof tailAudit;
  json: (data: unknown, status?: number, extraHeaders?: Record<string, string>) => Response;
};

export function registerMetaRoutes(on: OnRoute, deps: MetaRouteDeps) {
  const { listAllTools, listSkills, tailAudit, json } = deps;

  on("GET", "/mcp/tools", async () => json(await listAllTools()));
  on("GET", "/composer", () => json({ commands: SLASH_COMMANDS, skills: listSkills() }));
  on("GET", "/audit", (_r, url) => json({ path: AUDIT_PATH, entries: tailAudit(Number(url.searchParams.get("limit") || 100)) }));
}
