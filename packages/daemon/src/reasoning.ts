/**
 * Akıl yürütme (reasoning) yardımcıları.
 * - Model `<think>...</think>` bloğu ya da sağlayıcı reasoning alanı döndürürse: ayrı SSE olayı (`reasoning`) olarak UI'a gider;
 *   ana cevaba, DB'ye, audit.log'a YAZILMAZ.
 * - Low / Med / High akıl modu: sistem istemine direktif olarak eklenir (sağlayıcıdan bağımsız, hata riski yok).
 */
export type ReasoningMode = "low" | "med" | "high";
export const REASONING_MODES: ReasoningMode[] = ["low", "med", "high"];

export function parseReasoningMode(v: unknown): ReasoningMode {
  return v === "low" || v === "high" || v === "med" ? v : "med";
}

/** Low hızlı cevap, High detaylı düşünme. */
export const REASONING_DIRECTIVE: Record<ReasoningMode, string> = {
  low: "Akıl yürütme modu: low — kısa düşün, hızlı ve doğrudan cevap ver; uzun düşünme bloğu yazma.",
  med: "Akıl yürütme modu: med — dengeli düşün, net ve kısa cevap ver.",
  high: "Akıl yürütme modu: high — adım adım ayrıntılı düşün; gerekirse düşünmeni <think>...</think> içine yaz, asıl cevabı dışına yaz.",
};

const THINK_OPEN = "<think>";
const THINK_CLOSE = "</think>";

function partialPrefixLen(s: string, tag: string): number {
  for (let k = Math.min(s.length, tag.length - 1); k > 0; k--) {
    if (tag.startsWith(s.slice(-k))) return k;
  }
  return 0;
}

/**
 * Akış halindeki token'ları `<think>` bloğu (reasoning) ve asıl cevap (answer) olarak ayırır.
 * Etiket token sınırında bölünse bile doğru çalışır ("<thi" + "nk>...").
 */
export class ThinkSplitter {
  private buf = "";
  private inThink = false;

  get thinking() {
    return this.inThink;
  }

  push(text: string): { reasoning: string; answer: string } {
    let reasoning = "";
    let answer = "";
    this.buf += text;
    while (this.buf.length) {
      if (!this.inThink) {
        const i = this.buf.indexOf(THINK_OPEN);
        if (i === 0) {
          this.inThink = true;
          this.buf = this.buf.slice(THINK_OPEN.length);
          continue;
        }
        if (i > 0) {
          answer += this.buf.slice(0, i);
          this.buf = this.buf.slice(i);
          continue;
        }
        const keep = partialPrefixLen(this.buf, THINK_OPEN);
        if (keep > 0) {
          answer += this.buf.slice(0, -keep);
          this.buf = this.buf.slice(-keep);
          break;
        }
        answer += this.buf;
        this.buf = "";
      } else {
        const i = this.buf.indexOf(THINK_CLOSE);
        if (i >= 0) {
          reasoning += this.buf.slice(0, i);
          this.buf = this.buf.slice(i + THINK_CLOSE.length);
          this.inThink = false;
          continue;
        }
        const keep = partialPrefixLen(this.buf, THINK_CLOSE);
        if (keep > 0) {
          reasoning += this.buf.slice(0, -keep);
          this.buf = this.buf.slice(-keep);
          break;
        }
        reasoning += this.buf;
        this.buf = "";
      }
    }
    return { reasoning, answer };
  }

  /** Akış bitti: tamponda kalan var mı? */
  flush(): { reasoning: string; answer: string } {
    const rest = this.buf;
    this.buf = "";
    return this.inThink ? { reasoning: rest, answer: "" } : { reasoning: "", answer: rest };
  }
}
