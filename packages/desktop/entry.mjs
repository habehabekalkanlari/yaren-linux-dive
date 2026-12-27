// Yaren Linux Dive — Electron giriş noktası.
// Daemon'u (Bun) başlatır; Workspace penceresi + Dive HUD (quake) + tray.
import { app, BrowserWindow, ipcMain } from "electron";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DAEMON, DAEMON_PORT, TOKEN_PATH, daemonFetch, ensureDaemon, hardenContents, lockNetwork } from "./daemon-boot.mjs";
import { QuakeHud } from "./quake-mode.mjs";
import { onHudHide, onHudShow } from "./hud-policy.mjs";
import { createTray } from "./tray.mjs";
import { installDesktopLog } from "./log.mjs";
import { watchDaemonEvents } from "./daemon-events.mjs";
import { IslandController } from "./island.mjs";
import { GuideOverlay } from "./guide-overlay.mjs";
import { createHyprHotkey } from "./hypr-hotkey.mjs";

// Masaüstü logları daemon ile aynı dosyaya: ~/.local/share/yaren-linux-dive/logs/yaren.log
installDesktopLog("desktop");

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.YAREN_ROOT || join(HERE, "..", "..");
const APP_ID = "io.yaren.LinuxDive";

app.setName("Yaren Linux Dive");
app.setDesktopName(`${APP_ID}.desktop`); // Wayland app_id + portal kimliği (GlobalShortcuts)

// Düşük RAM (7.6GB): gereksiz Chromium servisleri kapalı, V8 yığını sınırlı.
app.commandLine.appendSwitch("renderer-process-limit", "2");
app.commandLine.appendSwitch("disable-features", "Translate,MediaRouter,OptimizationHints,AutofillServerCommunication,SpareRendererForSitePerProcess");
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-component-update");
app.commandLine.appendSwitch("disable-domain-reliability");
app.commandLine.appendSwitch("js-flags", "--max-old-space-size=256");
// Electron/Chromium erişilebilirlik ağacı (AT-SPI) yalnızca bu bayrakla tam derinlikte açılır.
// Yaren pencerelerini (Workspace/HUD/Ada) Guide modunun görebilmesi için gerekli.
app.commandLine.appendSwitch("force-renderer-accessibility");
// Chromium, oturumun erişilebilirlik durumu (org.a11y.Status.IsEnabled) kapalıyken AT-SPI'ye
// kendini kaydetmez; bayrak tek başına yetmez. Açılışta aç ki Yaren'in kendi düğmeleri ağaca çıksın.
try {
  execFileSync(
    "gdbus",
    [
      "call",
      "--session",
      "--dest",
      "org.a11y.Bus",
      "--object-path",
      "/org/a11y/bus",
      "--method",
      "org.freedesktop.DBus.Properties.Set",
      "org.a11y.Status",
      "IsEnabled",
      "<true>",
    ],
    { stdio: "ignore", timeout: 1500 },
  );
} catch { /* a11y servisi yoksa/başarısızsa devam edilir */ }
// GPU süreci bu donanımda SIGILL ile çöküyor ve RAM yiyor → varsayılan yazılım çizimi. YAREN_GPU=1 ile aç.
if (process.env.YAREN_GPU !== "1") app.disableHardwareAcceleration();

const toggleHudArg = process.argv.includes("--toggle-hud");
if (!app.requestSingleInstanceLock({ toggleHud: toggleHudArg })) {
  app.quit(); // ikinci örnek: istek ana sürece iletildi (KDE özel kısayolu yedeği)
  process.exit(0);
}

let daemonChild = null;
let main = null;
let hud = null;
let trayApi = null;
let island = null;
let guideOverlay = null;
let hyprHotkey = null;
let stopEventWatch = null;
let hotkey = "Super+Y"; // Alt+Space KRunner, Super+Space Omarchy menüsü ile çakışır
let quitting = false;
const preload = join(HERE, "preload.cjs");

function createMain() {
  main = new BrowserWindow({
    width: 1500,
    height: 920,
    minWidth: 960,
    minHeight: 600,
    show: true, // ready-to-show Wayland + yazılım çiziminde güvenilir değil; zemin rengi flaşı önler
    backgroundColor: "#202020",
    title: "Yaren Linux Dive",
    autoHideMenuBar: true,
    icon: join(HERE, "assets/icon.png"),
    webPreferences: { preload, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  main.setMenu(null);
  main.loadURL(`${DAEMON}/`);
  main.webContents.on("did-fail-load", (_e, code, desc, url) => console.error(`[desktop] yüklenemedi ${url}: ${code} ${desc}`));
  main.webContents.on("render-process-gone", (_e, d) => console.error(`[desktop] renderer çöktü: ${d.reason}`));
  main.on("close", (e) => {
    if (quitting) return;
    e.preventDefault(); // tray'e küçül; oturumlar daemon'da sürer
    main.hide();
  });
  hardenContents(main.webContents);
}

function showWorkspace() {
  mainHiddenByHud = false;
  try {
    hud?.hide({ restore: false });
  } catch (e) {
    console.error(`[desktop] showWorkspace hud.hide: ${e?.message ?? e}`);
  }
  try {
    if (!main || main.isDestroyed()) createMain();
    if (main.isMinimized()) main.restore();
    main.show();
    main.focus();
    // 3 sn güvenlik ağı: pencere hâlâ görünmüyorsa tekrar göster (geçişte kilitlenme olmasın)
    setTimeout(() => {
      try {
        if (main && !main.isDestroyed() && !main.isVisible()) main.showInactive();
      } catch { /* pencere kapatılmış olabilir */ }
    }, 3000);
  } catch (e) {
    console.error(`[desktop] showWorkspace: ${e?.message ?? e}`);
  }
}

// HUD açıkken ana pencere arkada kalmaz: gizlenir (tray'de yaşar).
// HUD kapanınca yalnızca kullanıcı o an Workspace'teyse geri gelir; başka uygulamadaysa
// Workspace'i onun üstüne fırlatmayız (tray → Göster / Workspace'e Geç ile açılır).
let mainHiddenByHud = false;
function hideMainForHud() {
  const alive = main && !main.isDestroyed();
  const d = onHudShow(alive ? { visible: main.isVisible(), focused: main.isFocused(), minimized: main.isMinimized() } : null);
  mainHiddenByHud = d.restoreLater;
  if (d.hideMain) main.hide();
}
function restoreMainAfterHud() {
  const d = onHudHide(mainHiddenByHud, "toggle");
  mainHiddenByHud = false;
  if (d.showMain && main && !main.isDestroyed()) {
    main.show();
    main.focus();
  }
}

function sendHotkeyStatus(s) {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send("yaren:hotkey-status", s);
  console.log(`[desktop] kısayol ${s.accel}: ${s.ok ? "tamam" : "BAŞARISIZ"} (${s.via})`);
  if (!s.ok) console.warn("[desktop] Yedek: Sistem Ayarları → Klavye → Kısayollar → Yeni → Komut: yaren-linux-dive --toggle-hud");
}

function failWindow(msg) {
  const w = new BrowserWindow({ width: 560, height: 220, backgroundColor: "#202020", title: "Yaren — daemon yok" });
  const html = `<body style="background:#202020;color:#ebebeb;font:14px sans-serif;padding:24px">Daemon 127.0.0.1:4096 başlatılamadı: ${msg}<br><br><code style="color:#9a9a9a">bun packages/daemon/src/server.ts</code></body>`;
  w.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
}

app.on("second-instance", (_e, argv, _cwd, data) => {
  if (data?.toggleHud || argv.includes("--toggle-hud")) hud?.toggle();
  else showWorkspace();
});

app.whenReady().then(async () => {
  lockNetwork();
  const d = await ensureDaemon(ROOT);
  daemonChild = d.child;
  if (!d.ok) return failWindow(d.error ?? "bilinmeyen");
  let s = {};
  try {
    s = await (await daemonFetch("/settings")).json();
    if (s.hotkey) hotkey = s.hotkey;
  } catch { /* ayarlar okunamazsa varsayılan kısayol kullanılır */ }

  createMain();
  // HUD penceresi ilk kısayolda tembel oluşturulur (~100MB RAM tasarrufu)
  hud = new QuakeHud({
    url: `${DAEMON}/`,
    preload,
    onStatus: sendHotkeyStatus,
    onCreate: (w) => hardenContents(w.webContents),
    onShow: hideMainForHud,
    onHide: restoreMainAfterHud,
  });
  // Ada (Floating Island): Composer'ı Super+Y açar (Super+Space Omarchy menüsüyle çakışır).
  island = new IslandController({
    url: `${DAEMON}/`,
    preload,
    initial: s.island,
    onCreate: (w) => hardenContents(w.webContents),
  });
  hud.register(hotkey, () => island?.toggleComposer());
  // Hyprland'de GlobalShortcuts portalı bind oluşturmaz; hyprctl yedek bind'ı daemon üzerinden Ada toggle tetikler.
  hyprHotkey = createHyprHotkey({ port: DAEMON_PORT, tokenPath: TOKEN_PATH });
  if (hyprHotkey.available()) {
    const r = hyprHotkey.register(hotkey);
    sendHotkeyStatus({ accel: hotkey, ok: r.ok, via: r.via });
  }
  island.show(); // ada açılışta bottomCenter'da (varsayılan preset)
  // Guide overlay ayrı, şeffaf, click-through pencere (Ada'dan bağımsız; KWin ada kuralına dokunmaz).
  guideOverlay = new GuideOverlay();
  // İzin beklenirken ada sürüklenemez (daemon /events akışı).
  stopEventWatch = watchDaemonEvents((ev, data) => {
    if (ev === "permission") island?.setPendingConfirmation(true);
    if (ev === "permission_resolved") island?.setPendingConfirmation(false);
    if (ev === "hello") island?.setPendingConfirmation(Array.isArray(data?.pending) && data.pending.length > 0);
    if (ev === "island:toggle") island?.toggleComposer();
    if (ev === "guide") {
      if (data?.found && !data?.tooBroad && !data?.noCoords) guideOverlay?.show(data);
      else guideOverlay?.hide(data?.tooBroad ? "çok geniş" : data?.noCoords ? "koordinat yok" : "bulunamadı");
    }
  });
  trayApi = createTray({
    assets: join(HERE, "assets"),
    onShow: showWorkspace,
    onHud: () => hud.show(),
    onQuit: () => app.quit(),
    hotkey: () => hotkey,
  });
  if (toggleHudArg) hud.show();
});

ipcMain.on("yaren:show-workspace", showWorkspace);
ipcMain.on("yaren:hide-hud", () => hud?.hide());
ipcMain.on("yaren:set-hotkey", (_e, accel) => {
  hotkey = String(accel);
  hud?.register(hotkey, () => island?.toggleComposer());
  if (hyprHotkey?.available()) {
    const r = hyprHotkey.register(hotkey);
    sendHotkeyStatus({ accel: hotkey, ok: r.ok, via: r.via });
  }
  trayApi?.refresh();
});

/* ---- Ada (Floating Island): renderer → ana süreç dar köprüsü ---- */
ipcMain.on("yaren:island-composer", (_e, open) => {
  if (open) {
    island?.show();
    island?.setExpanded(true);
  } else island?.setExpanded(false);
});
ipcMain.on("yaren:island-open-settings", () => {
  island?.show();
  island?.setExpanded(true);
});
ipcMain.on("yaren:island-keep-visible", () => island?.keepVisible());
ipcMain.on("yaren:island-drag-start", (_e, localY) => island?.startDrag(Number(localY)));
ipcMain.on("yaren:island-drag-move", (_e, p) => island?.dragTo(Number(p?.x), Number(p?.y), Number(p?.dx), Number(p?.dy)));
ipcMain.on("yaren:island-drag-end", () => island?.endDrag());
ipcMain.on("yaren:island-drag-cancel", () => island?.cancelDrag());
ipcMain.on("yaren:island-preset", (_e, preset) => island?.applyPreset(String(preset)));
ipcMain.on("yaren:island-bounds", (e) => {
  try {
    island?.flushRule();
    e.sender.send("yaren:island-bounds", island?.bounds() ?? null);
  } catch (e) { console.error(`[desktop] ada sınırları gönderilemedi: ${e?.message ?? e}`); }
});

app.on("window-all-closed", () => {}); // tray'de yaşar
app.on("before-quit", () => {
  quitting = true;
  hyprHotkey?.unregister();
  stopEventWatch?.();
  guideOverlay?.destroy();
  island?.destroy();
  hud?.destroy();
  daemonChild?.kill("SIGTERM"); // sadece kendi başlattığımız daemon
});
