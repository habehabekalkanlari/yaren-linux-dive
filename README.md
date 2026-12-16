
<img width="1873" height="1216" alt="Screenshot_20261215_174713" src="https://github.com/user-attachments/assets/f9ef8e6e-ebda-40b3-9fce-ee806edde538" />


# Yaren Linux Dive

Yerel, offline-first Linux masaüstü AI ajanı.
CachyOS + KDE Plasma (Wayland) için.

**Bulut yok. Hesap yok. Mobil yok. Relay yok. Senkron yok.**

## Ne Yapar?

Yaren masaüstünü senin gibi kullanır:
- Ekranı görür
- Hedefi bulur
- Önce planı gösterir
- İzin verirsen tıklar, yazar

Fare ortaya gitsin dersin, önce "şuraya gideceğim" der, sonra izin isterse yapar.
İzinsiz tıklama yok.

## Model Bağlantısı - Sen Nasıl İstersen

Yaren seni tek bir modele zorlamaz. Hangisini istersen ona bağlanırsın:

- **Ollama** - `127.0.0.1:11434`
- **LM Studio** - `127.0.0.1:1234`
- **llama-server** - `127.0.0.1:8080`
- **Özel OpenAI-compatible** - Kendi Base URL + API Key + Model adını yazarsın
  (Örnek: CoArena, OpenRouter, DeepSeek, vs.)

Ayarlar > Model'den seçersin, seçtiğin çalışır.
API Key `.env`'de durur, log'a ve git'e düşmez.

Yerel modellerde trafik yalnızca `127.0.0.1` üzerindendir.

## Sesli Komut (yerel kulak)

Konuşurken metne döken **Yaren'in yerel kulağı**: Earlybird-29M (Moonshine streaming, MIT) bu makinede koşar; ses dışarı çıkmaz.

Kurulum (bir kez):

```bash
bash packages/daemon/src/voice/setup-venv.sh   # ~/.local/share/yaren-linux-dive/voice/venv + model dosyaları
```

- Composer'daki mikrofon düğmesine bas: daemon mikrofonu açar (`parec`/`arecord`, 16 kHz mono), metin konuşurken kutuya akar
  (SSE `POST /voice/ear/stream`; 80 ms'lik adımlar, "Yaren," uyandırma kelimesi atılır). **Bitir** → `POST /voice/ear/stop`,
  kalan ses çözülür ve `final` metin kutuya yazılır; Enter ile görev olur.
- Kulak yoksa eski yol: kayıt tarayıcıda (mikrofon izni), çeviri yerel `whisper.cpp` ile (`POST /voice/transcribe`).
- Model / venv / mikrofon yoksa açıkça söylenir; metin uydurulmaz. Durum: `GET /voice/status` (`ear` alanı) veya Ayarlar.

## Ses (Piper TTS)

Yaren'in tek ses motoru **Piper TTS**'tir (`piper-tts`); eSpeak KULLANILMAZ, fallback YOKTUR.
Model: `~/.local/share/piper-voices/tr_TR-dfki-medium.onnx` (`YAREN_PIPER_MODEL` ile değişir).

- Sohbet cevabı bitince otomatik okunur (`YAREN_TTS=0` kapatır); cevap cümlelere bölünür, tek kuyruktan sırayla
  sentezlenir + oynatılır (`paplay`/`pw-play`/`aplay`), cümle arası 250 ms.
- Yeni cevap gelince önceki ses iptal edilir (üst üste bindirme yok).
- Model/komut/oynatıcı yoksa açık hata döner (`eSpeak'e düşülmez`); durum: `GET /tts/status`.
- Workspace'te boş sohbetin ortasındaki Yaren logosuna tıkla: "Merhaba abi" sesli + 3 sn baloncuk (`POST /tts/say`).
- Ada göstergesi (`idle` / `listen` / `voice`) `GET /presence/status` ve SSE `presence` + `tts:*` olaylarıyla güncellenir.

## İki Mod

### 1. Workspace Mode
Sol: Proje / Worktree ağacı
Orta: Ajan sohbeti + plan + adımlar
Sağ: Git Diff / Zsh Terminal / Local MCP

### 2. Dive HUD Mode - `Super+Space`
Yarı saydam yüzen kapsül.
- Son görev
- Durdur
- 3 son adım
- Workspace'e Geç

`Esc` durdurur, bir daha `Esc` HUD'ı kapatır.

## Güvenlik

- Canlı fare / tıklama / yazma varsayılan KAPALI
- Her tıklama / yazma öncesi izin kartı çıkar
- Reddedersen işlem çalışmaz, `audit.log`'a düşer
- `~/.config`, `~/.ssh`, `~/.gnupg`, `.env` varsayılan DENY

## Çalıştır

```bash
bun install

bun run dev
=======
bun run dev          # UI'yı derler, Electron'u açar; Electron daemon'u (Bun) kendisi başlatır
```

Model: **Ayarlar (sol alt ⚙) > Model**'den tek sağlayıcı seç — seçilen çalışır, diğerleri kapalı kalır (yedeğe geçilmez):

| Sağlayıcı | Adres |
|---|---|
| Ollama | 127.0.0.1:11434 (`ollama serve && ollama pull qwen3:4b`) |
| LM Studio | 127.0.0.1:1234 |
| llama-server | 127.0.0.1:8080 |
| Özel (OpenAI-uyumlu) | Kendi Base URL + API Key + Model adın (OpenRouter `https://openrouter.ai/api/v1`, DeepSeek `https://api.deepseek.com/v1`, CoArena…) |

**Bağlantıyı Test Et** gerçek bir istek atar; bağlanamazsa sunucunun verdiği hatayı aynen gösterir.
Seçili sağlayıcıya ulaşılamazsa UI **"Model yok"** der ve hatayı gösterir — cevap uydurmaz.

⚠ Özel sağlayıcı uzak bir adresse sohbet mesajların, `@dosya` içerikleri ve hedef bu makineden çıkar.
Uzak adres `https` olmak zorunda. Ekran görüntüleri varsayılan **gönderilmez** (Ayarlar'dan açılabilir).
API anahtarı `~/.local/share/yaren-linux-dive/.env` (izin 600) içinde durur — repo dışında; log'a, audit'e, DB'ye, git'e yazılmaz.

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
  voice.ts / voice-ear.ts       Sesli komut: whisper.cpp (kayıt) + Earlybird canlı kulak (mikrofon → worker → SSE)
  voice/                        earlybird.py + earlybird_worker.py + model/ (MIT; venv kurulumu setup-venv.sh)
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
`GET /voice/status` · `POST /voice/transcribe` · `POST /voice/ear/stream` (SSE canlı metin) · `POST /voice/ear/stop` ·
`GET /tts/status` · `POST /tts/say` · `POST /tts/stop` · `GET /presence/status` ·
`POST /terminal/create` + `WS /terminal/:id` · `GET /git/status` · `GET /mcp/tools` ·
`GET /agent/tasks` · `POST /agent/tasks` (dry-run plan) · `GET /agent/tasks/:id` ·
`POST /agent/tasks/:id/confirm` · `POST /agent/tasks/:id/pause` · `POST /agent/tasks/:id/resume` · `POST /agent/tasks/:id/cancel` ·
`GET /agent/briefing`
Ek: `/sessions`, `/permissions`, `/mode`, `/live`, `/models`, `/events` (SSE), `/audit`, `/settings`, `/window/active`.

### Ajan görev çekirdeği (FAZ A)

`packages/daemon/src/agent.ts` içinde %100 yerel görev modeli (`AgentTask` / `AgentStep`). Durumlar:
`plan | waiting_confirm | running | paused | done | failed | cancelled`. Adımlar yalnızca
`read | search | write_draft | open | plan_only` — gönderme/silme/takvim değiştirme gibi kritik eylem yok.
`POST /agent/tasks` sadece dry-run planı üretir (yan etki yok); kullanıcı `confirm` demeden hiçbir adım çalışmaz.
`read`/`search`/`write_draft` worktree içinde ve varsayılan DENY yolları kapalıdır; `write_draft` yalnızca
`.yaren-drafts/` altına yeni dosya yazar (üzerine yazmaz). `open` adımı ilk onayda `needs_confirm` +
`waiting_confirm` olur ve ikinci onay ister. Değişiklikler `/events` üzerinden `agent:task` SSE olayıyla yayınlanır.
Not: görevler şimdilik bellekte tutulur (daemon yeniden başlayınca silinir).

### Sabah brifingi (FAZ B) + Ada activity (FAZ C)

`packages/daemon/src/briefing.ts` — açılışta veya 08:00'de günde en fazla bir kez çalışır; bugünün görevleri,
yarım kalanlar ve onay bekleyenlerden en fazla 5 kısa madde üretir (`GET /agent/briefing`, boşken de çalışır).
Proaktif mesaj (`briefing` SSE olayı) günde en fazla 3'tür; `lastRunDate` ve sayaç `DATA_DIR/briefing.json`'da tutulur.
Ada'da (`Island.tsx`) `agent:task` SSE olayıyla güncellenen küçük durum satırı: "Plan hazır, onayın bekleniyor",
"Çalışıyor: Adım X/Y", "Bitti", "Durduruldu" (`ui/src/agentActivity.ts`). Aktif görev varken "dur" yazılınca
veya Durdur'a basılınca `POST /agent/tasks/:id/pause` çağrılır.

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

- **Ada konumu (KDE Wayland):** Wayland istemcileri pencere konumunu kendisi seçemez; Electron `setPosition` etkisizdir
  (ölçüm: pencere ortalanıyor, `getBounds()` x/y 0,0). Konum KWin pencere kuralıyla verilir (`~/.config/kwinrulesrc` →
  `[yaren-island]`, `positionrule=2` Force; diğer kurallar korunur, KWin'e `reconfigure` çağrılır).
  `YAREN_KWIN_RULE=0` kapatır, `YAREN_KWIN_RULE=1` zorlar.

- Yerel kulak (Earlybird-29M) CPU'da çalışır: Python ortamı ~1.2 GB (torch CPU); ilk model yüklemesi bu makinede
  ~30 sn sürer (oturum sonrası arka planda ısıtılır, `POST /voice/ear/prewarm`; `YAREN_VOICE_PREWARM=0` kapatır).
  80 ms'lik adımlar gerçek zamana yakındır ama uzun konuşmada gecikme birikir; kısa komutlarda ~0.5-1.5 sn.
- Aktif pencere yalnızca KWin'de okunur (betik + journal). wlroots/GNOME'da "Pencere okunamadı" der.
- Portal ekran görüntüsü KDE'de ~4–5 sn sürer (spectacle de benzer); bu hız KDE tarafındadır.
- Fare koordinatları KDE ölçeğine göre çevrilir (2880×1620 @1.25 → 2304×1296 mantıksal).
- Context sayacı sağlayıcı usage dönmezse tahminidir (`~` işaretli).

## Ada (Floating Island) — Cloudglide tasarımı birebir

Yüzen ada, composer ve ayarlar tek pencerede morph eder (`?mode=island`); kompozisyon KWin konum kuralıyla yerleşir.

- **Ölçüler (birebir):** panel 568 genişlik; çökmüş 216 / genişlemiş 368; görünür hap 240×40 (üstte 90 / altta 86 şeffaf pay);
  edgePadding 10, bottomMargin 22, topMargin 10; merkez snap 18, dikey snap 14; sürükleme eşiği 5.0; genişlemişte
  yalnız üst 62 şerit sürükler; onay beklerken sürükleme yok; Esc başlangıç konumuna döner; üst kenar eşiği 96.
- **Konum:** varsayılan `bottomCenter`; KWin kuralı `[yaren-island]` (title "Yaren Ada", `positionrule=2` Force).
  `Super+Space` ada composer'ını açar; sağ tık → Ayarlar; sürükle-bırak + manyetik merkez snap.
- **Presence (7 çizgi):** koordinatlar `(5,29,42)…(81,61,16)`, tilt 22°, sessiz uzunluklar `[5,7.5,11,14,11,7.5,5]`;
  Idle / Listen / Voice durumları; Dusk / Mist / Graphite paletleri (varsayılan Graphite); cam yüzey
  `rgba(32,32,32,.72)` + kenarlık gradyanı `white .36→.12→.21` (0.75), uyanık değilken 0.68.
- **Composer:** genişlik 504, font 17, yükseklik 30–126; `Return` gönder, `Shift+Return` yeni satır, `Esc` kapat;
  otomatik tırnak/tire/değiştirme kapalı; ekran okuyucu etiketi "Message Yaren".
- **Ayarlar:** 4 sekme — `Agent` (Yerel Brain 127.0.0.1:8080, Bağlantıyı Test Et, Hızlı/Planlama, Bağlantıyı Kaldır),
  `General` (Ada konumu, Başlangıçta çalıştır, Şeffaflık, Hareketi azalt, Tray'de göster), `Permissions`
  (Ekran Kaydı, Erişilebilirlik (AT-SPI), Mikrofon + 3 ayrı karar), `Memory` (görevler, notlar, geçmiş, FTS arama).
- **Onboarding:** Agent (0) → Permissions (1) → Voice (2); STT hazır olmadan tamamlanamaz; durum yazısında sır gösterilmez.
- **Hafıza:** `DATA_DIR/memory.sqlite3` (WAL + FTS5); `tasks`, `note_files`, `history_entries`, `note_search`;
  gizli bilgi filtresi (`sk-`, `ghp_`, `AIza`, PRIVATE KEY, JWT) → `secretRejected`.
- **Güvenlik/onay:** `safe / reversible / consequential / forbidden`; rutin gönderi yetkisi 7 koşulun hepsi;
  onay yanıtı `approve / deny / ambiguous / newInstruction` (EN+ES+TR); tutulan girdi defteri.
- **Ses zamanlaması/speculation:** 10 ms / 16 kHz / 120 / 300 / 420 / 560 ms / 25 sn / 950 ms / 200 ms / 60 sn;
  speculation yalnız hazırlık yapar (tıklamaz, yazmaz, açmaz); `YAREN_SPECULATIVE_PREWARM=0` kapatır.
  Earlybird-29M kalır; yeni STT modeli eklenmedi.
- **Çizim (SpatialInk):** renk #F7D96E (geçersizse), süre formülleri (kutu/halka `min(0.78, 0.34+(w+h)/950)` vb.),
  ok başı 0.15 sn, cevap kartı `min(354)`, aktivite `min(248)×min(76)`, okuma süresi `3.8 sn` / `2.4+karakter/14` (5–18 sn),
  yerleşim cezaları ada `1e9`, diğer kutu `1000+alan`.
 (Model baglantisi: kullanici nasil isterse oyle - Ollama / LM Studio / llama-server / Ozel OpenAI-uyumlu)
