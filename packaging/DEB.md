# .deb notu (Debian / Ubuntu / KDE neon)

Resmî .deb henüz üretilmiyor. Elle kurulum aynı dizin düzenini kullanır:

```sh
sudo apt install git zsh bubblewrap ydotool python3-gi xdg-desktop-portal xdg-desktop-portal-kde ffmpeg
curl -fsSL https://bun.sh/install | bash     # tek seferlik; ya da bun .deb paketi
# Electron: dağıtım paketi yoksa repodaki node_modules/electron kullanılır (bun install)

bun install && bun run build:ui && bun run icon
sudo mkdir -p /usr/lib/yaren-linux-dive
sudo cp -r package.json bun.lock packages node_modules /usr/lib/yaren-linux-dive/
sudo install -Dm644 packaging/io.yaren.LinuxDive.desktop /usr/share/applications/
sudo install -Dm644 packages/desktop/assets/icon.png /usr/share/icons/hicolor/64x64/apps/io.yaren.LinuxDive.png
```

`/usr/bin/yaren-linux-dive` başlatıcısı PKGBUILD içindeki betikle aynıdır; `electron` yerine
`/usr/lib/yaren-linux-dive/node_modules/.bin/electron` kullan.

Paket için `fpm` önerilir:
`fpm -s dir -t deb -n yaren-linux-dive -v 0.1.0 -d bubblewrap -d ydotool -d python3-gi /usr/lib/yaren-linux-dive=/usr/lib/`

Ubuntu 26.04 (GNOME 50) notu: GlobalShortcuts portalı `.desktop` kimliği eşleşmezse bind'ı reddeder;
`io.yaren.LinuxDive.desktop` kurulu olmalı.
