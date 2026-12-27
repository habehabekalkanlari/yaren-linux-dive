import { describe, expect, test } from "bun:test";
import {
  YAREN_HYPR_BIND_DESC,
  buildToggleCommand,
  createHyprHotkey,
  findConflictingBind,
  luaString,
  shellQuote,
  toHyprBindSpec,
} from "../../desktop/hypr-hotkey.mjs";

type FakeReply = { code: number; stdout: string; stderr: string };

function fakeHypr(opts: {
  binds?: unknown[];
  evalMode?: "ok" | "unknown" | "fail";
  keywordOk?: boolean;
} = {}) {
  const calls: string[][] = [];
  const binds = opts.binds ?? [];
  const evalMode = opts.evalMode ?? "ok";
  const keywordOk = opts.keywordOk ?? true;
  const run = (args: string[]): FakeReply => {
    calls.push(args);
    if (args[0] === "hyprctl" && args[1] === "-j" && args[2] === "binds") {
      return { code: 0, stdout: JSON.stringify(binds), stderr: "" };
    }
    if (args[0] === "hyprctl" && args[1] === "eval") {
      if (evalMode === "ok") return { code: 0, stdout: "ok\n", stderr: "" };
      if (evalMode === "unknown") return { code: 0, stdout: "unknown request\n", stderr: "" };
      return { code: 1, stdout: "", stderr: "eval hatası" };
    }
    if (args[0] === "hyprctl" && args[1] === "keyword") {
      return keywordOk
        ? { code: 0, stdout: "ok\n", stderr: "" }
        : { code: 1, stdout: "", stderr: "keyword hatası" };
    }
    return { code: 1, stdout: "", stderr: "beklenmeyen komut" };
  };
  return { run, calls };
}

describe("Hyprland yedek kısayol (hypr-hotkey)", () => {
  test("toHyprBindSpec: insan/Electron biçimini Hyprland bind tanımına çevirir", () => {
    expect(toHyprBindSpec("Super+Y")).toEqual({
      luaKey: "SUPER + Y",
      mods: "SUPER",
      key: "Y",
      classicSpec: "SUPER, Y",
      modmask: 64,
      matchKey: "y",
    });
    expect(toHyprBindSpec("Meta+y")).toEqual({
      luaKey: "SUPER + Y",
      mods: "SUPER",
      key: "Y",
      classicSpec: "SUPER, Y",
      modmask: 64,
      matchKey: "y",
    });
    expect(toHyprBindSpec("Ctrl+Alt+Space")).toEqual({
      luaKey: "CTRL + ALT + space",
      mods: "CTRL ALT",
      key: "space",
      classicSpec: "CTRL ALT, space",
      modmask: 12,
      matchKey: "space",
    });
    expect(toHyprBindSpec("Super+Shift+Y")).toEqual({
      luaKey: "SUPER + SHIFT + Y",
      mods: "SUPER SHIFT",
      key: "Y",
      classicSpec: "SUPER SHIFT, Y",
      modmask: 65,
      matchKey: "y",
    });
    expect(toHyprBindSpec("")).toBeNull();
    expect(toHyprBindSpec("Super+")).toBeNull();
    expect(toHyprBindSpec("Super+Y\nrm")).toBeNull();
  });

  test("luaString ve shellQuote özel karakterleri güvenle kaçırır", () => {
    expect(luaString('a"b\\c\nd')).toBe('"a\\"b\\\\c\\nd"');
    expect(shellQuote("/tmp/yaren's dir/token")).toBe("'/tmp/yaren'\\''s dir/token'");
  });

  test("buildToggleCommand: daemon /island/toggle ucuna Bearer token'ı dosyadan okuyarak JSON POST atar", () => {
    const cmd = buildToggleCommand({ port: 4096, tokenPath: "/home/user/.local/share/yaren/token" });
    expect(cmd).toContain("http://127.0.0.1:4096/island/toggle");
    expect(cmd).toContain("curl");
    expect(cmd).toContain("-H @-");
    expect(cmd).toContain('-H "content-type: application/json"');
    expect(cmd).toContain('-d "{}"');
    expect(cmd).toContain("'/home/user/.local/share/yaren/token'");
    expect(cmd).toContain("Authorization: Bearer");
  });

  test("findConflictingBind: yabancı çakışmayı yakalar, kendi bind'ını ve farklı modmask'ı yok sayar", () => {
    const spec = toHyprBindSpec("Super+Y")!;
    const shiftY = { modmask: 65, key: "Y", description: "YouTube" };
    const ours = { modmask: 64, key: "Y", description: YAREN_HYPR_BIND_DESC };
    const foreign = { modmask: 64, key: "y", description: "Başka" };
    expect(findConflictingBind([shiftY, ours], spec)).toBeNull();
    expect(findConflictingBind([shiftY, foreign], spec)).toEqual(foreign);
    expect(findConflictingBind(null, spec)).toBeNull();
  });

  test("Hyprland dışında komut göndermez ve sessiz skipped döner", () => {
    const { run, calls } = fakeHypr();
    const hk = createHyprHotkey({ env: { XDG_CURRENT_DESKTOP: "KDE" }, run, port: 4096, tokenPath: "/t" });
    const res = hk.register("Super+Y");
    expect(res.ok).toBe(false);
    expect(res.skipped).toBe(true);
    expect(hk.unregister()).toBe(false);
    expect(calls).toEqual([]);
  });

  test("Hyprland 0.57+ Lua: eval ile hl.bind kurar, unregister ile hl.unbind temizler", () => {
    const { run, calls } = fakeHypr({
      binds: [{ modmask: 65, key: "Y", description: "YouTube" }],
      evalMode: "ok",
    });
    const hk = createHyprHotkey({
      env: { HYPRLAND_INSTANCE_SIGNATURE: "sig" },
      run,
      port: 4096,
      tokenPath: "/home/u/.local/share/yaren-linux-dive/token",
    });

    const res = hk.register("Super+Y");
    expect(res).toMatchObject({ ok: true, mode: "lua", via: "hyprctl eval" });
    const bindCall = calls.find((c) => c[1] === "eval");
    expect(bindCall?.[2]).toContain('hl.bind("SUPER + Y", hl.dsp.exec_cmd(');
    expect(bindCall?.[2]).toContain(`description = "${YAREN_HYPR_BIND_DESC}"`);
    expect(bindCall?.[2]).toContain("/island/toggle");

    expect(hk.unregister()).toBe(true);
    expect(calls.at(-1)).toEqual(["hyprctl", "eval", 'hl.unbind("SUPER + Y")']);
    // İkinci kez unregister idempotent
    expect(hk.unregister()).toBe(false);
  });

  test("Klasik Hyprland (eval unknown request): keyword bind/unbind yedek yoluna düşer", () => {
    const { run, calls } = fakeHypr({ evalMode: "unknown", keywordOk: true });
    const hk = createHyprHotkey({
      env: { HYPRLAND_INSTANCE_SIGNATURE: "sig" },
      run,
      port: 4096,
      tokenPath: "/tmp/token",
    });

    const res = hk.register("Super+Y");
    expect(res).toMatchObject({ ok: true, mode: "keyword", via: "hyprctl keyword" });
    const kwCall = calls.find((c) => c[1] === "keyword");
    expect(kwCall?.[2]).toBe("bind");
    expect(kwCall?.[3]).toContain("SUPER, Y, exec, ");

    expect(hk.unregister()).toBe(true);
    expect(calls.at(-1)).toEqual(["hyprctl", "keyword", "unbind", "SUPER, Y"]);
  });

  test("Çakışan yabancı bind varsa ezmez; hata durumunda sahte başarı dönmez", () => {
    const conflict = fakeHypr({
      binds: [{ modmask: 64, key: "Y", description: "Kullanıcı Kısayolu" }],
    });
    const hk1 = createHyprHotkey({
      env: { HYPRLAND_INSTANCE_SIGNATURE: "sig" },
      run: conflict.run,
      port: 4096,
      tokenPath: "/tmp/token",
    });
    const r1 = hk1.register("Super+Y");
    expect(r1.ok).toBe(false);
    expect(r1.conflict).toBe(true);
    expect(conflict.calls.some((c) => c[1] === "eval" || c[1] === "keyword")).toBe(false);
    expect(hk1.unregister()).toBe(false);

    const failing = fakeHypr({ evalMode: "fail", keywordOk: false });
    const hk2 = createHyprHotkey({
      env: { HYPRLAND_INSTANCE_SIGNATURE: "sig" },
      run: failing.run,
      port: 4096,
      tokenPath: "/tmp/token",
    });
    const r2 = hk2.register("Super+Y");
    expect(r2.ok).toBe(false);
    expect(hk2.unregister()).toBe(false);
  });

  test("Kısayol değiştirilirse eski Yaren bind'ı önce temizlenir", () => {
    const { run, calls } = fakeHypr({ evalMode: "ok" });
    const hk = createHyprHotkey({
      env: { HYPRLAND_INSTANCE_SIGNATURE: "sig" },
      run,
      port: 4096,
      tokenPath: "/tmp/token",
    });
    expect(hk.register("Super+Y").ok).toBe(true);
    expect(hk.register("Ctrl+Alt+Space").ok).toBe(true);
    const evals = calls.filter((c) => c[1] === "eval").map((c) => c[2]);
    expect(evals[0]).toContain('hl.bind("SUPER + Y"');
    expect(evals[1]).toBe('hl.unbind("SUPER + Y")');
    expect(evals[2]).toContain('hl.bind("CTRL + ALT + space"');
    expect(hk.unregister()).toBe(true);
    expect(calls.at(-1)).toEqual(["hyprctl", "eval", 'hl.unbind("CTRL + ALT + space")']);
  });
});
