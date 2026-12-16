
<img width="1877" height="1213" alt="yaren linux dive gorunum" src="https://github.com/user-attachments/assets/72f60cdc-00f2-4f30-b47f-d3530a805c77" />
Yaren Linux Dive
Local-first AI agent for Linux. Plans first, asks for approval, then acts.

No cloud for core voice/screen. No payments. No phone calls. No critical action without approval.

Features
Agent Core (FAZ A)

Task → Plan → Confirm → Run → Done
Dry-run by default for mouse/keyboard
Drafts only under .yaren-drafts/
Morning Briefing (FAZ B)

Once a day, on launch or at 08:00
Max 5 items, max 3 proactive messages
Example: Abi bugün 3 işin var, biri yarım kalmış.
GET /agent/briefing
Island Activity (FAZ C)

Live status under the island pill, no refresh needed
Plan ready / Running: Step X/Y / Done / Paused / Error
Say dur to pause the active task
Local Voice + Screen

Piper TTS (Turkish), local mic
/ekran to look, /hedef to set a target
Finger snap toggles fullscreen (off by default)
Interface

Dark, calm UI: #202020 / #2c2c2c / #ff7b00
No floating mascot. Center logo says Merhaba abi.
Safety
Wayland-first (KDE). No xdotool / xwininfo / GNOME Eval.
Never guesses a click when the button is not found.
Local lab targets only.
Run
bun run typecheck
bun run build:ui
bun run test
Tests
205 pass / 0 fail (37 files, incl. FAZ A/B/C)



  
