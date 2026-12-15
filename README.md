# Yaren Linux Dive
<img width="1873" height="1216" alt="Screenshot_20261215_174713" src="https://github.com/user-attachments/assets/f9ef8e6e-ebda-40b3-9fce-ee806edde538" />


OpenChamber esinli, %100 yerel, offline-first Linux masaüstü AI ajanı.
Bulut yok. Hesap yok. Senkron yok. Trafik sadece 127.0.0.1:4096

Yerel, offline-first Linux masaüstü AI ajanı. CachyOS + KDE Plasma (Wayland) için.
**Bulut / hesap / mobil / relay / senkron yok.** Trafik yalnızca `127.0.0.1`:
4096 (daemon), 11434 (Ollama), 1234 (LM Studio), 8080 (llama-server).

## Hızlı başlangıç

```sh
bun install
bun run dev          # UI'yı derler, Electron'u açar; Electron daemon'u (Bun) kendisi başlatır
```

Model: `ollama serve` + `ollama pull qwen3:4b` (ya da LM Studio / `llama-server -m qwen-4b.gguf --port 8080`).
Model yoksa UI **"Model yok"** der — cevap uydurmaz.

Fare/klavye için: `systemctl --user enable --now ydotool` (ydotoold ayakta olmalı).

| Komut | İş |
|---|---|
| `bun run dev` | UI build + Electron (Workspace + HUD + tray) |
| `bun run daemon` | Sadece daemon (tarayıcıdan `http://127.0.0.1:4096`) |
| `bun run dev:ui` | Vite dev sunucusu (127.0.0.1:5173, daemon'a proxy) |
| `bun run test` | Kabul + birim testleri (sahte model ve sahte ydotool ile; fare oynamaz) |
| `bun run typecheck` | TypeScript denetimi |

## Yapı

```
packages/daemon/src/server.ts   HTTP + SSE + WS (127.0.0.1:4096)
  models.ts / models_stream.ts  Ollama → LM Studio → llama-server yedek zinciri, AbortController ile Durdur
  desktop.ts                    Ekran: portal → spectacle → grim · Girdi: ydotool · Pencere: KWin betiği
  security.ts / actions.ts      İzin modları, varsayılan DENY, dry-run, izin kartı, audit
  sandbox.ts                    Ajan komutları + MCP: bwrap (ağsız, ~/.config ~/.ssh ~/.gnupg maskeli)
  terminal.ts                   Zsh PTY (Bun yerleşik PTY — node-pty'nin native derlemesi gerekmez)
  git.ts / sessions.ts          Worktree, session.json + diff.patch, SQLite
  mcp.ts                        Yerel stdio MCP host
packages/ui/                    React + Tailwind v4 (yaren-obsidian token'ları)
packages/desktop/               entry.mjs, quake-mode.mjs, tray.mjs (Electron)
packaging/                      PKGBUILD, .desktop, systemd user servisi, DEB.md
```

## API (127.0.0.1:4096)

`GET /health` · `POST /chat/stream` (SSE; bağlantıyı kesmek ya da `POST /chat/stop` akışı durdurur) ·
`POST /screen/capture` · `POST /input/mouse_move` · `POST /input/click` (izin kartı) · `POST /input/type` (izin kartı) ·
`POST /terminal/create` + `WS /terminal/:id` · `GET /git/status` · `GET /mcp/tools`
Ek: `/sessions`, `/permissions`, `/mode`, `/live`, `/models`, `/events` (SSE), `/audit`, `/settings`, `/window/active`.

## Güvenlik modeli

- **Kalkan** (tıkla → döngü): Her sefer sor → Güvenlik Ağı → Hepsini kabul et. Tehlikeli komutlar (sudo, rm -r, curl, git push…) her modda sorulur.
- **Varsayılan DENY**: `~/.config`, `~/.ssh`, `~/.gnupg`, `.env*` — hiçbir mod açamaz; ajan komutları bwrap içinde bu dizinleri boş görür.
- **Canlı mod** varsayılan kapalı (dry-run: sadece plan). Kalkana sağ tık → `CANLI` yazarak açılır; daemon her açılışta kapalı başlar.
- **audit.log**: `~/.local/share/yaren-linux-dive/audit.log` (JSONL: zaman, model, eylem, komut, sonuç, karar). Sırlar maskelenir.
- Daemon yalnızca 127.0.0.1'e bağlanır; yabancı `Origin`/`Host` reddedilir; Electron renderer'ı yalnızca 4096'ya konuşabilir.

## Durum

- SQLite: `~/.local/share/yaren-linux-dive/dive.db` (oturumlar, hedefler/notlar, izin geçmişi)
- Worktree: `~/Yaren-Worktrees/<gorev>/repo` (dal `yaren/<gorev>`), yanında `session.json` + `diff.patch`.
- Uygulama kapanıp açılınca oturum, mesajlar ve diff geri gelir. Askıda kalan izinler reddedilmiş sayılır.

## Kısayol (Super+Space)

Alt+Space KRunner'ındır; varsayılan **Super+Space** (Ayarlar'dan değişir). Wayland'da Electron
`globalShortcut` → `xdg-desktop-portal` GlobalShortcuts kullanır; KDE ilk seferde onay penceresi gösterebilir.
Portal bind'ı reddederse yedek: *Sistem Ayarları → Klavye → Kısayollar → Yeni → Komut*:
`yaren-linux-dive --toggle-hud` (geliştirmede: `bun run --cwd packages/desktop start -- --toggle-hud`).

## Bilinen sınırlar

- Aktif pencere yalnızca KWin'de okunur (betik + journal). wlroots/GNOME'da "Pencere okunamadı" der.
- Portal ekran görüntüsü KDE'de ~4–5 sn sürer (spectacle de benzer); bu hız KDE tarafındadır.
- Fare koordinatları KDE ölçeğine göre çevrilir (2880×1620 @1.25 → 2304×1296 mantıksal).
- Context sayacı sağlayıcı usage dönmezse tahminidir (`~` işaretli).
