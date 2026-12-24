import { DATA_DIR, WORKTREE_ROOT } from "../config";
import type { ydotoolStatus } from "../desktop";
import type { Mode } from "../security";
import type { SelectedStatus } from "./models";

/**
 * Sistem / sağlık route'ları: GET /health, GET /status.
 * /health auth istisnası server.ts start() içinde kalır; auth, x-request-id ve guard merkezîdir.
 */
export type Route = (req: Request, url: URL, params: string[]) => Promise<Response> | Response;
export type OnRoute = (method: string, path: string, h: Route) => unknown;

export type SystemRouteDeps = {
  version: string;
  selectedStatus: (timeoutMs?: number) => Promise<SelectedStatus>;
  ydotoolStatus: typeof ydotoolStatus;
  sec: { readonly mode: Mode; readonly liveMode: boolean };
  json: (data: unknown, status?: number, extraHeaders?: Record<string, string>) => Response;
};

export function registerSystemRoutes(on: OnRoute, deps: SystemRouteDeps) {
  const { version, selectedStatus, ydotoolStatus, sec, json } = deps;

  on("GET", "/health", () => json({ ok: true }));

  /** Ayrıntılı durum (token ister): eski /health gövdesi. */
  on("GET", "/status", async () => {
    const [sel, ydo] = await Promise.all([selectedStatus(800), ydotoolStatus()]);
    const anyModel = sel.up && sel.models.length > 0;
    const providers = [{ id: sel.id, label: sel.label, up: sel.up, models: sel.models.length, error: sel.error, selected: true, remote: sel.remote }];
    return json({
      ok: true,
      name: "yaren-linux-dive",
      version,
      pid: process.pid,
      rss_mb: Math.round(process.memoryUsage().rss / 1048576),
      session_type: process.env.XDG_SESSION_TYPE ?? null,
      desktop: process.env.XDG_CURRENT_DESKTOP ?? null,
      model: anyModel ? "var" : "Model yok",
      providers,
      ydotool: ydo,
      live: sec.liveMode,
      mode: sec.mode,
      data_dir: DATA_DIR,
      worktree_root: WORKTREE_ROOT,
    });
  });
}
