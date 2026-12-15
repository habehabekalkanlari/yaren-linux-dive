import { describe, expect, test } from "bun:test";
// Saf modüller: Electron / DOM gerektirmez
import { onHudHide, onHudShow } from "../../desktop/hud-policy.mjs";
import { escAction, isRunning, lastTask, runLabel, windowText } from "../../ui/src/hudLogic";
import { preparePaste } from "../../ui/src/components/PastePreview";

describe("Kabul: HUD davranışı", () => {
  test("Esc: çalışıyorsa durdurur, çalışmıyorsa kapatır", () => {
    expect(escAction(true)).toBe("stop");
    expect(escAction(false)).toBe("hide");
  });

  test("Durdur yalnızca çalışırken etkin; 'Çalışıyor' / 'Seni bekliyor'", () => {
    expect(isRunning(false, { status: "idle" })).toBe(false);
    expect(isRunning(true, { status: "idle" })).toBe(true);
    expect(isRunning(false, { status: "running" })).toBe(true); // Workspace'ten başlatılan görev
    expect(isRunning(false, { status: "waiting" })).toBe(true);
    expect(runLabel({ status: "waiting" })).toBe("Seni bekliyor");
    expect(runLabel({ status: "running" })).toBe("Çalışıyor");
  });

  test("Son görev = son kullanıcı mesajı; yoksa null", () => {
    expect(lastTask([])).toBeNull();
    expect(lastTask([{ role: "user", content: "a" }, { role: "assistant", content: "b" }, { role: "step", content: "c" }])).toBe("a");
  });

  test("Pencere okunamazsa daemon'un gerçek mesajı, uydurma yok", () => {
    expect(windowText(null)).toBe("okunuyor…");
    expect(windowText({ ok: false, error: "Pencere okunamadı (odak Yaren'de, önceki pencere bilinmiyor)" })).toContain("Pencere okunamadı");
    expect(windowText({ ok: true, title: "Belge", app: "kate" })).toBe("Belge · kate");
  });

  test("HUD açılınca ana pencere saklanır; kapanınca sadece önceden oradaysa döner", () => {
    // Kullanıcı Workspace'teydi
    let s = onHudShow({ visible: true, focused: true, minimized: false });
    expect(s).toEqual({ hideMain: true, restoreLater: true });
    expect(onHudHide(s.restoreLater, "toggle").showMain).toBe(true);
    // Workspace görünür ama kullanıcı başka programdaydı → HUD kapanınca Yaren üste atlamaz
    s = onHudShow({ visible: true, focused: false, minimized: false });
    expect(s).toEqual({ hideMain: true, restoreLater: false });
    expect(onHudHide(s.restoreLater, "esc").showMain).toBe(false);
    expect(onHudHide(s.restoreLater, "blur").showMain).toBe(false);
    // Workspace zaten tray'deydi
    s = onHudShow({ visible: false, focused: false, minimized: false });
    expect(s.hideMain).toBe(false);
    expect(onHudHide(s.restoreLater, "toggle").showMain).toBe(false);
    // Workspace'e Geç her zaman açar
    expect(onHudHide(false, "workspace")).toEqual({ showMain: true, focusMain: true });
  });
});

describe("Terminal yapıştırma: çalışmadan önce gösterilir", () => {
  test("Yerleştir: ENTER yok, çok satır birleştirilir, ESC etkisiz", () => {
    expect(preparePaste("rm -rf ~/x\n", false, "insert")).toBe("rm -rf ~/x");
    expect(preparePaste("a\nb\n", false, "insert")).toBe("a b");
    expect(preparePaste("a\x1b[201~; rm -rf /", true, "insert")).toBe("\x1b[200~a␛[201~; rm -rf /\x1b[201~");
    expect(preparePaste("ls", false, "insert").includes("\r")).toBe(false);
  });
  test("Çalıştır: tek ENTER ile", () => {
    expect(preparePaste("ls -la\n", false, "run")).toBe("ls -la\r");
  });
});
