/** Tek tip ince çizgi ikonlar (currentColor). Renk vermez — renk token'lardan gelir. */
type P = { size?: number; className?: string };
const base = (size = 16, className = "") => ({
  width: size,
  height: size,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  className,
  "aria-hidden": true,
});

export const IconShield = ({ size, className }: P) => (
  <svg {...base(size, className)}><path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6l7-3z" /></svg>
);
export const IconPlus = ({ size, className }: P) => (
  <svg {...base(size, className)}><path d="M12 5v14M5 12h14" /></svg>
);
export const IconSend = ({ size, className }: P) => (
  <svg {...base(size, className)}><path d="M5 12h14M13 6l6 6-6 6" /></svg>
);
export const IconStop = ({ size, className }: P) => (
  <svg {...base(size, className)}><rect x="6" y="6" width="12" height="12" rx="2" /></svg>
);
export const IconChat = ({ size, className }: P) => (
  <svg {...base(size, className)}><path d="M5 5h14v10H9l-4 4V5z" /></svg>
);
export const IconPin = ({ size, className }: P) => (
  <svg {...base(size, className)}><path d="M9 4h6l-1 6 3 3H7l3-3-1-6zM12 13v7" /></svg>
);
export const IconFolder = ({ size, className }: P) => (
  <svg {...base(size, className)}><path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" /></svg>
);
export const IconBranch = ({ size, className }: P) => (
  <svg {...base(size, className)}><circle cx="6" cy="6" r="2" /><circle cx="6" cy="18" r="2" /><circle cx="18" cy="8" r="2" /><path d="M6 8v8M18 10c0 4-6 3-12 6" /></svg>
);
export const IconBolt = ({ size, className }: P) => (
  <svg {...base(size, className)}><path d="M13 3L5 14h6l-1 7 8-11h-6l1-7z" /></svg>
);
export const IconScreen = ({ size, className }: P) => (
  <svg {...base(size, className)}><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></svg>
);
export const IconX = ({ size, className }: P) => (
  <svg {...base(size, className)}><path d="M6 6l12 12M18 6L6 18" /></svg>
);
export const IconPanel = ({ size, className }: P) => (
  <svg {...base(size, className)}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M15 4v16" /></svg>
);
export const IconCapsule = ({ size, className }: P) => (
  <svg {...base(size, className)}><rect x="3" y="8" width="18" height="8" rx="4" /></svg>
);
export const IconGear = ({ size, className }: P) => (
  <svg {...base(size, className)}><circle cx="12" cy="12" r="3" /><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1" /></svg>
);
export const IconCheck = ({ size, className }: P) => (
  <svg {...base(size, className)}><path d="M5 12l5 5 9-10" /></svg>
);
export const IconMic = ({ size, className }: P) => (
  <svg {...base(size, className)}><rect x="9" y="3" width="6" height="12" rx="3" /><path d="M5 11a7 7 0 0014 0M12 18v3" /></svg>
);
export const IconSplit = ({ size, className }: P) => (
  <svg {...base(size, className)}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M12 4v16" /></svg>
);
export const IconClock = ({ size, className }: P) => (
  <svg {...base(size, className)}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
);
export const IconTrash = ({ size, className }: P) => (
  <svg {...base(size, className)}><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" /></svg>
);
