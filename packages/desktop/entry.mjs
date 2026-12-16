// Yaren Linux Dive — Electron giriş noktası.
// Daemon'u (Bun) başlatır; Workspace penceresi + Dive HUD (quake) + tray.
import { app, BrowserWindow, ipcMain } from "electron";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DAEMON, ensureDaemon, hardenContents, lockNetwork } from "./daemon-boot.mjs";
import { QuakeHud } from "./quake-mode.mjs";
import { onHudHide, onHudShow } from "./hud-policy.mjs";
import { createTray } from "./tray.mjs";
import { installDesktopLog } from "./log.mjs";
import { MascotController, watchDaemonEvents } from "./mascot.mjs";
import { IslandController } from "./island.mjs";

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
let mascot = null;
let island = null;
let stopEventWatch = null;
let hotkey = "Super+Space"; // Alt+Space KRunner ile çakışır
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
      } catch {}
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
    s = await (await fetch(`${DAEMON}/settings`)).json();
    if (s.hotkey) hotkey = s.hotkey;
  } catch {}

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
  // Ada (Floating Island): Composer'ı Super+Space açar (Yaren'de var olan kısayol, değişmedi).
  island = new IslandController({
    url: `${DAEMON}/`,
    preload,
    initial: s.island,
    onCreate: (w) => hardenContents(w.webContents),
  });
  hud.register(hotkey, () => island?.toggleComposer());
  // Maskot (FAZ 3): ayarlar açık ve gizli değilse açılışta görünür (96x96, sağ-alt köşe).
  mascot = new MascotController({
    url: `${DAEMON}/`,
    preload,
    initial: s.mascot,
    onCreate: (w) => hardenContents(w.webContents),
  });
  island.show(); // ada açılışta bottomCenter'da (varsayılan preset)
  // Çizim olayı gelince şeffaf çizim katmanını göster; izin beklenirken ada sürüklenemez.
  stopEventWatch = watchDaemonEvents((ev, data) => {
    if (ev === "mascot:draw") mascot?.showDraw();
    if (ev === "permission") island?.setPendingConfirmation(true);
    if (ev === "permission_resolved") island?.setPendingConfirmation(false);
    if (ev === "hello") island?.setPendingConfirmation(Array.isArray(data?.pending) && data.pending.length > 0);
  });
  trayApi = createTray({
    assets: join(HERE, "assets"),
    onShow: showWorkspace,
    onHud: () => hud.show(),
    onQuit: () => app.quit(),
    hotkey: () => hotkey,
    onMascotToggle: () => {
      mascot?.toggle();
      trayApi?.refresh();
    },
    mascotHidden: () => !mascot || mascot.settings.hidden || !mascot.isVisible(),
    onStop: () => {
      mascot?.stop();
      trayApi?.refresh();
    },
  });
  if (s.mascot?.enabled !== false && s.mascot?.hidden !== true) mascot.show();
  if (toggleHudArg) hud.show();
});

ipcMain.on("yaren:show-workspace", showWorkspace);
ipcMain.on("yaren:hide-hud", () => hud?.hide());
ipcMain.on("yaren:set-hotkey", (_e, accel) => {
  hotkey = String(accel);
  hud?.register(hotkey, () => island?.toggleComposer());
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
ipcMain.on("yaren:island-drag-start", (_e, localY) => island?.startDrag(Number(localY)));
ipcMain.on("yaren:island-drag-move", (_e, p) => island?.dragTo(Number(p?.x), Number(p?.y), Number(p?.dx), Number(p?.dy)));
ipcMain.on("yaren:island-drag-end", () => island?.endDrag());
ipcMain.on("yaren:island-drag-cancel", () => island?.cancelDrag());
ipcMain.on("yaren:island-preset", (_e, preset) => island?.applyPreset(String(preset)));
ipcMain.on("yaren:island-bounds", (e) => {
  try {
    island?.flushRule();
    e.sender.send("yaren:island-bounds", island?.bounds() ?? null);
  } catch {}
});

/* ---- Maskot (FAZ 3): renderer → ana süreç dar köprüsü ---- */
ipcMain.on("yaren:mascot-hide", () => {
  mascot?.hide();
  trayApi?.refresh();
});
ipcMain.on("yaren:mascot-show", () => {
  mascot?.show();
  trayApi?.refresh();
});
ipcMain.on("yaren:mascot-menu", () => mascot?.popupMenu());
ipcMain.on("yaren:mascot-move", (_e, p) => mascot?.moveTo(Number(p?.x), Number(p?.y)));
ipcMain.on("yaren:mascot-size", (_e, size) => {
  mascot?.setSize(Number(size));
  trayApi?.refresh();
});
ipcMain.on("yaren:mascot-sound", (_e, on) => {
  mascot?.setSound(!!on);
  trayApi?.refresh();
});
ipcMain.on("yaren:mascot-stop", () => {
  mascot?.stop();
  trayApi?.refresh();
});
ipcMain.on("yaren:mascot-bounds", (e) => {
  try {
    mascot?.flushKwinRule(); // sürükleme bitti: bekleyen KWin konum kuralını hemen yaz
    e.sender.send("yaren:mascot-bounds", mascot?.bounds() ?? null);
  } catch {}
});
ipcMain.on("yaren:mascot-draw-show", () => mascot?.showDraw());

app.on("window-all-closed", () => {}); // tray'de yaşar
app.on("before-quit", () => {
  quitting = true;
  stopEventWatch?.();
  mascot?.destroy();
  island?.destroy();
  hud?.destroy();
  daemonChild?.kill("SIGTERM"); // sadece kendi başlattığımız daemon
});
