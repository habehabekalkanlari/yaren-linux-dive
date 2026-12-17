import type { SkillContext, SkillManifest, SkillResult } from "./types";

const skills = new Map<string, SkillManifest>();

export function registerSkill(manifest: SkillManifest): SkillManifest {
  skills.set(manifest.id, manifest);
  return manifest;
}

export function listSkills(): SkillManifest[] {
  return [...skills.values()];
}

export function getSkill(id: string): SkillManifest | null {
  return skills.get(id) ?? null;
}

/** Türkçe küçük harf + noktalama duyarsız normalizasyon. */
function normalize(s: string): string {
  return s
    .toLocaleLowerCase("tr-TR")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

/** Tetik kalıbına uyan skill'i bulur; en uzun eşleşen kalıp kazanır. */
export function matchSkill(text: string): SkillManifest | null {
  const t = normalize(text);
  if (!t) return null;
  let best: { skill: SkillManifest; len: number } | null = null;
  for (const skill of skills.values()) {
    for (const trigger of skill.triggers) {
      const n = normalize(trigger);
      if (!n) continue;
      if (t.includes(n) && (!best || n.length > best.len)) best = { skill, len: n.length };
    }
  }
  return best?.skill ?? null;
}

function enabledIds(): string[] {
  return (process.env.YAREN_SKILLS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

/** local skill'ler her zaman açık; network/action için YAREN_SKILLS listesi gerekir. */
export function isSkillEnabled(skillOrId: string | SkillManifest): boolean {
  const skill = typeof skillOrId === "string" ? skills.get(skillOrId) : skillOrId;
  const id = typeof skillOrId === "string" ? skillOrId : skillOrId.id;
  const needsEnable = skill ? skill.permissions.some((p) => p === "network" || p === "action") : true;
  if (!needsEnable) return true;
  return enabledIds().includes(id.toLowerCase());
}

/** İzin kapısı: kapalı network/action ve onaysız action çalıştırılmaz. */
export async function runSkill(id: string, ctx: SkillContext): Promise<SkillResult> {
  const skill = skills.get(id);
  if (!skill) throw new Error(`skill bulunamadı: ${id}`);
  const wantsNetwork = skill.permissions.includes("network");
  const wantsAction = skill.permissions.includes("action");
  if (wantsAction && !ctx.approved) throw new Error(`onay gerekli: ${id}`);
  if ((wantsNetwork || wantsAction) && !isSkillEnabled(skill)) {
    if (wantsNetwork) throw new Error(`skill kapalı: ${id} (ağ izni gerekli)`);
    throw new Error(`skill kapalı: ${id}`);
  }
  return skill.run(ctx);
}
