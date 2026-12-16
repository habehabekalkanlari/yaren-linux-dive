/** Ayarlar sekmeleri (Cloudglide README birebir: Agent, General, Permissions, Memory). */
export type SettingsTab = "agent" | "general" | "permissions" | "memory";
export const SETTINGS_TABS: { id: SettingsTab; label: string }[] = [
  { id: "agent", label: "Agent" },
  { id: "general", label: "General" },
  { id: "permissions", label: "Permissions" },
  { id: "memory", label: "Memory" },
];

export type Caps = {
  brain?: { ok: boolean; label?: string; address?: string; error?: string };
  ear?: { ok: boolean; model?: string | null; reason?: string };
  screen?: { ok: boolean; source?: string };
  microphone?: { ok: boolean; reason?: string };
  accessibility?: { ok: boolean; reason?: string };
  sttAvailable?: boolean;
};

export type OnboardingInfo = {
  flow: "A" | "B";
  oneClickApprove: boolean;
  steps: string[];
  step: string;
  stepOnOpen: string;
  permissions: { id: string; label: string }[];
  decisions: string[];
  status: string;
  completed: boolean;
  canComplete: boolean;
  capabilities: Caps;
};
