import { useEffect, useRef, useState } from "react";
import { actions } from "../actions";
import { api } from "../api";
import { useStore } from "../store";
import { IconPlus, IconScreen, IconSend, IconSplit, IconStop } from "./Icons";
import { VoiceButton } from "./VoiceButton";
import { MultiRunDialog } from "./MultiRun";
import { ModelSelect } from "./ModelSelect";
import { ShieldMenu } from "./ShieldMenu";
import { PlusMenu, SuggestList, suggestFor, type ComposerMeta, type Suggest } from "./Suggest";
import { parseReasoningMode, REASONING_HINT, REASONING_LABEL, REASONING_MODES } from "../reasoning";

/** Composer: /komut $beceri #not @dosya, + ekle, kalkan, model, Gönder/Durdur. Enter gönderir, Shift+Enter satır atlar. */
export function Composer() {
  const streaming = useStore((s) => s.streaming);
  const reasoningMode = useStore((s) => s.reasoningMode);
  const [text, setText] = useState("");
  const [cursor, setCursor] = useState(0);
  const [capture, setCapture] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const [meta, setMeta] = useState<ComposerMeta>({ commands: [], skills: [] });
  const [sel, setSel] = useState(0);
  const [multi, setMulti] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    api<ComposerMeta>("/composer").then(setMeta).catch(() => {});
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 220) + "px";
  }, [text]);

  const suggestions = suggestFor(text, cursor, meta);

  function applySuggest(s: Suggest) {
    const before = text.slice(0, cursor).replace(/([/$#@][^\s]*)$/, s.insert);
    setText(before + text.slice(cursor));
    setCursor(before.length);
    setSel(0);
    ref.current?.focus();
  }

  function append(prefix: string) {
    const next = text + (text && !text.endsWith(" ") ? " " : "") + prefix;
    setText(next);
    setCursor(next.length);
    setPlusOpen(false);
    ref.current?.focus();
  }

  function send() {
    const t = text.trim();
    if ((!t && !capture) || streaming) return;
    actions.send(t, { capture });
    setText("");
    setCursor(0);
    setCapture(false);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (suggestions.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      setSel((v) => (v + (e.key === "ArrowDown" ? 1 : -1) + suggestions.length) % suggestions.length);
      return;
    }
    if (suggestions.length && e.key === "Tab") {
      e.preventDefault();
      applySuggest(suggestions[sel] ?? suggestions[0]);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
    if (e.key === "Escape" && streaming) actions.stop();
  }

  return (
    <div className="px-4 pb-4 pt-2">
      {multi && <MultiRunDialog initialText={text} onClose={() => setMulti(false)} onStarted={() => (setText(""), setMulti(false))} />}
      <div className="card relative">
        <SuggestList items={suggestions} sel={sel} onPick={applySuggest} />
        {capture && (
          <div className="px-3 pt-2">
            <span className="inline-flex items-center gap-1.5 text-[12px] text-muted border border-line rounded px-2 h-6">
              <IconScreen size={13} /> Ekran görüntüsü eklenecek
              <button className="hover:text-text" onClick={() => setCapture(false)} aria-label="Kaldır">
                ×
              </button>
            </span>
          </div>
        )}
        <textarea
          ref={ref}
          rows={1}
          value={text}
          onChange={(e) => (setText(e.target.value), setCursor(e.target.selectionStart), setSel(0))}
          onSelect={(e) => setCursor((e.target as HTMLTextAreaElement).selectionStart)}
          onKeyDown={onKeyDown}
          placeholder="Yaren'e yaz…  /komut  $beceri  #not  @dosya   (Enter gönderir, Shift+Enter satır atlar)"
          className="w-full bg-transparent resize-none outline-none px-3 pt-3 pb-1 text-[13px] placeholder:text-muted"
        />
        <div className="flex items-center gap-1 px-2 pb-2">
          <div className="relative">
            <button className="btn-ghost h-8" title="Ekle" onClick={() => setPlusOpen((o) => !o)}>
              <IconPlus size={15} />
            </button>
            {plusOpen && <PlusMenu onCapture={() => (setCapture(true), setPlusOpen(false))} onAppend={append} onClose={() => setPlusOpen(false)} />}
          </div>
          <ShieldMenu />
          <VoiceButton
            onText={(t) => {
              setText(t);
              setCursor(t.length);
              ref.current?.focus();
            }}
          />
          <button className="btn-ghost h-8" title="Çoklu çalıştırma: aynı görev iki modele" onClick={() => setMulti(true)} disabled={streaming}>
            <IconSplit size={15} />
          </button>
          <div className="flex-1" />
          <select
            className="bg-transparent text-muted hover:text-text text-[12px] h-8 px-1 rounded-md hover:bg-hover outline-none mono"
            value={reasoningMode}
            onChange={(e) => actions.setReasoningMode(parseReasoningMode(e.target.value))}
            title={`Akıl yürütme modu — ${REASONING_HINT[reasoningMode]}`}
            aria-label="Akıl yürütme modu"
            data-testid="reasoning-mode"
          >
            {REASONING_MODES.map((m) => (
              <option key={m} value={m} title={REASONING_HINT[m]}>
                {REASONING_LABEL[m]}
              </option>
            ))}
          </select>
          <ModelSelect />
          {streaming ? (
            <button className="btn-primary" onClick={() => actions.stop()} title="Durdur (Esc)">
              <IconStop size={14} /> Durdur
            </button>
          ) : (
            <button className="btn-primary" onClick={send} disabled={!text.trim() && !capture}>
              <IconSend size={14} /> Gönder
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
