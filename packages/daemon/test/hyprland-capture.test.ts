import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  captureScreen,
  defaultCaptureOrder,
  isHyprlandSession,
  parseHyprlandMonitors,
  readScreenGeometry,
  resetScreenDelta,
  pickHyprlandMonitor,
} from "../src/desktop";

/* ------------------------------ yardımcılar ------------------------------ */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  out.set(Buffer.from(type, "latin1"), 4);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** Geçerli, tek renkli PNG (grim taklidi için). */
function makePng(w: number, h: number): Uint8Array {
  const ihdr = new Uint8Array(13);
  const d = new DataView(ihdr.buffer);
  d.setUint32(0, w);
  d.setUint32(4, h);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rows = new Uint8Array((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) rows[y * (w * 3 + 1)] = 0;
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", new Uint8Array(deflateSync(rows))),
    chunk("IEND", new Uint8Array(0)),
  ];
  const total = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

const MONITORS_JSON = JSON.stringify([
  {
    id: 1,
    name: "HDMI-A-1",
    disabled: false,
    x: 3840,
    y: 0,
    width: 1920,
    height: 1080,
    refreshRate: 60,
    scale: 1,
    focused: false,
  },
  // Bu makinenin gerçek monitörü: 3840x2160 fiziksel, ölçek 2 → 1920x1080 mantıksal
  {
    id: 0,
    name: "eDP-1",
    disabled: false,
    x: 0,
    y: 0,
    width: 3840,
    height: 2160,
    refreshRate: 60,
    scale: 2,
    focused: true,
  },
  { id: 2, name: "DP-9", disabled: true, x: 9999, y: 0, width: 800, height: 600, scale: 1, focused: false },
]);

/** PATH'e sahte ikili koyar; her çağrı $LOG'a yazılır. */
type Fakes = { dir: string; log: string; pathOf: (name: string) => string };

function fakeBins(scripts: Record<string, string>): Fakes {
  const dir = mkdtempSync(join(tmpdir(), "yaren-fake-"));
  const log = join(dir, "calls.log");
  for (const [name, body] of Object.entries(scripts)) {
    const p = join(dir, name);
    writeFileSync(p, `#!/bin/sh\necho "${name} $*" >> "${log}"\n${body}\n`);
    chmodSync(p, 0o755);
  }
  return { dir, log, pathOf: (n) => join(dir, n) };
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
  geo: process.env.YAREN_SCREEN_GEOMETRY,
  scale: process.env.YAREN_SCREEN_SCALE,
  capture: process.env.YAREN_CAPTURE_MODE,
  order: process.env.YAREN_CAPTURE_ORDER,
};

function restoreEnv() {
  const set = (k: string, v: string | undefined) => {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  };
  set("PATH", ORIGINAL.path);
  set("HYPRLAND_INSTANCE_SIGNATURE", ORIGINAL.hypr);
  set("YAREN_SCREEN_GEOMETRY", ORIGINAL.geo);
  set("YAREN_SCREEN_SCALE", ORIGINAL.scale);
  set("YAREN_CAPTURE_MODE", ORIGINAL.capture);
  set("YAREN_CAPTURE_ORDER", ORIGINAL.order);
}

beforeEach(() => {
  // Testlerin gerçek oturumdan (bu makinede KDE) etkilenmemesi için Hyprland işareti ve override'lar temizlenir.
  delete process.env.HYPRLAND_INSTANCE_SIGNATURE;
  delete process.env.YAREN_CAPTURE_MODE;
  delete process.env.YAREN_CAPTURE_ORDER;
  delete process.env.YAREN_SCREEN_SCALE;
  delete process.env.YAREN_SCREEN_GEOMETRY;
  resetScreenDelta();
});

afterEach(restoreEnv);

/* ------------------------------ testler ------------------------------ */

describe("Hyprland tespiti", () => {
  test("HYPRLAND_INSTANCE_SIGNATURE varsa Hyprland oturumu sayılır; boşsa sayılmaz", () => {
    expect(isHyprlandSession({ HYPRLAND_INSTANCE_SIGNATURE: "abc_123" } as any)).toBe(true);
    expect(isHyprlandSession({ HYPRLAND_INSTANCE_SIGNATURE: "   " } as any)).toBe(false);
    expect(isHyprlandSession({} as any)).toBe(false);
    process.env.HYPRLAND_INSTANCE_SIGNATURE = "sig-1";
    expect(isHyprlandSession()).toBe(true);
  });

  test("Hyprland'de varsayılan yakalama sırası grim'dir (portal/spectacle denenmez)", () => {
    expect(defaultCaptureOrder({ HYPRLAND_INSTANCE_SIGNATURE: "x" } as any)).toEqual(["grim"]);
    expect(defaultCaptureOrder({} as any)).toEqual(["portal", "spectacle", "grim"]);
  });
});

describe("hyprctl -j monitors ayrıştırma", () => {
  test("kapalı monitör atlanır; 0,0 olan seçilir (odaklanmış başka monitör olsa bile)", () => {
    const mons = parseHyprlandMonitors(MONITORS_JSON)!;
    expect(mons.map((m) => m.name)).toEqual(["HDMI-A-1", "eDP-1"]); // DP-9 kapalı
    const pick = pickHyprlandMonitor(mons)!;
    expect(pick.name).toBe("eDP-1");
    expect(pick).toMatchObject({ x: 0, y: 0, width: 3840, height: 2160, scale: 2 });
  });

  test("0,0 yoksa odaklanmış monitör; o da yoksa ilki seçilir", () => {
    const tiled = parseHyprlandMonitors(
      JSON.stringify([
        { name: "A", x: 1920, y: 0, width: 1920, height: 1080, scale: 1, focused: false, disabled: false },
        { name: "B", x: 0, y: -1080, width: 2560, height: 1440, scale: 1, focused: true, disabled: false },
      ]),
    )!;
    expect(pickHyprlandMonitor(tiled)!.name).toBe("B");
  });

  test("bozuk / boş çıktı null döner (uydurma geometri yok)", () => {
    expect(parseHyprlandMonitors("hyprctl: komut bulunamadı")).toBeNull();
    expect(parseHyprlandMonitors("[]")).toBeNull();
    expect(parseHyprlandMonitors(JSON.stringify([{ name: "X", disabled: true, x: 0, y: 0, width: 10, height: 10 }]))).toBeNull();
  });
});

describe("Ekran geometrisi: Hyprland yolu", () => {
  test("hyprctl -j monitors → 0,0 monitörünün geometrisi, source=hyprctl", async () => {
    const f = fakeBins({ hyprctl: `printf '%s' '${MONITORS_JSON}'` });
    process.env.PATH = `${f.dir}:${ORIGINAL.path}`;
    process.env.HYPRLAND_INSTANCE_SIGNATURE = "hypr-test";
    const g = await readScreenGeometry();
    expect(g).toMatchObject({ ok: true, width: 3840, height: 2160, centerX: 1920, centerY: 1080, source: "hyprctl" });
    expect(callsOf(f.log)).toEqual(["hyprctl -j monitors"]);
  });

  test("hyprctl yoksa/başarısızsa fallback'e düşer — geometri uydurulmaz", async () => {
    const f = fakeBins({ hyprctl: "exit 1" });
    process.env.PATH = `${f.dir}:${ORIGINAL.path}`;
    process.env.HYPRLAND_INSTANCE_SIGNATURE = "hypr-test";
    const g = await readScreenGeometry();
    expect(g).toEqual({ ok: false, width: 2304, height: 1296, centerX: 1152, centerY: 648, source: "fallback" });
  });

  test("KDE regresyonu: Hyprland işareti yokken kscreen-doctor kullanılır, hyprctl'e dokunulmaz", async () => {
    const f = fakeBins({
      "kscreen-doctor": "printf 'Velocity\\n\\tGeometry: 0,0 2304x1296\\n'",
      hyprctl: `printf '%s' '${MONITORS_JSON}'`,
    });
    process.env.PATH = `${f.dir}:${ORIGINAL.path}`;
    const g = await readScreenGeometry();
    expect(g).toMatchObject({ ok: true, width: 2304, height: 1296, source: "kscreen-doctor" });
    expect(callsOf(f.log).some((c) => c.startsWith("hyprctl"))).toBe(false);
  });
});

describe("Ekran yakalama: Hyprland grim yolu", () => {
  test("grim -o <monitor> -t png -l 1 - (stdout) ile yakalanır; görüntü bozulmadan png olarak okunur", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-shot-"));
    const shot = join(dir, "shot.png");
    writeFileSync(shot, makePng(3840, 2160));
    const f = fakeBins({
      hyprctl: `printf '%s' '${MONITORS_JSON}'`,
      grim: `cat "${shot}"`,
    });
    process.env.PATH = `${f.dir}:${ORIGINAL.path}`;
    process.env.HYPRLAND_INSTANCE_SIGNATURE = "hypr-test";

    const c = await captureScreen({ order: ["grim"], maxEdge: 1280 });
    if (!c.ok) throw new Error(`yakalama başarısız: ${c.error} ${JSON.stringify(c.tried)}`);
    expect(c.backend).toBe("grim");
    // width/height HAM (grim'in stdout'undan gelen) fiziksel boyuttur — küçültme yalnızca out_* alanlarına yansır
    expect(c.width).toBe(3840);
    expect(c.height).toBe(2160);
    expect(c.scale).toBe(2); // hyprctl monitör ölçeği (KDE 1.25 değil)
    expect(c.tried).toContain("grim: ok");
    // Ham PNG stdout'tan ikili okunmalı (metne çevrilip bozulmamalı): çıktı geçerli bir görüntü olmalı.
    // Mevcut akış (A) görüntüyü ffmpeg ile küçültüp JPEG'e çevirir; bu yüzden magic bytes JPEG'tir.
    const img = Buffer.from(c.base64, "base64");
    expect(c.mime).toBe("image/jpeg");
    expect([...img.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    // Tutarlılık: çağıranlar (agent.ts) mantıksal boyutu cap.width / scale ile hesaplar → 1920x1080
    expect(c.width / c.scale).toBe(1920);
    expect(c.height / c.scale).toBe(1080);
    expect(Math.max(c.out_width, c.out_height)).toBeLessThanOrEqual(1280);
    const grimCalls = callsOf(f.log).filter((l) => l.startsWith("grim"));
    expect(grimCalls).toHaveLength(1);
    expect(grimCalls[0]).toBe("grim -o eDP-1 -t png -l 1 -");
  });

  test("hyprctl monitör veremezse grim monitörsüz çağrılır (-o yok, hâlâ stdout)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-shot-"));
    const shot = join(dir, "shot.png");
    writeFileSync(shot, makePng(1280, 800));
    const f = fakeBins({ hyprctl: "exit 1", grim: `cat "${shot}"` });
    process.env.PATH = `${f.dir}:${ORIGINAL.path}`;
    process.env.HYPRLAND_INSTANCE_SIGNATURE = "hypr-test";

    const c = await captureScreen({ order: ["grim"], maxEdge: 1280 });
    if (!c.ok) throw new Error(`yakalama başarısız: ${c.error}`);
    expect(c.backend).toBe("grim");
    expect(callsOf(f.log).filter((l) => l.startsWith("grim"))[0]).toBe("grim -t png -l 1 -");
  });

  test("KDE regresyonu: Hyprland yokken grim dosyaya yazar (eski davranış), -o/- konmaz", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-shot-"));
    const shot = join(dir, "shot.png");
    writeFileSync(shot, makePng(1920, 1080));
    process.env.YAREN_SCREEN_SCALE = "1.25";
    const f = fakeBins({
      grim: `for last; do :; done; cp "${shot}" "$last"`,
    });
    process.env.PATH = `${f.dir}:${ORIGINAL.path}`;

    const c = await captureScreen({ order: ["grim"], maxEdge: 1280 });
    if (!c.ok) throw new Error(`yakalama başarısız: ${c.error}`);
    expect(c.backend).toBe("grim");
    expect(c.width).toBe(1920);
    expect(c.height).toBe(1080);
    expect(c.scale).toBe(1.25); // KDE yolu: YAREN_SCREEN_SCALE / kscreen-doctor, hyprctl değil
    const grimCalls = callsOf(f.log).filter((l) => l.startsWith("grim"));
    expect(grimCalls).toHaveLength(1);
    expect(grimCalls[0]).not.toContain(" -o ");
    expect(grimCalls[0].endsWith(" -")).toBe(false);
    expect(c.tried).toContain("grim: ok");
  });
});
