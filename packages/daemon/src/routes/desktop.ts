import type { activeWindow, captureScreen, readScreenGeometry, rememberForeignWindow, screenScale } from "../desktop";
import type { sniffContext } from "../context-sniffer";

/**
 * Masaüstü / ekran / pencere / bağlam route'ları.
 * Auth, x-request-id, broadcast ve body/guard kontrolleri server.ts (composition root) tarafındadır.
 */
export type Route = (req: Request, url: URL, params: string[]) => Promise<Response> | Response;
export type OnRoute = (method: string, path: string, h: Route) => unknown;

export type DesktopRouteDeps = {
  captureScreen: typeof captureScreen;
  sniffContext: typeof sniffContext;
  activeWindow: typeof activeWindow;
  rememberForeignWindow: typeof rememberForeignWindow;
  screenScale: typeof screenScale;
  readScreenGeometry: typeof readScreenGeometry;
  /** Yalnızca gereken ayar değeri: settings().captureMaxEdge */
  captureMaxEdge: () => number;
  json: (data: unknown, status?: number, extraHeaders?: Record<string, string>) => Response;
  body: <T = any>(req: Request) => Promise<T>;
};

export function registerDesktopRoutes(on: OnRoute, deps: DesktopRouteDeps) {
  const {
    captureScreen,
    sniffContext,
    activeWindow,
    rememberForeignWindow,
    screenScale,
    readScreenGeometry,
    captureMaxEdge,
    json,
    body,
  } = deps;

  on("POST", "/screen/capture", async (req) => {
    const b = await body(req);
    const r = await captureScreen({ maxEdge: b.maxEdge ?? captureMaxEdge() });
    return json(r, r.ok ? 200 : 503);
  });
  // Context-sniffer: 4 veri tek çağrıda (pencere + cwd + seçili metin + git), sıcak yol <30ms
  on("GET", "/context/sniff", async () => json(await sniffContext()));
  on("GET", "/window/active", async () => json(await activeWindow()));
  on("POST", "/window/remember", async () => (await rememberForeignWindow(), json({ ok: true })));
  // Ekran geometrisi otomatik okunur (kscreen-doctor -o → okunamazsa 2304x1296 / merkez 1152,648)
  on("GET", "/screen/info", async () => json({ scale: await screenScale(), geometry: await readScreenGeometry() }));
}
