import { useEffect, useRef, useState } from "react";
import { api, subscribe } from "../api";
import { DRAW_COLOR, DRAW_MS, arrowHead, normalizeDraw, type DrawSpec } from "../mascotLogic";

type Active = { id: string; spec: DrawSpec; at: number };

function Shape({ spec }: { spec: DrawSpec }) {
  if (spec.kind === "ring") {
    return (
      <g>
        <circle cx={spec.x} cy={spec.y} r={spec.r} fill="none" stroke={DRAW_COLOR} strokeWidth={5} />
        <circle cx={spec.x} cy={spec.y} r={spec.r + 8} fill="none" stroke={DRAW_COLOR} strokeOpacity={0.35} strokeWidth={2} />
      </g>
    );
  }
  if (spec.kind === "box") {
    const x = spec.x - spec.w / 2;
    const y = spec.y - spec.h / 2;
    return <rect x={x} y={y} width={spec.w} height={spec.h} rx={10} fill="none" stroke={DRAW_COLOR} strokeWidth={5} />;
  }
  const pts = arrowHead(spec.from, spec.to)
    .map((p) => p.join(","))
    .join(" ");
  return (
    <g>
      <line x1={spec.from.x} y1={spec.from.y} x2={spec.to.x} y2={spec.to.y} stroke={DRAW_COLOR} strokeWidth={5} strokeLinecap="round" />
      <polygon points={pts} fill={DRAW_COLOR} />
    </g>
  );
}

/**
 * Şeffaf çizim katmanı (FAZ 3.6): /events üzerinden `mascot:draw` olaylarını alır; halka / kutu / ok çizer,
 * her çizim DRAW_MS (1 sn) sonra kendiliğinden silinir. Koordinatlar MANTIKSAL ekran pikselidir (2304x1296).
 * Tıklamayı engellemez (pencere setIgnoreMouseEvents(true) + pointer-events:none).
 */
export function MascotDraw() {
  const [draws, setDraws] = useState<Active[]>([]);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const [view, setView] = useState({ w: window.innerWidth || 2304, h: window.innerHeight || 1296 });
  const seq = useRef(0);

  useEffect(() => {
    document.body.classList.add("draw");
    const onResize = () => setView({ w: window.innerWidth || 2304, h: window.innerHeight || 1296 });
    window.addEventListener("resize", onResize);

    function add(raw: any, at?: number) {
      const spec = normalizeDraw(raw && raw.kind ? raw : { kind: raw?.kind, ...raw });
      if (!spec) return;
      const id = typeof raw?.id === "string" ? raw.id : `d-${++seq.current}`;
      const born = typeof at === "number" && at > 0 ? at : Date.now();
      setDraws((list) => [...list.filter((d) => d.id !== id), { id, spec, at: born }]);
      window.yaren?.mascotDrawShow?.(); // Electron ana süreç katmanı gösterir
      const old = timers.current.get(id);
      if (old) clearTimeout(old);
      const left = Math.max(60, DRAW_MS - (Date.now() - born));
      timers.current.set(id, setTimeout(() => {
        timers.current.delete(id);
        setDraws((l) => l.filter((d) => d.id !== id));
      }, left));
    }

    api<{ draws?: Array<Record<string, unknown>> }>("/mascot/draws")
      .then((r) => {
        for (const d of r.draws ?? []) add(d, typeof d.at === "number" ? d.at : undefined);
      })
      .catch(() => {});
    const un = subscribe((ev, d) => {
      if (ev === "mascot:draw") add(d);
    }, () => {});
    return () => {
      un();
      window.removeEventListener("resize", onResize);
      for (const t of timers.current.values()) clearTimeout(t);
      timers.current.clear();
      document.body.classList.remove("draw");
    };
  }, []);

  if (!draws.length) return null;
  return (
    <svg className="draw-layer" viewBox={`0 0 ${view.w} ${view.h}`} preserveAspectRatio="none" width="100%" height="100%" aria-hidden="true">
      {draws.map((d) => (
        <Shape key={d.id} spec={d.spec} />
      ))}
    </svg>
  );
}
