export type Permission = "local" | "network" | "action";

export type SkillResult = {
  /** Sohbete düşen tam metin. */
  text: string;
  /** Sesli okunacak kısa hâl (yoksa text okunur). */
  spoken?: string;
};

export type SkillContext = {
  now: Date;
  fetch?: typeof fetch;
  approved?: boolean;
};

export type SkillManifest = {
  id: string;
  name: string;
  role: string;
  /** Türkçe tetik kalıpları (küçük harf, noktalama duyarsız eşleşir). */
  triggers: string[];
  permissions: Permission[];
  hardRules: string[];
  run(ctx: SkillContext): Promise<SkillResult>;
};
