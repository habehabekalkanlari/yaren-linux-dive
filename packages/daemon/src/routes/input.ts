import type { runAction, validateAction } from "../actions";
import type { lastPointerPosition, ydotoolStatus } from "../desktop";
import { MODE_LABEL, MODES, type Mode, type Security } from "../security";

/**
 * Girdi / izin / mod / canlı route'ları.
 * Auth, x-request-id ve body/guard kontrolleri server.ts (composition root) tarafındadır.
 */
export type Route = (req: Request, url: URL, params: string[]) => Promise<Response> | Response;
export type OnRoute = (method: string, path: string, h: Route) => unknown;

export type InputRouteDeps = {
  sec: Security;
  validateAction: typeof validateAction;
  runAction: typeof runAction;
  ydotoolStatus: typeof ydotoolStatus;
  lastPointerPosition: typeof lastPointerPosition;
  json: (data: unknown, status?: number, extraHeaders?: Record<string, string>) => Response;
  bad: (message: string, status?: number) => Response;
  body: <T = any>(req: Request) => Promise<T>;
};

export function registerInputRoutes(on: OnRoute, deps: InputRouteDeps) {
  const { sec, validateAction, runAction, ydotoolStatus, lastPointerPosition, json, bad, body } = deps;

  const inputRoute =
    (kind: "mouse_move" | "click" | "type"): Route =>
    async (req) => {
      const b = await body(req);
      // API koordinatı MANTIKSAL ekran pikselidir. Görüntü uzayı yalnızca ajan akışında (ekran görüntüsü + mapToScreen) anlamlıdır.
      if (b.coord !== undefined && b.coord !== "logical")
        return bad('API koordinatı mantıksaldır; "coord":"image" yalnızca ajan akışında (ekran görüntüsüyle) desteklenir', 400);
      const a = validateAction({ ...b, action: kind });
      if (!a) return bad("Geçersiz parametre");
      const r = await runAction(a, { sec, session: b.session ?? null, model: b.model ?? "kullanıcı", cwd: null, signal: req.signal });
      return json(r, r.status === "denied" ? 403 : r.status === "error" ? 500 : 200);
    };
  on("POST", "/input/mouse_move", inputRoute("mouse_move"));
  on("POST", "/input/click", inputRoute("click"));
  on("POST", "/input/type", inputRoute("type"));
  on("GET", "/input/status", async () => json({ ydotool: await ydotoolStatus(), live: sec.liveMode, pointer: lastPointerPosition() }));

  /* ---- izinler / mod / canlı ---- */
  on("GET", "/permissions", () => json({ pending: sec.pending(), history: sec.history() }));
  on("POST", "/permissions/:id", async (req, _u, [id]) => {
    const b = await body(req);
    if (b.decision !== "allow" && b.decision !== "deny") return bad("decision: allow | deny");
    return sec.decide(id, b.decision) ? json({ ok: true }) : bad("İzin bulunamadı ya da zaten karara bağlandı", 404);
  });
  on("GET", "/mode", () => json({ mode: sec.mode, label: MODE_LABEL[sec.mode], modes: MODES.map((m) => ({ id: m, label: MODE_LABEL[m] })) }));
  on("POST", "/mode", async (req) => {
    const b = await body(req);
    if (b.cycle) sec.cycleMode();
    else if ((MODES as readonly string[]).includes(b.mode)) sec.setMode(b.mode as Mode);
    else return bad("Geçersiz mod");
    return json({ mode: sec.mode, label: MODE_LABEL[sec.mode] });
  });
  on("POST", "/live", async (req) => {
    const b = await body(req);
    if (b.on === true) {
      if (b.confirm !== "CANLI") return bad("Canlı mod için açık onay gerekli", 403);
      const st = await ydotoolStatus();
      if (!st.ok) return bad(`Canlı mod açılamadı: ${st.reason}`, 409);
      sec.setLive(true);
    } else sec.setLive(false);
    return json({ live: sec.liveMode });
  });
}
