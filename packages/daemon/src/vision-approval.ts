import { gridPoint, type Bounds } from "./hypr-input";
import { isAllowed, type ActionKind, type Security } from "./security";
import type { ActionRiskTier } from "./safety";
import type { VisionStep } from "./vision-loop";

export { MAX_STALE } from "./vision-loop";

/**
 * Vision adımları ↔ mevcut onay/izin sistemi köprüsü (OpenSky `controls/guard.js` karşılığı).
 *
 * Kurallar (v1, bilinçli olarak basit):
 *  - HER adım pending onaya düşer: click / type / scroll. Mod (accept_all dahil) bu kuralı gevşetemez.
 *  - Risk yalnız ARTAR: taban risk eylemden gelir, modelin beyanı onu yükseltebilir ama ASLA düşüremez.
 *  - Zaman aşımı = red (mevcut `Security.request` davranışı); onay yoksa adım uygulanmaz.
 *  - Reddedilen adım otomatik tekrar denenmez (döngü `denied` ile durur).
 */

export type RiskTier = ActionRiskTier;

const ORDER: RiskTier[] = ["safe", "reversible", "consequential", "forbidden"];

/** İki riskten YÜKSEK olanı döner: risk asla düşürülemez. */
export function raiseRisk(a: RiskTier, b: RiskTier): RiskTier {
  return ORDER[Math.max(ORDER.indexOf(a), ORDER.indexOf(b))] ?? "forbidden";
}

/**
 * Adımın risk kademesi. v1 tabanı:
 *  - type  → consequential (metin sızıntısı / yanlış alana yazma)
 *  - click → reversible
 *  - scroll → reversible
 * `declared` modelin/güvenlik katmanının beyanıdır; yalnız yukarı çeker.
 */
export function stepRisk(step: VisionStep, declared?: RiskTier | null): RiskTier {
  const base: RiskTier = step.action === "type" ? "consequential" : step.action === "done" ? "safe" : "reversible";
  return declared ? raiseRisk(base, declared) : base;
}

export type StepCard = { action: ActionKind; summary: string; detail: string; risk: RiskTier };

/**
 * Onay kartı içeriği: kullanıcı ne yapılacağını, koordinatı ve (type ise) yazılacak metni AYNEN görür.
 * Metin burada kırpılmaz; maskeleme `Security.request` → `redact` katmanında yapılır.
 */
export function describeStep(step: VisionStep, opts: { bounds?: Bounds; scale?: number } = {}): StepCard {
  const risk = stepRisk(step);
  if (step.action === "click") {
    const parts = [`grid (${step.x}, ${step.y})`];
    if (opts.bounds) {
      const p = gridPoint(opts.bounds, { x: step.x, y: step.y });
      const scale = opts.scale && opts.scale > 0 ? opts.scale : 1;
      parts.push(`mantıksal (${p.x}, ${p.y})`);
      parts.push(`fiziksel (${Math.round(p.x * scale)}, ${Math.round(p.y * scale)})`);
      parts.push(`normalize alan ${opts.bounds.width}x${opts.bounds.height}`);
    }
    return { action: "click", summary: `Tıkla sol (${step.x}, ${step.y})`, detail: parts.join(" · "), risk };
  }
  if (step.action === "type") {
    return { action: "type", summary: `Yaz (${step.text.length} karakter)`, detail: `Yazılacak metin:\n${step.text}`, risk };
  }
  if (step.action === "scroll") {
    const dir = step.dy > 0 ? "aşağı" : "yukarı";
    return { action: "scroll", summary: `Kaydır ${dir} (${Math.abs(step.dy)} px)`, detail: `Kaydırma: ${step.dy} px (${dir})`, risk };
  }
  return { action: "info", summary: "Adım yok", detail: "Bu adım kullanıcı onayı gerektirmez", risk };
}

export type ApproveOpts = {
  bounds?: Bounds;
  scale?: number;
  session?: string | null;
  signal?: AbortSignal;
};

/**
 * Vision döngüsü için onay kancası. Her adımda pending kart açar ve kararı bekler.
 * `force: true` — accept_all modunda bile kart zorunlu (model kaynaklı girdi mod ayarına bakmaz).
 * Dönüş: onay/otomatik → true; red / zaman aşımı / iptal → false.
 */
export function pendingApproval(sec: Security, opts: ApproveOpts = {}) {
  return async (step: VisionStep): Promise<boolean> => {
    const card = describeStep(step, opts);
    const decision = await sec.request({
      action: card.action,
      summary: card.summary,
      detail: card.detail,
      session: opts.session ?? null,
      signal: opts.signal,
      risk: card.risk,
      force: true,
    });
    return isAllowed(decision);
  };
}
