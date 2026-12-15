import { audit } from "./audit";
import { runOnce, type Deps } from "./agent";
import { describeError, listModels } from "./models";
import { activeProvider, getModelConfig, PROVIDER_IDS, type ModelConfig, type ProviderId } from "./providers";

/**
 * Çoklu çalıştırma: aynı görev kullanıcının seçtiği 2 modele verilir.
 * - Her sonuç ayrı run_id ile "held" öneri üretir; HİÇBİRİ dosyaya yazılmaz.
 * - [Bunu Kullan] → seçilen sonucun önerileri Git Diff'te Kabul/Reddet'e açılır,
 *   seçilmeyenin önerileri "discarded" olur (asla yazılmaz).
 * - Komut / tıklama / yazma çalıştırılmaz.
 */
export type RunSpec = { provider: ProviderId; model: string };
export type RunState = {
  key: string; // run_id
  provider: string;
  model: string;
  label: string;
  status: "running" | "done" | "error" | "stopped";
  answer: string;
  error?: string;
  proposals: { id: string; path: string }[];
  skipped: string[];
};
export type MultiRun = { id: string; session_id: string; text: string; runs: RunState[]; status: string; chosen: string | null; created_at: number };
type Row = Omit<MultiRun, "runs"> & { runs: string };
type Session = NonNullable<ReturnType<Deps["sessions"]["get"]>>;

export function validateSpecs(specs: unknown): RunSpec[] | string {
  if (!Array.isArray(specs) || specs.length !== 2) return "İki model seç";
  const out = specs.map((x: any) => ({ provider: x?.provider, model: typeof x?.model === "string" ? x.model.trim() : "" }));
  if (out.some((x) => !PROVIDER_IDS.includes(x.provider) || !x.model)) return "Geçersiz sağlayıcı/model";
  if (out[0].provider === out[1].provider && out[0].model === out[1].model) return "İki farklı model seç";
  return out as RunSpec[];
}

export class MultiRuns {
  private ctrls = new Map<string, AbortController>();
  constructor(private deps: Deps) {}

  private save(m: MultiRun) {
    this.deps.db.run("UPDATE multiruns SET runs = ?, status = ?, chosen = ? WHERE id = ?", [JSON.stringify(m.runs), m.status, m.chosen, m.id]);
    this.deps.broadcast("multirun", { id: m.id, session: m.session_id, status: m.status });
  }

  get(id: string): MultiRun | null {
    const r = this.deps.db.query<Row, [string]>("SELECT * FROM multiruns WHERE id = ?").get(id);
    return r ? { ...r, runs: JSON.parse(r.runs) } : null;
  }

  listFor(session: string) {
    return this.deps.db
      .query<{ id: string }, [string]>("SELECT id FROM multiruns WHERE session_id = ? ORDER BY created_at DESC LIMIT 10")
      .all(session)
      .map((r) => this.get(r.id)!);
  }

  /** Başlat — doğrulama hatası varsa hiçbir şey çalışmaz. */
  start(session: string, text: string, rawSpecs: unknown): { ok: true; id: string } | { ok: false; error: string } {
    const s = this.deps.sessions.get(session);
    if (!s) return { ok: false, error: "Oturum yok" };
    if (!text.trim()) return { ok: false, error: "Görev metni boş" };
    const specs = validateSpecs(rawSpecs);
    if (typeof specs === "string") return { ok: false, error: specs };
    const base = getModelConfig(this.deps.db);
    const runs: RunState[] = specs.map((sp) => ({
      key: crypto.randomUUID(),
      provider: sp.provider,
      model: sp.model,
      label: `${sp.provider === "custom" ? base.custom.name || "Özel" : sp.provider}/${sp.model}`,
      status: "running",
      answer: "",
      proposals: [],
      skipped: [],
    }));
    const id = crypto.randomUUID();
    this.deps.db.run("INSERT INTO multiruns(id, session_id, text, runs, status, created_at) VALUES(?,?,?,?,?,?)", [
      id,
      session,
      text,
      JSON.stringify(runs),
      "running",
      Date.now(),
    ]);
    this.deps.sessions.addMessage(session, "user", text, { origin: "multi", multirun: id });
    audit({ model: runs.map((r) => r.label).join(" | "), action: "coklu_calistirma", command: text.slice(0, 200), result: "başladı", session });
    const ctrl = new AbortController();
    this.ctrls.set(id, ctrl);
    void this.execute(id, s, specs, base, ctrl.signal);
    return { ok: true, id };
  }

  /** Kullanıcının kendi bağlantı ayarları; model bu çalıştırmaya özel. Biri hata verse diğeri sürer. */
  private async execute(id: string, s: Session, specs: RunSpec[], base: ModelConfig, signal: AbortSignal) {
    const m = this.get(id)!;
    await Promise.all(
      specs.map(async (sp, i) => {
        const r = m.runs[i];
        const cfg: ModelConfig = {
          ...base,
          provider: sp.provider,
          model: sp.model,
          custom: { ...base.custom, ...(sp.provider === "custom" ? { model: sp.model } : {}) },
        };
        const p = activeProvider(cfg);
        if ("error" in p) {
          Object.assign(r, { status: "error", error: p.error });
          return this.save(m);
        }
        if (p.id !== "custom") {
          try {
            const models = await listModels(p, 3000);
            if (!models.includes(sp.model)) throw new Error(`Model bu sağlayıcıda yok: ${sp.model}`);
          } catch (e) {
            Object.assign(r, { status: "error", error: `Bağlanamadı: ${describeError(e)}` });
            return this.save(m);
          }
        }
        try {
          const out = await runOnce(this.deps, { session: s, text: m.text, provider: p, model: sp.model, runId: r.key, signal });
          Object.assign(r, { status: signal.aborted ? "stopped" : "done", answer: out.answer, proposals: out.proposals, skipped: out.skipped });
        } catch (e) {
          Object.assign(r, { status: signal.aborted ? "stopped" : "error", error: describeError(e) });
        }
        this.save(m);
      }),
    );
    m.status = signal.aborted ? "stopped" : "done";
    this.ctrls.delete(id);
    this.save(m);
  }

  stop(id: string) {
    const c = this.ctrls.get(id);
    c?.abort();
    return !!c;
  }

  /** [Bunu Kullan]: seçilen sonucun önerileri Kabul/Reddet'e açılır. Seçilmeyen ASLA yazılmaz. */
  choose(id: string, key: string): { ok: true } | { ok: false; error: string } {
    const m = this.get(id);
    if (!m) return { ok: false, error: "Çoklu çalıştırma yok" };
    if (m.status === "running") return { ok: false, error: "İki sonuç da bitmeden seçilemez" };
    if (m.chosen) return { ok: false, error: "Zaten seçildi" };
    const keep = m.runs.find((r) => r.key === key);
    if (!keep || keep.status !== "done") return { ok: false, error: "Bu sonuç kullanılamaz" };
    const drop = m.runs.filter((r) => r.key !== key).map((r) => r.key);
    this.deps.proposals.promoteRun(m.session_id, key, drop);
    m.chosen = key;
    m.status = "chosen";
    this.save(m);
    this.deps.sessions.addMessage(m.session_id, "assistant", keep.answer, { model: keep.label, multirun: id, chosen: true });
    audit({
      model: keep.label,
      action: "coklu_calistirma",
      command: m.text.slice(0, 200),
      result: `seçildi: ${keep.label}; diğeri atıldı (dosyaya yazılmadı)`,
      session: m.session_id,
    });
    return { ok: true };
  }
}
