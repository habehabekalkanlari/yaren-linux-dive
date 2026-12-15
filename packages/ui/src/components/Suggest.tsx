export type Suggest = { label: string; insert: string; desc?: string };
export type ComposerMeta = { commands: { name: string; desc: string }[]; skills: string[] };

/** İmlecin önündeki kelimeye göre öneriler: /komut $beceri #not @dosya */
export function suggestFor(text: string, cursor: number, meta: ComposerMeta): Suggest[] {
  const word = text.slice(0, cursor).match(/(^|\s)([/$#@][^\s]*)$/)?.[2] ?? "";
  if (word.startsWith("/") && !text.trim().includes(" "))
    return meta.commands.filter((c) => c.name.startsWith(word.slice(1))).map((c) => ({ label: `/${c.name}`, insert: `/${c.name} `, desc: c.desc }));
  if (word.startsWith("$")) return meta.skills.filter((s) => s.startsWith(word.slice(1))).map((s) => ({ label: `$${s}`, insert: `$${s} `, desc: "beceri" }));
  if (word === "#") return [{ label: "#not", insert: "#", desc: 'oturuma not: #kelime ya da #"uzun not"' }];
  if (word === "@") return [{ label: "@dosya", insert: "@", desc: "worktree'ye göre yol; ~/.ssh, ~/.config, .env okunmaz" }];
  return [];
}

export function SuggestList({ items, sel, onPick }: { items: Suggest[]; sel: number; onPick: (s: Suggest) => void }) {
  if (!items.length) return null;
  return (
    <div className="absolute bottom-full mb-1 left-2 card py-1 min-w-64 z-20 shadow-xl">
      {items.slice(0, 8).map((s, i) => (
        <button
          key={s.label}
          className={`w-full text-left px-3 h-7 flex items-center gap-3 ${i === sel ? "bg-hover" : "hover:bg-hover"}`}
          onMouseDown={(e) => (e.preventDefault(), onPick(s))}
        >
          <span className="mono text-text">{s.label}</span>
          <span className="text-muted text-[12px] truncate">{s.desc}</span>
        </button>
      ))}
    </div>
  );
}

export function PlusMenu({ onCapture, onAppend, onClose }: { onCapture: () => void; onAppend: (p: string) => void; onClose: () => void }) {
  const Item = ({ label, hint, onClick }: { label: string; hint: string; onClick: () => void }) => (
    <button className="w-full text-left px-3 h-8 flex items-center justify-between hover:bg-hover" onClick={onClick}>
      <span>{label}</span>
      <span className="mono text-muted">{hint}</span>
    </button>
  );
  return (
    <div className="absolute bottom-10 left-0 card py-1 w-56 z-20 shadow-xl" onMouseLeave={onClose}>
      <Item onClick={onCapture} label="Ekran görüntüsü" hint="/ekran" />
      <Item onClick={() => onAppend("@")} label="Dosya ekle" hint="@" />
      <Item onClick={() => onAppend("$")} label="Beceri" hint="$" />
      <Item onClick={() => onAppend("#")} label="Not" hint="#" />
    </div>
  );
}
