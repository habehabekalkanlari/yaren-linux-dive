import type { PressReplyOutcome } from "./press";
import type { TypeReplyOutcome } from "./type";

/**
 * Görev/onay geri bildirimi: sohbet adımı + SSE yayını + seslendirme.
 * Tek örnek createTaskFeedback() ile kurulur; pending route'ları, onay servisleri ve sesli akış aynı örneği kullanır.
 */
type SessionsDep = {
  get(id: string): unknown | null;
  addMessage(session: string, role: string, text: string, meta?: { kind?: string }): number;
  touch(id: string, unread?: boolean): void;
  changed(): void;
};

export type TaskFeedbackDeps = {
  sessions: SessionsDep;
  broadcast: (ev: string, data: unknown) => void;
  sayOut: (text: string) => void;
};

export type TaskFeedback = {
  expiredMessage: (base: string, stepNo: number | null) => string;
  publishSessionStep: (session: string | null, msg: string, kind: string) => void;
  presentTaskStep: (session: string | null, text: string, kind?: string) => void;
  presentConfirmReply: (r: PressReplyOutcome | TypeReplyOutcome) => void;
  presentPressReply: (r: PressReplyOutcome) => void;
  presentTypeReply: (r: TypeReplyOutcome) => void;
};

export function createTaskFeedback(deps: TaskFeedbackDeps): TaskFeedback {
  const { sessions, broadcast, sayOut } = deps;

  function expiredMessage(base: string, stepNo: number | null): string {
    return stepNo ? `${stepNo}. adımda durdum abi: ${base}` : base;
  }

  function publishSessionStep(session: string | null, msg: string, kind: string) {
    if (session && sessions.get(session)) {
      const id = sessions.addMessage(session, "step", msg, { kind });
      broadcast("step", { session, id, text: msg, kind, at: Date.now() });
      sessions.touch(session, true);
      sessions.changed();
    }
    sayOut(msg);
  }

  function presentTaskStep(session: string | null, text: string, kind = "info") {
    const ev = { session, id: 0, text, kind, at: Date.now() };
    if (session && sessions.get(session)) {
      ev.id = sessions.addMessage(session, "step", text, { kind });
      sessions.touch(session, true);
      sessions.changed();
    }
    broadcast("step", ev);
  }

  function presentConfirmReply(r: PressReplyOutcome | TypeReplyOutcome) {
    publishSessionStep(r.session, r.message, r.outcome === "approved" ? "action" : "deny");
  }
  const presentPressReply = (r: PressReplyOutcome) => presentConfirmReply(r);
  const presentTypeReply = (r: TypeReplyOutcome) => presentConfirmReply(r);

  return { expiredMessage, publishSessionStep, presentTaskStep, presentConfirmReply, presentPressReply, presentTypeReply };
}
