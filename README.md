
<img width="2688" height="1512" alt="Gemini_Generated_Image_f3088ce3d85ef7fe" src="https://github.com/user-attachments/assets/a8f29ac3-5922-40b1-9bf8-d7cb14b5e148" />



# Yaren Linux Dive

Local, offline-first desktop AI agent for Linux built with **Bun**, **TypeScript**, **React**, and **Electron** — featuring voice wake-word detection, sandboxed execution, MCP stdio integration, and optional keyless web/weather actions.

![Status](https://img.shields.io/badge/status-active-2ea44f)
![Platform](https://img.shields.io/badge/platform-Linux%20(Wayland%20%7C%20X11)-blue)
![Runtime](https://img.shields.io/badge/runtime-Bun%201.4%2B-000000)
![License](https://img.shields.io/badge/license-MIT-lightgrey)

---

## Overview

Yaren Linux Dive runs a local daemon (`127.0.0.1:4096`) paired with a minimalist desktop/web UI. By default, command execution and local MCP servers run inside a network-isolated **Bubblewrap (`bwrap`)** sandbox with sensitive directories (`~/.config`, `~/.ssh`, `~/.gnupg`, `.env`) masked.

When live information is needed, the daemon provides lightweight, API-key-free **`weather`** and **`web_search`** actions routed directly outside the sandbox so the agent never falls back to blocked `curl` calls.

---

## Key Features

- **Offline-first Local Daemon** — Lightweight Bun/TypeScript backend serving SSE events, terminal sessions, session state, and agent actions on `127.0.0.1:4096`.
- **Sandboxed Execution & Security** — Command execution and stdio MCP servers run inside `bwrap` without network access and with sensitive user paths masked.
- **Explicit Approval Flow** — File writes are presented as reviewable diffs (`Accept` / `Reject`) before touching disk; mutating actions pass through permission cards.
- **Voice Pipeline** — Local wake-word detection (`openWakeWord` / ONNX Runtime) and PipeWire audio integration (`pw-record`).
- **Keyless Live Info Actions**
  - `weather` — Current conditions via `wttr.in` (no API key required).
  - `web_search` — Live search snippets via DuckDuckGo HTML (no API key required).
- **Multi-Provider & Local Model Support** — Compatible with local models (Ollama, LM Studio, etc.) and cloud providers through a unified provider layer.

---

## Architecture

```text
packages/
├── daemon/     # Bun/TS backend (agent loop, actions, web.ts, sandbox, MCP, voice)
├── ui/         # React + Vite web interface
├── desktop/    # Electron desktop shell
└── tts/        # Speech / language utilities (TR Piper + EN Chotu)
```

---

## Development

```bash
bun install
bun run doctor       # Check local environment & dependencies (read-only)
bun run dev          # Build UI and launch desktop shell + daemon
bun run daemon       # Run daemon standalone on 127.0.0.1:4096
bun run typecheck    # TypeScript check for daemon and UI
bun run test         # Run unit & integration test suite (isolated temp data dir)
```
