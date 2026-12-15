import { Fragment, type ReactNode } from "react";

/** Minimal, güvenli markdown: kod blokları, satır içi kod, kalın. HTML enjekte etmez. */
export function Markdown({ text }: { text: string }) {
  const parts = text.split(/(```[\s\S]*?(?:```|$))/g);
  return (
    <div className="md break-words">
      {parts.map((p, i) => {
        if (p.startsWith("```")) {
          const body = p.replace(/^```[^\n]*\n?/, "").replace(/```$/, "");
          const lang = p.match(/^```([^\n]*)/)?.[1]?.trim();
          return (
            <pre key={i}>
              {lang && <div className="label mb-1">{lang === "action" ? "eylem" : lang}</div>}
              <code>{body}</code>
            </pre>
          );
        }
        return p
          .split(/\n{2,}/)
          .filter((x) => x.trim())
          .map((para, j) => <p key={`${i}-${j}`}>{inline(para)}</p>);
      })}
    </div>
  );
}

function inline(s: string): ReactNode[] {
  return s.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).map((t, i) => {
    if (t.startsWith("`") && t.endsWith("`") && t.length > 2) return <code key={i}>{t.slice(1, -1)}</code>;
    if (t.startsWith("**") && t.endsWith("**") && t.length > 4) return <strong key={i}>{t.slice(2, -2)}</strong>;
    return (
      <Fragment key={i}>
        {t.split("\n").map((l, k, arr) => (
          <Fragment key={k}>
            {l}
            {k < arr.length - 1 && <br />}
          </Fragment>
        ))}
      </Fragment>
    );
  });
}
