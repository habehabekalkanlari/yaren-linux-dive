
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
