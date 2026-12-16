import { Fragment, useEffect, useRef, useState } from "react";
import { actions } from "../actions";
import { api } from "../api";
import { useStore } from "../store";
import type { Message } from "../types";
import { Composer } from "./Composer";
import { GlideMark } from "./GlideMark";
import { Markdown } from "./Markdown";
import { openModelSettings } from "./ModelSelect";
import { PermissionCard } from "./PermissionCard";
import { MultiRunView } from "./MultiRunView";
import { ReasoningDrawer } from "./ReasoningDrawer";

const STEP_MARK: Record<string, string> = {
  screen: "◉",
  target: "◎",
  action: "→",
  dry: "◌",
  deny: "×",
  stop: "■",
  error: "!",
  goal: "◆",
  file: "@",
  skill: "$",
  proposal: "±",
};

function StepLine({ text, kind }: { text: string; kind: string }) {
  return (
    <div className="flex gap-2 items-start text-muted text-[12px] pl-1">
      <span className="mono w-3 text-center shrink-0">{STEP_MARK[kind] ?? "·"}</span>
      <span className="whitespace-pre-wrap">{text}</span>
    </div>
  );
}

function Bubble({ m }: { m: Message }) {
  if (m.role === "step") return <StepLine text={m.content} kind={m.meta?.kind ?? "info"} />;
  if (m.role === "system")
    return m.content === "Model yok" ? (
      <NoModel tried={m.meta?.tried ?? []} />
    ) : (
      <div className="note-box text-muted text-[12px] px-3 py-2">{m.content}</div>
    );
  if (m.role === "user")
    return (
      <>
        <div className="msg-user">
          {m.meta?.origin === "voice" && <span className="label mr-2">ses</span>}
          {m.meta?.origin === "schedule" && <span className="label mr-2">zamanlanmış</span>}
          {m.content}
        </div>
        {m.meta?.multirun && <MultiRunView id={m.meta.multirun} />}
      </>
    );
  if (m.meta?.multirun && m.meta?.chosen) return null; // seçilen sonuç zaten yan yana kartta görünüyor
  return (
    <div className="max-w-[92%]">
      <Markdown text={m.content} />
      {m.meta?.stopped && <div className="text-muted text-[11px] mt-1">— durduruldu</div>}
      {m.meta?.model && <div className="text-muted text-[11px] mt-1 mono">{m.meta.model}</div>}
    </div>
  );
}

/** Model yokken UYDURMA YOK: sadece durum + denenenler. */
export function NoModel({ tried }: { tried: string[] }) {
  return (
    <div className="card p-4 flex flex-col gap-2 max-w-xl">
      <div className="font-medium">Model yok</div>
      <p className="text-muted text-[12px]">Seçili sağlayıcıya bağlanılamadı. Cevap üretilmedi; başka sağlayıcıya geçilmedi.</p>
      {tried.length > 0 && (
        <ul className="mono text-text break-all">
          {tried.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <button className="btn" onClick={() => actions.refreshModels()}>
          Tekrar dene
        </button>
        <button className="btn" onClick={openModelSettings}>
          Ayarlar &gt; Model
        </button>
      </div>
    </div>
  );
}

const GREETING = "Merhaba abi";

export function Chat() {
  const messages = useStore((s) => s.messages);
  const draft = useStore((s) => s.draft);
  const streaming = useStore((s) => s.streaming);
  const noModel = useStore((s) => s.noModel);
  const modelsLoaded = useStore((s) => s.modelsLoaded);
  const error = useStore((s) => s.error);
  const activeId = useStore((s) => s.activeId);
  const pending = useStore((s) => s.pending);
  const reasoning = useStore((s) => s.reasoning);
  const end = useRef<HTMLDivElement>(null);
  const [greet, setGreet] = useState(false);
  const greetTimer = useRef<number | null>(null);
  const cards = pending.filter((p) => !p.session_id || p.session_id === activeId);
  const hasReasoning = !!reasoning && reasoning.text.length > 0;

  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages.length, draft, cards.length, reasoning?.text.length]);

  useEffect(
    () => () => {
      if (greetTimer.current) clearTimeout(greetTimer.current);
    },
    [],
  );

  // Ortadaki Yaren logosu buton: tıkla → Piper ile "Merhaba abi" + 3 sn baloncuk.
  function greetClick() {
    api("/tts/say", { body: { text: GREETING } }).catch(() => {});
    setGreet(true);
    if (greetTimer.current) clearTimeout(greetTimer.current);
    greetTimer.current = window.setTimeout(() => {
      greetTimer.current = null;
      setGreet(false);
    }, 3000);
  }

  const lastIsNoModel = messages.at(-1)?.role === "system" && messages.at(-1)?.content === "Model yok";
  // Akıl yürütme çekmecesi son asistan cevabının hemen üstünde durur (akış sırasında taslağın üstünde)
  let lastAssistantIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "assistant") {
      lastAssistantIdx = i;
      break;
    }
  }

  return (
    <section className="dash-chat">
      <div className="chat-scroll">
        <div className="chat-col">
          {messages.length === 0 && !streaming && (
            <div className="chat-empty">
              <div className="chat-greet-wrap">
                <button type="button" className="chat-empty-mark" onClick={greetClick} aria-label={GREETING} title={GREETING}>
                  <GlideMark size={38} live />
                </button>
                {greet && (
                  <span className="chat-greet-bubble" role="status">
                    {GREETING}
                  </span>
                )}
              </div>
              <div className="greet">Ne yapalım?</div>
              <div className="text-muted">
                Ekrana bakmak için <span className="mono">/ekran</span>, hedef koymak için <span className="mono">/hedef</span>.
              </div>
              <div className="text-muted text-[12px]">Fare/klavye varsayılan olarak dry-run — sadece plan gösterilir.</div>
            </div>
          )}
          {messages.map((m, i) => (
            <Fragment key={m.id}>
              {hasReasoning && !streaming && i === lastAssistantIdx && (
                <ReasoningDrawer key={`r-${reasoning!.startedAt}`} reasoning={reasoning!} />
              )}
              <Bubble m={m} />
            </Fragment>
          ))}
          {!streaming && hasReasoning && lastAssistantIdx < 0 && <ReasoningDrawer key={`r-${reasoning!.startedAt}`} reasoning={reasoning!} />}
          {streaming && hasReasoning && <ReasoningDrawer key={`r-${reasoning!.startedAt}`} reasoning={reasoning!} />}
          {streaming && draft && (
            <div className="max-w-[92%]">
              <Markdown text={draft} />
            </div>
          )}
          {streaming && !draft && !hasReasoning && <div className="text-muted text-[12px] animate-pulse">Düşünüyor…</div>}
          {noModel && !lastIsNoModel && modelsLoaded && messages.length === 0 && <NoModel tried={noModel.tried} />}
          {noModel && !lastIsNoModel && messages.length > 0 && !streaming && <NoModel tried={noModel.tried} />}
          {error && <div className="note-box text-[12px] text-text px-3 py-2">Hata: {error}</div>}
          {cards.map((c) => (
            <PermissionCard key={c.id} card={c} />
          ))}
          <div ref={end} />
        </div>
      </div>
      <div className="max-w-3xl w-full mx-auto">
        <Composer />
      </div>
    </section>
  );
}
