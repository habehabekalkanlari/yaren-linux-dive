import { api, postStream, subscribe } from "./api";
import { isAgentPauseCommand, pickLatestAgentTask } from "./agentActivity";
import { nextReasoning, type ReasoningMode } from "./reasoning";
import { get, set, type State } from "./store";
import type { ActiveWindow, AgentTaskView, Message, Mode, ModelEntry, Session } from "./types";

let streamCtrl: AbortController | null = null;

// TEK SSE aboneliği: boot() kaç kez çağrılırsa çağrılsın (StrictMode, ada, workspace)
// yeni bağlantı/listener/timer açılmaz; referans sayımıyla son çağıran kapanınca durur.
let bootRefs = 0;
let bootStop: (() => void) | null = null;

export const actions = {
  boot() {
    bootRefs++;
    if (!bootStop) {
      const stop = subscribe(onEvent, (up) => {
        set({ connected: up });
        if (up) {
          actions.refreshSessions().catch(() => {});
          actions.refreshModels();
          actions.refreshAgentTask();
          api("/settings").then((s) => set({ hotkey: s.hotkey })).catch(() => {});
        }
      });
      bootStop = () => {
        try {
          stop();
        } catch { /* boot zaten durdurulmuş olabilir */ }
        bootStop = null;
      };
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      bootRefs = Math.max(0, bootRefs - 1);
      if (bootRefs === 0) bootStop?.();
    };
  },

  async refreshSessions() {
    const [{ sessions }, { sessions: history }] = await Promise.all([
      api<{ sessions: Session[] }>("/sessions"),
      api<{ sessions: Session[] }>("/history").catch(() => ({ sessions: [] as Session[] })),
    ]);
    set({ sessions, history });
    const { activeId, messages } = get();
    const known = sessions.some((s) => s.id === activeId) || history.some((s) => s.id === activeId);
    if (activeId && known) {
      if (!messages.length || messages[0]?.session_id !== activeId) await actions.open(activeId);
    } else if (sessions[0]) await actions.open(sessions[0].id);
    else set({ activeId: null, messages: [] });
  },

  /** Görevi bitir → Geçmiş'e taşınır (silinmez). */
  async finish(id: string) {
    await api(`/sessions/${id}/finish`, { body: {} });
    await actions.refreshSessions();
  },

  /** Geçmişten görev açılınca: oturum + mesajlar + hedef + diff.patch geri gelir; tekrar açık işe döner. */
  async restore(id: string) {
    await api(`/sessions/${id}/reopen`, { body: {} });
    await actions.open(id);
    await actions.refreshSessions();
  },

  /** Sadece Ayarlar > Model'de seçili sağlayıcıyı yoklar; hata metni olduğu gibi gösterilir. */
  async refreshModels() {
    try {
      const r = await api<{ models: ModelEntry[]; active: string | null; empty: boolean; selected: NonNullable<State["provider"]> & { error?: string } }>("/models");
      const sel = r.selected;
      set({
        models: r.models,
        modelsLoaded: true,
        model: r.active,
        provider: { id: sel.id, label: sel.label, remote: sel.remote, up: sel.up, error: sel.error },
        noModel: r.empty ? { tried: [`${sel.label}: ${sel.error ?? "model yok"}`] } : null,
      });
    } catch {
      set({ modelsLoaded: true });
    }
  },

  /** FAZ C: daemon'daki ajan görevini tazele (SSE bağlanınca / yeniden bağlanınca). */
  async refreshAgentTask() {
    try {
      const r = await api<{ tasks?: AgentTaskView[] }>("/agent/tasks");
      const t = pickLatestAgentTask(Array.isArray(r.tasks) ? r.tasks : []);
      if (t) set({ agentTask: t });
    } catch { /* durum yenileme hatası sessizce atlanır (sonraki olayda tekrar denenir) */ }
  },

  /** FAZ C: "dur" denirse / Durdur'a basılırsa aktif görevi duraklat (async, UI'ı dondurmaz). */
  async pauseAgent() {
    const t = get().agentTask;
    if (!t || (t.status !== "running" && t.status !== "waiting_confirm")) return false;
    try {
      const r = await api<{ task?: AgentTaskView }>(`/agent/tasks/${encodeURIComponent(t.id)}/pause`, { body: {} });
      if (r?.task) set({ agentTask: r.task });
      return true;
    } catch {
      return false;
    }
  },

  async open(id: string) {
    localStorage.setItem("yaren.active", id);
    if (get().activeId !== id) set({ activeId: id, draft: "", ctx: null, reasoning: null });
    const r = await api<{ session: Session; messages: Message[]; savedDiff: string | null }>(`/sessions/${id}`);
    const steps = r.messages
      .filter((m) => m.role === "step")
      .slice(-20)
      .map((m) => ({ id: m.id, text: m.content, kind: m.meta?.kind ?? "info", at: m.created_at }));
    set({ messages: r.messages, savedDiff: r.savedDiff, steps });
  },

  async create(opts: { title?: string; project?: string; task?: string } = {}) {
    const r = await api<{ session: Session }>("/sessions", { body: opts });
    set({ activeId: r.session.id, messages: [] });
    await actions.refreshSessions();
    return r.session;
  },

  async patch(id: string, p: Partial<{ title: string; goal: string; pinned: boolean }>) {
    await api(`/sessions/${id}`, { method: "PATCH", body: p });
    await actions.refreshSessions();
  },

  async remove(id: string) {
    await api(`/sessions/${id}`, { method: "DELETE" });
    if (get().activeId === id) set({ activeId: null, messages: [] });
    await actions.refreshSessions();
  },

  async send(text: string, opts: { capture?: boolean } = {}) {
    if (get().streaming) return;
    // FAZ C: aktif ajan görevi varken "dur" → görev paused olur (sohbete gönderilmez).
    if (isAgentPauseCommand(text) && (await actions.pauseAgent())) return;
    let id = get().activeId;
    if (!id) id = (await actions.create({ title: text.slice(0, 60) || "Yeni sohbet" })).id;
    const ctrl = new AbortController();
    streamCtrl = ctrl;
    const isCmd = /^\/(hedef|temizle|yardim|canli)\b/.test(text.trim());
    const optimistic: Message = { id: -Date.now(), session_id: id, role: "user", content: text, meta: null, created_at: Date.now() };
    set((s) => ({ streaming: true, draft: "", reasoning: null, error: null, noModel: null, messages: isCmd ? s.messages : [...s.messages, optimistic] }));
    try {
      await postStream(
        "/chat/stream",
        { session: id, text, capture: opts.capture, reasoning: get().reasoningMode },
        (ev, d) => onChatEvent(id!, ev, d),
        ctrl.signal,
      );
    } catch (e) {
      if (!ctrl.signal.aborted) set({ error: (e as Error).message });
    } finally {
      if (streamCtrl === ctrl) streamCtrl = null;
      set((s) => ({
        streaming: false,
        draft: "",
        // akış yarıda kaldıysa (Durdur) çekmece "düşünüyor…" olarak kalmasın
        reasoning:
          s.reasoning && s.reasoning.streaming
            ? { ...s.reasoning, streaming: false, ms: s.reasoning.ms ?? Date.now() - s.reasoning.startedAt }
            : s.reasoning,
      }));
      if (get().activeId === id) await actions.open(id).catch(() => {}); // kalıcı kayıtla eşitle
    }
  },

  /** Akıl yürütme modu: Low hızlı cevap, High detaylı düşünme (daemon sistem istemine direktif olarak ekler). */
  setReasoningMode(mode: ReasoningMode) {
    localStorage.setItem("yaren.reasoning", mode);
    set({ reasoningMode: mode });
  },

  /** Bekleyen run_task zincirini + onayını iptal et (Esc / Durdur). */
  async cancelTask() {
    const id = get().activeId;
    if (id) await api("/task/cancel", { body: { session: id } }).catch(() => {});
  },

  /** Durdur: yerel bağlantıyı kes + daemon'a stop. Daemon AbortController ile model akışını keser. */
  async stop() {
    const id = get().activeId;
    streamCtrl?.abort();
    if (id) {
      await api("/chat/stop", { body: { session: id } }).catch(() => {});
      await api("/task/cancel", { body: { session: id } }).catch(() => {});
    }
    await actions.pauseAgent().catch(() => false);
    set({ streaming: false });
  },

  async decide(id: string, decision: "allow" | "deny") {
    set((s) => ({ pending: s.pending.filter((p) => p.id !== id) }));
    await api(`/permissions/${id}`, { body: { decision } }).catch(() => {});
  },

  async cycleMode() {
    const r = await api<{ mode: Mode }>("/mode", { body: { cycle: true } });
    set({ mode: r.mode });
  },

  async setLive(on: boolean) {
    try {
      const r = await api<{ live: boolean }>("/live", { body: on ? { on: true, confirm: "CANLI" } : { on: false } });
      set({ live: r.live, error: null });
    } catch (e) {
      set({ error: (e as Error).message });
    }
  },

  async setHotkey(hotkey: string) {
    const r = await api<{ hotkey: string }>("/settings", { body: { hotkey } });
    set({ hotkey: r.hotkey });
    window.yaren?.setHotkey(r.hotkey);
  },

  /** Seçili (yerel) sağlayıcı içinde model değiştir — daemon'a kaydedilir. */
  async setModel(model: string | null) {
    set({ model });
    await api("/settings/model", { body: { model } }).catch((e) => set({ error: (e as Error).message }));
  },

  setDrawer(d: State["drawer"]) {
    if (d) localStorage.setItem("yaren.drawer", d);
    else localStorage.removeItem("yaren.drawer");
    set({ drawer: d });
  },

  /** HUD odaklanınca: Workspace'te seçili oturumu (ortak localStorage) aç, mesaj/adımları tazele. */
  async syncActive() {
    const id = localStorage.getItem("yaren.active") ?? get().activeId;
    if (id) await actions.open(id).catch(() => {});
  },

  async pollWindow() {
    try {
      set({ window: await api<ActiveWindow>("/window/active") });
    } catch {
      set({ window: { ok: false, error: "Pencere okunamadı (daemon yok)" } });
    }
  },
};

function onChatEvent(id: string, ev: string, d: any) {
  if (get().activeId !== id) return;
  if (ev === "token") set((s) => ({ draft: s.draft + d.text }));
  // Akıl yürütme yalnızca bellekte: SSE `reasoning`/`reasoning_end` (DB'ye/audit'e girmez)
  else if (ev === "reasoning" || ev === "reasoning_end" || ev === "done") set((s) => ({ reasoning: nextReasoning(s.reasoning, ev, d) }));
  else if (ev === "context") set({ ctx: d });
  else if (ev === "no_model") set({ noModel: { tried: d.tried ?? [] } });
  else if (ev === "error") set({ error: d.message });
  else if (ev === "cleared") set({ messages: [], steps: [], reasoning: null });
}

function onEvent(ev: string, d: any) {
  if (ev === "hello") set({ mode: d.mode, live: d.live, pending: d.pending ?? [] });
  else if (ev === "permission") set((s) => ({ pending: [...s.pending.filter((p) => p.id !== d.id), d] }));
  else if (ev === "permission_resolved") set((s) => ({ pending: s.pending.filter((p) => p.id !== d.id) }));
  else if (ev === "mode") set({ mode: d.mode });
  else if (ev === "live") set({ live: d.live });
  else if (ev === "settings") set({ hotkey: d.hotkey });
  else if (ev === "model_config") actions.refreshModels();
  else if (ev === "step" && d.session === get().activeId) set((s) => ({ steps: [...s.steps, d].slice(-20) }));
  else if (ev === "sessions") {
    api<{ sessions: Session[] }>("/sessions").then((r) => set({ sessions: r.sessions })).catch(() => {});
    api<{ sessions: Session[] }>("/history").then((r) => set({ history: r.sessions })).catch(() => {});
  } else if (ev === "proposals" && d.session === get().activeId) set((s) => ({ proposalTick: s.proposalTick + 1 }));
  else if (ev === "multirun" && d.session === get().activeId) set((s) => ({ multiTick: s.multiTick + 1 }));
  // Arka plan sohbeti (zamanlanmış görev / sesli komut): aktif oturumdaysa ekranı tazele
  else if (ev === "chat:done" && d.session === get().activeId) actions.open(d.session).catch(() => {});
  else if (ev === "chat:no_model" && d.session === get().activeId) set({ noModel: { tried: d.tried ?? [] } });
  // FAZ C: ajan görevi güncellendi → Ada durum satırı sayfa yenilemeden güncellenir
  else if (ev === "agent:task" && d?.task) set({ agentTask: d.task as AgentTaskView });
  // Uyandırma kelimesi: ada kulağa geçer, VoiceButton sayaç değişince canlı dinlemeyi başlatır
  else if (ev === "wake") set((s) => ({ wakeTick: s.wakeTick + 1 }));
}
