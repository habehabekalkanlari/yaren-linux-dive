import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  borrowPointer,
  gridPoint,
  hyprTarget,
  hyprlandBounds,
  parseHyprActiveWindow,
  scrollSteps,
  TAKE_CONTROL,
  type BorrowIO,
} from "../src/hypr-input";
import { inputDriver, runInput } from "../src/actions";
import { hyprExecInput } from "../src/hypr-input";
import { execInput, planClick, planMouseMove, planScroll, planType, resetPointerPosition, type InputPlan } from "../src/desktop";

/* ------------------------------ sahte ikililer ------------------------------ */

type Fakes = { dir: string; log: string; cursorFile: string; windowFile: string; typedFile: string };

const MONITORS_JSON = JSON.stringify([
  {
    id: 0,
    name: "eDP-1",
    disabled: false,
    x: 0,
    y: 0,
    width: 3840,
    height: 2160,
    scale: 2,
    focused: true,
  },
]);

const WINDOW_JSON = JSON.stringify({
  address: "0x55d1c2a3b4e0",
  pid: 4242,
  xwayland: false,
  title: "Deneme",
  class: "org.gnome.TextEditor",
  initialClass: "org.gnome.TextEditor",
  at: [10, 20],
  size: [800, 600],
});

/**
 * Hyprland araçlarının taklidi. `hyprctl -j cursorpos` durum dosyasından okur; `dispatch` ile
 * taşınan konum aynı dosyaya yazılır — böylece Borrow'un "hareket etti mi" okuması gerçekçi olur.
 */
function fakeBins(): Fakes {
  const dir = mkdtempSync(join(tmpdir(), "yaren-hypr-"));
  const log = join(dir, "calls.log");
  const cursorFile = join(dir, "cursor.json");
  const windowFile = join(dir, "window.json");
  const typedFile = join(dir, "typed.txt");
  writeFileSync(cursorFile, JSON.stringify({ x: 100, y: 100 }));
  writeFileSync(windowFile, WINDOW_JSON);
  writeFileSync(typedFile, "");

  const bin = (name: string, body: string) => {
    const p = join(dir, name);
    writeFileSync(p, `#!/bin/sh\necho "${name} $*" >> "${log}"\n${body}\n`);
    chmodSync(p, 0o755);
  };

  bin(
    "hyprctl",
    `s="$*"
case "$s" in
  "-j cursorpos") cat "$CURF" ;;
  "-j activewindow") cat "$AWF" ;;
  "-j monitors") printf '%s' "$MONS" ;;
  dispatch*)
    echo "ok"
    printf '%s' "$s" | sed -n 's/.*x = \\([0-9-]*\\), y = \\([0-9-]*\\).*/{"x":\\1,"y":\\2}/p' > "$CURF"
    ;;
  *) echo "unknown command" ;;
esac`,
  );
  bin("wlrctl", "exit 0");
  bin("wtype", `cat >> "$TYPED"`);
  // Hyprland yolunda ydotool'a DOKUNULMAMALI: çağrılırsa logda görünür.
  bin("ydotool", "exit 0");

  return { dir, log, cursorFile, windowFile, typedFile };
}

const callsOf = (log: string): string[] => {
  try {
    return readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
  } catch {
    return [];
  }
};

const ORIGINAL = {
  path: process.env.PATH,
  hypr: process.env.HYPRLAND_INSTANCE_SIGNATURE,
  scale: process.env.YAREN_SCREEN_SCALE,
  ydo: process.env.YAREN_YDOTOOL_BIN,
  sock: process.env.YDOTOOL_SOCKET,
  fb: process.env.YAREN_CURSOR_FEEDBACK,
  mon: process.env.MONS,
  cur: process.env.CURF,
  awf: process.env.AWF,
  typed: process.env.TYPED,
};

let f: Fakes;

function setEnv(k: string, v: string | undefined) {
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
}

beforeEach(() => {
  f = fakeBins();
  process.env.PATH = `${f.dir}:${ORIGINAL.path}`;
  process.env.HYPRLAND_INSTANCE_SIGNATURE = "hypr-test";
  process.env.MONS = MONITORS_JSON;
  process.env.CURF = f.cursorFile;
  process.env.AWF = f.windowFile;
  process.env.TYPED = f.typedFile;
  process.env.YAREN_SCREEN_SCALE = "2";
  delete process.env.YAREN_CAPTURE_MODE;
  resetPointerPosition();
});

afterEach(() => {
  for (const [k, v] of [
    ["PATH", ORIGINAL.path],
    ["HYPRLAND_INSTANCE_SIGNATURE", ORIGINAL.hypr],
    ["YAREN_SCREEN_SCALE", ORIGINAL.scale],
    ["YAREN_YDOTOOL_BIN", ORIGINAL.ydo],
    ["YDOTOOL_SOCKET", ORIGINAL.sock],
    ["YAREN_CURSOR_FEEDBACK", ORIGINAL.fb],
    ["MONS", ORIGINAL.mon],
    ["CURF", ORIGINAL.cur],
    ["AWF", ORIGINAL.awf],
    ["TYPED", ORIGINAL.typed],
  ] as const)
    setEnv(k, v);
});

/* ------------------------------ gridPoint ------------------------------ */

describe("gridPoint: modelin 0..1000 koordinatı → mantıksal piksel", () => {
  const bounds = { x: 0, y: 0, width: 1920, height: 1080 };

  test("0 → ilk piksel, 1000 → son piksel (taşmaz), 500 → orta", () => {
    expect(gridPoint(bounds, { x: 0, y: 0 })).toEqual({ x: 0, y: 0 });
    expect(gridPoint(bounds, { x: 1000, y: 1000 })).toEqual({ x: 1919, y: 1079 });
    expect(gridPoint(bounds, { x: 500, y: 500 })).toEqual({ x: 960, y: 540 });
  });

  test("çok monitörlü düzende bounds ofseti eklenir", () => {
    const second = { x: 1920, y: 0, width: 1280, height: 800 };
    expect(gridPoint(second, { x: 0, y: 0 })).toEqual({ x: 1920, y: 0 });
    expect(gridPoint(second, { x: 1000, y: 1000 })).toEqual({ x: 1920 + 1279, y: 799 });
  });

  test("aralık dışı değerler kırpılır (uydurma koordinat yok)", () => {
    expect(gridPoint(bounds, { x: -40, y: 5000 })).toEqual({ x: 0, y: 1079 });
    expect(gridPoint(bounds, { x: Number.NaN, y: Number.NaN })).toEqual({ x: 0, y: 0 });
  });
});

describe("hyprlandBounds: monitör geometrisi + ölçek → mantıksal sınırlar", () => {
  test("3840x2160 @2 → 1920x1080 mantıksal, ofset korunur", () => {
    expect(hyprlandBounds({ x: 0, y: 0, width: 3840, height: 2160, scale: 2 })).toEqual({
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
    });
    expect(hyprlandBounds({ x: 1920, y: 0, width: 2560, height: 1440, scale: 1.25 })).toEqual({
      x: 1920,
      y: 0,
      width: 2048,
      height: 1152,
    });
  });
});

/* ------------------------------ pencere doğrulama ------------------------------ */

describe("hyprctl -j activewindow ayrıştırma ve hedef", () => {
  test("geçerli pencere: pid + address + xwayland", () => {
    const w = parseHyprActiveWindow(WINDOW_JSON);
    expect(w.ok).toBe(true);
    if (!w.ok) return;
    expect(w.pid).toBe(4242);
    expect(w.address).toBe("0x55d1c2a3b4e0");
    expect(w.xwayland).toBe(false);
    expect(w.title).toBe("Deneme");
    expect(w.app).toBe("org.gnome.TextEditor");
  });

  test("boş / bozuk / geçersiz address → uydurma yok, ok:false", () => {
    expect(parseHyprActiveWindow("{}").ok).toBe(false);
    expect(parseHyprActiveWindow("hyprctl: error").ok).toBe(false);
    expect(parseHyprActiveWindow(JSON.stringify({ pid: 0, address: "0x0" })).ok).toBe(false);
    expect(parseHyprActiveWindow(JSON.stringify({ pid: 12, address: "abc" })).ok).toBe(false);
  });

  test("hedef pid:address; kendi sürecimiz hedef sayılmaz", () => {
    const w = parseHyprActiveWindow(WINDOW_JSON);
    if (!w.ok) throw new Error("pencere okunamadı");
    expect(hyprTarget(w, 1)).toBe(`4242:0x55d1c2a3b4e0`);
    expect(hyprTarget(w, 4242)).toBeNull();
  });
});

describe("scrollSteps: piksel → wlrctl adımı", () => {
  test("100 px ≈ 1 adım, en az 1 adım, yön korunur", () => {
    expect(scrollSteps(100)).toBe(1);
    expect(scrollSteps(30)).toBe(1);
    expect(scrollSteps(-250)).toBe(-3);
    expect(scrollSteps(0)).toBe(0);
  });
});

/* ------------------------------ Pointer.borrow ------------------------------ */

type BorrowLog = { events: string[]; move: (p: { x: number; y: number }) => Promise<void> };

function borrowIO(opts: {
  positions: { x: number; y: number }[];
  pressing?: boolean;
  onMove?: (p: { x: number; y: number }) => void;
}): BorrowLog & { io: BorrowIO } {
  const events: string[] = [];
  let i = 0;
  const io: BorrowIO = {
    cursor: async () => {
      const p = opts.positions[Math.min(i, opts.positions.length - 1)];
      i++;
      return { ok: true, x: p.x, y: p.y };
    },
    move: async (p) => {
      events.push(`move ${p.x},${p.y}`);
      opts.onMove?.(p);
    },
    pressing: () => opts.pressing ?? false,
    delay: async () => {},
  };
  return { events, io, move: io.move as any };
}

describe("Pointer.borrow: imleci ödünç al ve bıraktığı yere geri koy", () => {
  test("aksiyon bir kez çalışır, imleç eve geri döner", async () => {
    const { io, events } = borrowIO({ positions: [{ x: 100, y: 100 }, { x: 500, y: 300 }] });
    let acted = 0;
    await borrowPointer(io, { x: 500, y: 300 }, async () => {
      acted++;
      events.push("click");
    });
    expect(acted).toBe(1);
    expect(events).toEqual(["move 500,300", "click", "move 100,100"]);
  });

  test("kullanıcı sürüklerken (pressing) reddedilir ve hiçbir şey yapılmaz", async () => {
    const { io, events } = borrowIO({ positions: [{ x: 100, y: 100 }], pressing: true });
    let acted = 0;
    await expect(borrowPointer({ ...io, delay: async () => {} }, { x: 500, y: 300 }, async () => void acted++)).rejects.toThrow(
      TAKE_CONTROL,
    );
    expect(acted).toBe(0);
    expect(events).toEqual([]);
  });

  test("imleç hedefte değilse bir kez yeniden taşınır", async () => {
    const { io, events } = borrowIO({ positions: [{ x: 100, y: 100 }, { x: 120, y: 110 }] });
    await borrowPointer(io, { x: 500, y: 300 }, async () => events.push("click"));
    expect(events).toEqual(["move 500,300", "move 500,300", "click", "move 100,100"]);
  });

  test("kullanıcı bu arada imleci oynattıysa elin bıraktığı offset kadar geri konur", async () => {
    // ev (100,100) → hedef (500,300); aksiyondan sonra imleç (510,305): el +10,+5 kaydırmış
    const { io, events } = borrowIO({
      positions: [
        { x: 100, y: 100 }, // home
        { x: 500, y: 300 }, // hedefte mi?
        { x: 510, y: 305 }, // aksiyon sonrası
      ],
    });
    await borrowPointer(io, { x: 500, y: 300 }, async () => events.push("click"));
    expect(events.at(-1)).toBe("move 110,105");
  });

  test("offset 200 px'ten büyükse güncel olmayan okuma sayılır → eve dönülür", async () => {
    const { io, events } = borrowIO({
      positions: [
        { x: 100, y: 100 },
        { x: 500, y: 300 },
        { x: 900, y: 900 },
      ],
    });
    await borrowPointer(io, { x: 500, y: 300 }, async () => events.push("click"));
    expect(events.at(-1)).toBe("move 100,100");
  });
});

/* ------------------------------ Hyprland girdi yolu ------------------------------ */

describe("hyprExecInput: Hyprland sürücüsü (ydotool'a dokunmaz)", () => {
  test("scroll yoksa wlrctl'e dokunulmaz (gereksiz araç çağrısı yok)", async () => {
    await hyprExecInput([planType("a")], {});
    expect(callsOf(f.log).some((c) => c.includes("pointer scroll"))).toBe(false);
  });

  test("move planı: fiziksel (1920,1080) → mantıksal hl.dsp.cursor.move(960, 540)", async () => {
    await hyprExecInput([planMouseMove(1920, 1080)], {});
    const calls = callsOf(f.log);
    expect(calls).toContain("hyprctl dispatch hl.dsp.cursor.move({ x = 960, y = 540 })");
    expect(calls.some((c) => c.startsWith("ydotool"))).toBe(false);
  });

  test("click: imleç yerini kaydeder, tıklar, kullanıcının bıraktığı yere geri koyar", async () => {
    await hyprExecInput(planClick("left", 1920, 1080), { scale: 2 });
    const calls = callsOf(f.log);
    const at = (needle: string) => calls.findIndex((c) => c === needle);
    const home = at("hyprctl -j cursorpos");
    const move = at("hyprctl dispatch hl.dsp.cursor.move({ x = 960, y = 540 })");
    const clickAt = at("wlrctl pointer click left");
    const back = at("hyprctl dispatch hl.dsp.cursor.move({ x = 100, y = 100 })");
    // Sıra: konumu kaydet → hedefe taşı → tıkla → kullanıcının bıraktığı yere dön
    expect(home).toBeGreaterThanOrEqual(0);
    expect(move).toBeGreaterThan(home);
    expect(clickAt).toBeGreaterThan(move);
    expect(back).toBeGreaterThan(clickAt);
    expect(calls.some((c) => c.startsWith("ydotool"))).toBe(false);
  });

  test("sağ tık ve orta tık wlrctl'e doğru iletilir", async () => {
    await hyprExecInput(planClick("right", 100, 100), {});
    await hyprExecInput(planClick("middle", 100, 100), {});
    const calls = callsOf(f.log);
    expect(calls).toContain("wlrctl pointer click right");
    expect(calls).toContain("wlrctl pointer click middle");
  });

  test("type: hedef pencere Wayland ise wtype - ile stdin'den yazar", async () => {
    await hyprExecInput([planType("merhaba")], {});
    const calls = callsOf(f.log);
    expect(calls).toContain("hyprctl -j activewindow");
    expect(calls).toContain("wtype -");
    expect(readFileSync(f.typedFile, "utf8")).toBe("merhaba");
  });

  test("type: XWayland penceresinde yazma REDDEDİLİR (bozuk karakter üretmemek için)", async () => {
    writeFileSync(f.windowFile, JSON.stringify({ ...JSON.parse(WINDOW_JSON), xwayland: true }));
    await expect(hyprExecInput([planType("merhaba")], {})).rejects.toThrow(/Wayland/);
    expect(callsOf(f.log).some((c) => c.startsWith("wtype"))).toBe(false);
  });

  test("type: hedef pencere değiştiyse yazmaz", async () => {
    await expect(
      hyprExecInput([planType("merhaba")], { expectTarget: "4242:0xdeadbeef" }),
    ).rejects.toThrow(/hedef/i);
    expect(callsOf(f.log).some((c) => c.startsWith("wtype"))).toBe(false);
  });

  test("scroll: wlrctl pointer scroll ile uygulanır (dy/100 adım, yön korunur)", async () => {
    await hyprExecInput(planScroll(-250), {});
    const calls = callsOf(f.log);
    expect(calls).toContain("wlrctl pointer scroll -3 0");
    expect(calls.some((c) => c.startsWith("ydotool"))).toBe(false);
  });

  test("scroll: dy 0 ise uygulanmaz ve sessiz geçilmez (net hata)", async () => {
    const zero: InputPlan = { kind: "scroll", dy: 0, description: "Kaydır (0 px)" };
    await expect(hyprExecInput([zero], {})).rejects.toThrow(/mesafe/i);
    expect(callsOf(f.log).some((c) => c.includes("pointer scroll"))).toBe(false);
  });

  test("wrlctl yoksa net hata verir (sessiz başarısızlık yok)", async () => {
    const empty = mkdtempSync(join(tmpdir(), "yaren-nowlr-"));
    writeFileSync(join(empty, "hyprctl"), readFileSync(join(f.dir, "hyprctl")));
    chmodSync(join(empty, "hyprctl"), 0o755);
    process.env.PATH = `${empty}`;
    await expect(hyprExecInput([planMouseMove(10, 10)], {})).rejects.toThrow();
  });
});

describe("Sürücü seçimi: Hyprland / ydotool", () => {
  const plans: InputPlan[] = [planMouseMove(100, 100)];

  test("inputDriver: HYPRLAND_INSTANCE_SIGNATURE doluysa hyprland, boşsa ydotool", () => {
    expect(inputDriver({ HYPRLAND_INSTANCE_SIGNATURE: "sig" } as any)).toBe("hyprland");
    expect(inputDriver({ HYPRLAND_INSTANCE_SIGNATURE: "  " } as any)).toBe("ydotool");
    expect(inputDriver({} as any)).toBe("ydotool");
  });

  test("runInput: Hyprland imzası varken hyprExecInput çağrılır, execInput çağrılmaz", async () => {
    const calls: string[] = [];
    await runInput(plans, {
      env: { HYPRLAND_INSTANCE_SIGNATURE: "hypr-test" } as any,
      scale: 2,
      expectTarget: "4242:0xabc",
      execute: {
        hyprland: (async (p: any, o: any) => {
          calls.push(`hyprland ${p.length} scale=${o.scale} expect=${o.expectTarget}`);
        }) as any,
        ydotool: (async () => {
          calls.push("ydotool");
        }) as any,
      },
    });
    expect(calls).toEqual(["hyprland 1 scale=2 expect=4242:0xabc"]);
  });

  test("runInput: imza yokken execInput (KDE yolu) çağrılır, geometri/ölçek aktarılır", async () => {
    const calls: string[] = [];
    const geometry = { ok: true, width: 2304, height: 1296, centerX: 1152, centerY: 648, source: "kscreen-doctor" } as const;
    await runInput(plans, {
      env: {} as any,
      geometry,
      scale: 1.25,
      execute: {
        hyprland: (async () => {
          calls.push("hyprland");
        }) as any,
        ydotool: (async (_p: any, o: any) => {
          calls.push(`ydotool scale=${o.scale} geo=${o.geometry?.width}`);
        }) as any,
      },
    });
    expect(calls).toEqual(["ydotool scale=1.25 geo=2304"]);
  });

  test("uçtan uca: Hyprland imzası varken runInput gerçek hyprctl/wlrctl yolunu kullanır", async () => {
    await runInput([planMouseMove(1920, 1080)], { scale: 2 });
    const calls = callsOf(f.log);
    expect(calls).toContain("hyprctl dispatch hl.dsp.cursor.move({ x = 960, y = 540 })");
    expect(calls.some((c) => c.startsWith("ydotool"))).toBe(false);
  });
});

describe("KDE/ydotool yolu bozulmadı", () => {
  test("Hyprland işareti yokken hyprctl çağrılmaz, ydotool kullanılır", async () => {
    delete process.env.HYPRLAND_INSTANCE_SIGNATURE;
    const ydo = join(f.dir, "sock");
    writeFileSync(ydo, "");
    process.env.YAREN_YDOTOOL_BIN = join(f.dir, "ydotool");
    process.env.YDOTOOL_SOCKET = ydo;
    process.env.YAREN_SCREEN_SCALE = "1.25";
    process.env.YAREN_CURSOR_FEEDBACK = "0";

    await execInput([planMouseMove(1440, 810)], {});
    const calls = callsOf(f.log);
    expect(calls.some((c) => c.startsWith("hyprctl"))).toBe(false);
    expect(calls.some((c) => c.startsWith("ydotool mousemove"))).toBe(true);
  });

  test("scroll KDE yolunda DESTEKLENMİYOR: hiçbir plan uygulanmadan atomik reddedilir", async () => {
    const ydo = join(f.dir, "sock");
    writeFileSync(ydo, "");
    process.env.YAREN_YDOTOOL_BIN = join(f.dir, "ydotool");
    process.env.YDOTOOL_SOCKET = ydo;
    process.env.YAREN_SCREEN_SCALE = "1.25";
    process.env.YAREN_CURSOR_FEEDBACK = "0";
    const before = callsOf(f.log).length;
    // Listede önce bir move var: atomik olmasa move uygulanırdı.
    const plans: InputPlan[] = [planMouseMove(1440, 810), ...planScroll(-200)];
    await expect(execInput(plans, {})).rejects.toThrow(/desteklenmiyor/i);
    expect(callsOf(f.log).slice(before)).toEqual([]); // tek çağrı bile yok
  });
});
