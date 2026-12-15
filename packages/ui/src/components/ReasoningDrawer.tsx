import { useState } from "react";
import { reasoningHeader, type ReasoningState } from "../reasoning";

/**
 * Akıl Yürütme çekmecesi — modelin <think> içeriği ana sohbete karışmaz, burada durur.
 * Varsayılan KAPALI; başlığa tıklayınca açılır/kapanır. İçerik JetBrains Mono, yaren-obsidian:
 * zemin #202020 (bg-bg), 1px #383838 (border-line), vurgu #ff7b00 (açıkken ok işareti).
 */
export function ReasoningDrawer({ reasoning }: { reasoning: ReasoningState }) {
  const [open, setOpen] = useState(false); // varsayılan kapalı
  return (
    <div className="border border-line rounded-md bg-bg max-w-[92%] overflow-hidden" data-testid="reasoning-drawer">
      <button
        type="button"
        aria-expanded={open}
        className="w-full flex items-center gap-2 px-2.5 h-8 text-left text-[12px] text-muted hover:bg-hover hover:text-text"
        onClick={() => setOpen((o) => !o)}
        title={open ? "Akıl yürütmeyi kapat" : "Akıl yürütmeyi göster"}
        data-testid="reasoning-toggle"
      >
        <span className={`mono text-[11px] w-3 text-center shrink-0 ${open ? "text-accent" : "text-muted"}`}>{open ? "▾" : "▸"}</span>
        <span className="truncate text-text" data-testid="reasoning-header">
          {reasoningHeader(reasoning)}
        </span>
        {reasoning.streaming && <span className="inline-block size-1.5 rounded-full bg-muted animate-pulse shrink-0" />}
      </button>
      {open && (
        <pre
          className="mono text-[12px] leading-relaxed text-muted whitespace-pre-wrap break-words px-3 py-2.5 border-t border-line max-h-72 overflow-y-auto bg-bg"
          data-testid="reasoning-content"
        >
          {reasoning.text || "…"}
        </pre>
      )}
    </div>
  );
}
