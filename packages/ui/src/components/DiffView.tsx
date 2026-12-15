/** Birleşik diff görünümü — token renkleri dışında renk yok (eklenen: metin+hover, silinen: ikincil+üstü çizili). */
export function lineClass(l: string) {
  if (l.startsWith("+") && !l.startsWith("+++")) return "text-text bg-hover";
  if (l.startsWith("-") && !l.startsWith("---")) return "text-muted line-through decoration-line";
  if (l.startsWith("diff ")) return "text-text font-medium mt-2";
  return "text-muted";
}

export function DiffText({ diff, className = "" }: { diff: string; className?: string }) {
  if (!diff) return <span className="text-muted">Değişiklik yok.</span>;
  return (
    <pre className={`bg-term mono leading-[1.55] overflow-auto ${className}`}>
      {diff.split("\n").map((l, i) => (
        <div key={i} className={lineClass(l)}>
          {l || " "}
        </div>
      ))}
    </pre>
  );
}
