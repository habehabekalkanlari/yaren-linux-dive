import type { PressReplyOutcome, PressService } from "./press";
import type { TaskService } from "./task";
import type { TaskFeedback } from "./task-feedback";
import type { TypeReplyOutcome, TypeService } from "./type";
import type { matchAndRunSkill } from "./voice";
import type { WorkflowService } from "./workflows";

/**
 * Sesli final metni bir skill'e uyuyorsa: açıksa çalıştır, spoken'ı seslendir, metni sohbete düşür.
 * Kapalıysa sessiz hata yok: log bas ve normal akış aynen devam etsin.
 * Tek örnek createVoiceSkill() ile kurulur; voice route'ları aynı fonksiyonu kullanır.
 */
type SessionsDep = {
  create(opts: { title?: string; goal?: string; project?: string | null; task?: string | null }): Promise<{ id: string }>;
  addMessage(session: string, role: string, text: string, meta?: unknown): unknown;
  touch(id: string): void;
  changed(): void;
};

export type VoiceSkillDeps = {
  taskService: TaskService;
  workflows: WorkflowService;
  typeService: TypeService;
  pressService: PressService;
  taskFeedback: Pick<TaskFeedback, "presentTaskStep" | "presentTypeReply" | "presentPressReply">;
  matchAndRunSkill: typeof matchAndRunSkill;
  sayOut: (text: string) => void;
  sessions: SessionsDep;
  broadcast: (ev: string, data: unknown) => void;
};

export type VoiceSkillHandler = (text: string) => Promise<void>;

export function createVoiceSkill(deps: VoiceSkillDeps): VoiceSkillHandler {
  const { taskService, workflows, typeService, pressService, taskFeedback, matchAndRunSkill, sayOut, sessions, broadcast } = deps;

  return async function handleVoiceSkill(text: string): Promise<void> {
    // Sesli onay/iptal/dur: bekleyen run_task zincirini sürdür veya durdur.
    const voiceIo = {
      session: null,
      step: (msg: string, kind?: string, session?: string | null) => taskFeedback.presentTaskStep(session ?? null, msg, kind),
      speak: sayOut,
    };
    const taskReply = await taskService.reply(null, text, voiceIo);
    if (taskReply) {
      workflows.finishTask(null, taskReply.outcome, { step: voiceIo.step, speak: sayOut });
      return;
    }
    // Sesli "yaz/evet/onayla" ya da "yok/vazgeç/Esc": bekleyen type_element onayını çöz.
    const typeReply = await typeService.reply(null, text);
    if (typeReply) {
      taskFeedback.presentTypeReply(typeReply as TypeReplyOutcome);
      return;
    }
    // Sesli "bas/evet/onayla" ya da "yok/vazgeç/Esc": bekleyen press_element onayını çöz.
    const pressReply = await pressService.reply(null, text);
    if (pressReply) {
      taskFeedback.presentPressReply(pressReply as PressReplyOutcome);
      return;
    }
    const m = await matchAndRunSkill(text);
    if (!m.matched) {
      sayOut(text);
      return;
    }
    if (!m.enabled) {
      console.log(`[skill] matched=${m.skillId} enabled=false`);
      sayOut(text);
      return;
    }
    if ("error" in m) {
      console.log(`[skill] matched=${m.skillId} error=${m.error}`);
      sayOut(m.error);
      return;
    }
    console.log(`[skill] matched=${m.skillId} enabled=true`);
    sayOut(m.result.spoken?.trim() || m.result.text);
    try {
      const s = await sessions.create({ title: `🎙 ${text}`.slice(0, 80) });
      sessions.addMessage(s.id, "user", text, { origin: "voice" });
      sessions.addMessage(s.id, "assistant", m.result.text, { skill: m.skillId });
      sessions.touch(s.id);
      sessions.changed();
      broadcast("chat:done", { session: s.id, reason: "skill", skill: m.skillId });
    } catch (e) {
      console.log(`[skill] chat error=${(e as Error).message}`);
    }
  };
}
