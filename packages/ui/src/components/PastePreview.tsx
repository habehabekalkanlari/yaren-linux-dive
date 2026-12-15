/** Yapıştırılan metni PTY'ye göndermeden önce hazırla. ESC enjeksiyonu etkisizleştirilir. */
export function preparePaste(text: string, bracketed: boolean, mode: "insert" | "run") {
  const clean = text.replace(/\x1b/g, "␛").replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  if (mode === "run") return clean.replace(/\n/g, "\r") + "\r";
  // "Yerleştir": tek satıra indir, ENTER yok — kullanıcı kendisi çalıştırır
  const oneLine = clean.replace(/\n/g, " ");
  return bracketed ? `\x1b[200~${oneLine}\x1b[201~` : oneLine;
}

/** Yapıştırma önizleme kartı: onaysız hiçbir şey terminale gitmez. */
export function PastePreview({ text, onCancel, onConfirm }: { text: string; onCancel: () => void; onConfirm: (m: "insert" | "run") => void }) {
  const lines = text.replace(/\n+$/, "").split("\n").length;
  return (
    <div className="absolute inset-x-2 bottom-2 card p-3 flex flex-col gap-2 shadow-xl" role="dialog" aria-label="Yapıştırma önizlemesi">
      <span className="label">Yapıştırılacak komut — çalışmadan önce kontrol et</span>
      <pre className="mono bg-term border border-line rounded-md p-2 max-h-40 overflow-auto whitespace-pre-wrap break-all text-text">{text}</pre>
      {lines > 1 && <span className="text-[12px] text-muted">{lines} satır. "Yerleştir" satırları birleştirir ve çalıştırmaz.</span>}
      <div className="flex gap-2 justify-end">
        <button className="btn" onClick={onCancel}>
          Vazgeç
        </button>
        <button className="btn" onClick={() => onConfirm("insert")}>
          Yerleştir (çalıştırma)
        </button>
        <button className="btn-primary" onClick={() => onConfirm("run")}>
          Çalıştır
        </button>
      </div>
    </div>
  );
}
