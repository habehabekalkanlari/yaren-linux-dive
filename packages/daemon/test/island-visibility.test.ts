import { describe, expect, test } from "bun:test";
import {
  HYPRLAND_ISLAND_TITLE,
  createHyprlandVisibility,
  findIslandClient,
  hyprlandActive,
  islandOnTopDispatches,
} from "../../desktop/island-visibility.mjs";

const ISLAND = {
  address: "0xabc",
  pid: 4242,
  title: "Yaren Ada",
  floating: true,
  pinned: false,
  size: [568, 216],
};

function fakeHypr(clients: unknown[], dispatchOk = true) {
  const calls: string[][] = [];
  const run = (args: string[]) => {
    calls.push(args);
    if (args[0] === "hyprctl" && args[1] === "-j" && args[2] === "clients") {
      return { code: 0, stdout: JSON.stringify(clients), stderr: "" };
    }
    if (args[0] === "hyprctl" && args[1] === "dispatch") {
      return { code: dispatchOk ? 0 : 1, stdout: dispatchOk ? "ok\n" : "", stderr: dispatchOk ? "" : "hata" };
    }
    return { code: 1, stdout: "", stderr: "beklenmeyen komut" };
  };
  return { run, calls };
}

describe("Ada görünürlük — Hyprland pin/üstte tutma politikası", () => {
  test("Hyprland oturumu ortamdan tanınır; KDE'de karışmaz", () => {
    expect(hyprlandActive({ HYPRLAND_INSTANCE_SIGNATURE: "sig" })).toBe(true);
    expect(hyprlandActive({ XDG_CURRENT_DESKTOP: "Hyprland" })).toBe(true);
    expect(hyprlandActive({ XDG_CURRENT_DESKTOP: "KDE" })).toBe(false);
    expect(hyprlandActive({ HYPRLAND_INSTANCE_SIGNATURE: "sig", YAREN_HYPRLAND: "0" })).toBe(false);
    expect(hyprlandActive({ XDG_CURRENT_DESKTOP: "KDE", YAREN_HYPRLAND: "1" })).toBe(true);
  });

  test("Ada penceresini pid + başlıkla bulur; başlık gecikirse floating 568x216/368 ile eşler", () => {
    const main = { ...ISLAND, address: "0xmain", title: "Yaren Linux Dive", floating: false, size: [1200, 800] };
    const island = { ...ISLAND };
    expect(findIslandClient([main, island], { pid: 4242 })).toEqual(island);
    expect(findIslandClient([main, { ...island, title: "Yaren Linux Dive" }], { pid: 4242 })?.address).toBe("0xabc");
    expect(findIslandClient([main, { ...island, title: "Yaren Linux Dive", size: [568, 368] }], { pid: 4242 })?.address).toBe("0xabc");
    // Başka sürecin penceresi ya da başka başlıklı floating pencere Ada sanılmaz
    expect(findIslandClient([{ ...island, pid: 7 }], { pid: 4242 })).toBeNull();
    expect(findIslandClient([{ ...island, title: "Yaren Dive HUD", size: [760, 262] }], { pid: 4242 })).toBeNull();
    expect(findIslandClient(null as any, { pid: 4242 })).toBeNull();
  });

  test("Pin zaten açıksa tekrar pinlenmez (toggle ile açık kalır); alter_zorder top her zaman eklenir", () => {
    expect(islandOnTopDispatches(ISLAND)).toEqual([
      'hl.dsp.window.pin({ window = "address:0xabc" })',
      'hl.dsp.window.alter_zorder({ window = "address:0xabc", mode = "top" })',
    ]);
    expect(islandOnTopDispatches({ ...ISLAND, pinned: true })).toEqual([
      'hl.dsp.window.alter_zorder({ window = "address:0xabc", mode = "top" })',
    ]);
    expect(islandOnTopDispatches(null)).toEqual([]);
  });

  test("ensureOnTop: Hyprland'de pini ve üst sırayı uygular; pinliyse yalnız üste alır", () => {
    const unpinned = fakeHypr([ISLAND]);
    const vis = createHyprlandVisibility({
      env: { HYPRLAND_INSTANCE_SIGNATURE: "sig" },
      pid: 4242,
      run: unpinned.run,
    });
    expect(vis.ensureOnTop()).toBe(true);
    expect(unpinned.calls.filter((c) => c[1] === "dispatch").map((c) => c[2])).toEqual([
      'hl.dsp.window.pin({ window = "address:0xabc" })',
      'hl.dsp.window.alter_zorder({ window = "address:0xabc", mode = "top" })',
    ]);

    const pinned = fakeHypr([{ ...ISLAND, pinned: true }]);
    const vis2 = createHyprlandVisibility({
      env: { HYPRLAND_INSTANCE_SIGNATURE: "sig" },
      pid: 4242,
      run: pinned.run,
    });
    expect(vis2.ensureOnTop()).toBe(true);
    expect(pinned.calls.filter((c) => c[1] === "dispatch").map((c) => c[2])).toEqual([
      'hl.dsp.window.alter_zorder({ window = "address:0xabc", mode = "top" })',
    ]);
  });

  test("Hyprland değilse / pencere bulunamazsa komut göndermez, sessiz false döner", () => {
    const calls: string[][] = [];
    const run = (args: string[]) => {
      calls.push(args);
      return { code: 1, stdout: "", stderr: "yok" };
    };
    const kde = createHyprlandVisibility({ env: { XDG_CURRENT_DESKTOP: "KDE" }, run });
    expect(kde.available()).toBe(false);
    expect(kde.ensureOnTop()).toBe(false);
    expect(calls).toEqual([]);

    const empty = fakeHypr([{ ...ISLAND, pid: 7 }]);
    const vis = createHyprlandVisibility({
      env: { HYPRLAND_INSTANCE_SIGNATURE: "sig" },
      pid: 4242,
      run: empty.run,
    });
    expect(vis.ensureOnTop()).toBe(false);
    expect(empty.calls.filter((c) => c[1] === "dispatch")).toEqual([]);

    const failing = createHyprlandVisibility({
      env: { HYPRLAND_INSTANCE_SIGNATURE: "sig" },
      pid: 4242,
      run: fakeHypr([ISLAND], false).run,
    });
    expect(failing.ensureOnTop()).toBe(false);
  });

  test("Başlık sabiti Island bileşeninin kullanacağı 'Yaren Ada' ile aynı", () => {
    expect(HYPRLAND_ISLAND_TITLE).toBe("Yaren Ada");
  });
});
