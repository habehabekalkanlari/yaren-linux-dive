import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectSnapInPcm, isVideoWindow, SnapDetector, syntheticSilencePcm, syntheticSnapPcm } from "../src/snap-detector";
import { fakeYdotool } from "./fake-ydotool";
import { post, startDaemon } from "./helpers";

const ydo = fakeYdotool();
const OFF = { ...ydo.env, YAREN_SCHEDULER: "0", YAREN_SNAP_MIC: "0" };
const PORTS = (p: number): [number, number, number] => [p, p + 1, p + 2];
const WIN_VLC = JSON.stringify({ title: "Big Buck Bunny - VLC media player", app: "vlc", pid: 4321 });
const WIN_CHROME = JSON.stringify({ title: "YouTube - Google Chrome", app: "google-chrome", pid: 4322 });
const WIN_DOLPHIN = JSON.stringify({ title: "home - Dolphin", app: "org.kde.dolphin", pid: 4323 });

const keyCalls = (from: number) => ydo.calls().slice(from).filter((c) => c.startsWith("key "));

describe("Parmak şıklatma — algılama (saf, sahte PCM)", () => {
  test("sentetik şıklatma algılanır; sessizlik algılanmaz", () => {
    const snap = detectSnapInPcm(syntheticSnapPcm());
    expect(snap.detected).toBe(true);
    expect(snap.peak).toBeGreaterThanOrEqual(4000);
    expect(snap.ratio).toBeGreaterThanOrEqual(6);
    const silent = detectSnapInPcm(syntheticSilencePcm());
    expect(silent.detected).toBe(false);
    expect(silent.trigger).toBe(false);
  });

  test("cooldown: tek şıklatma tek tetik; 900 ms sonra tekrar tetiklenir", () => {
    const d = new SnapDetector();
    const frame = syntheticSnapPcm();
    expect(d.push(frame, 1000).trigger).toBe(true);
    expect(d.push(frame, 1300).trigger).toBe(false); // cooldown içinde
    expect(d.push(frame, 2000).trigger).toBe(true); // cooldown geçti
  });

  test("video penceresi: Chrome / VLC / MPV evet; Dolphin / Konsole hayır", () => {
    expect(isVideoWindow({ title: "x", app: "vlc" })).toBe(true);
    expect(isVideoWindow({ title: "x", app: "mpv" })).toBe(true);
    expect(isVideoWindow({ title: "x", app: "google-chrome" })).toBe(true);
    expect(isVideoWindow({ title: "x", app: "chromium" })).toBe(true);
    expect(isVideoWindow({ title: "x", app: "org.kde.dolphin" })).toBe(false);
    expect(isVideoWindow({ title: "x", app: "konsole" })).toBe(false);
  });
});

describe("Kabul: parmak şıklatma → ilk F11, ikinci Esc (VLC)", () => {
  let d: Awaited<ReturnType<typeof startDaemon>>;
  const setup = async () => {
    d = await startDaemon({ port: 14510, providerPorts: PORTS(14520), env: { ...OFF, YAREN_WINDOW_FAKE: WIN_VLC } });
  };

  test("ayar varsayılan kapalı; kapalıyken /snap/test 409 'kapalı' der, tuş gitmez", async () => {
    await setup();
    try {
      expect((await (await fetch(`${d.base}/settings`)).json()).snapEnabled).toBe(false);
      expect((await (await fetch(`${d.base}/snap/status`)).json()).enabled).toBe(false);
      const before = ydo.calls().length;
      const r = await post(d.base, "/snap/test", {});
      expect(r.status).toBe(409);
      const j = await r.json();
      expect(j.status).toBe("ignored");
      expect(j.message).toContain("kapalı");
      expect(keyCalls(before)).toHaveLength(0);
    } finally {
      await d.stop();
    }
  });

  test("ayar açılınca (mikrofon test modunda kapalı) dry-run: sadece plan F11, tuş gitmez", async () => {
    await setup();
    try {
      expect((await post(d.base, "/settings", { snapEnabled: true })).status).toBe(200);
      const st = await (await fetch(`${d.base}/snap/status`)).json();
      expect(st.enabled).toBe(true);
      expect(st.mic.available).toBe(false);
      expect(st.mic.reason).toContain("Mikrofon");
      const before = ydo.calls().length;
      const r = await post(d.base, "/snap/test", {});
      expect(r.status).toBe(200);
      const j = await r.json();
      expect(j.detected).toBe(true);
      expect(j.status).toBe("dry_run");
      expect(j.action).toBe("F11");
      expect(j.plan).toContain("F11");
      expect(j.plan).toContain("vlc");
      expect(keyCalls(before)).toHaveLength(0); // dry-run: gerçek tuş yok
      expect(d.audit().filter((a) => a.eylem === "snap").at(-1).karar).toBe("dry_run");
    } finally {
      await d.stop();
    }
  });

  test("sessiz sahte ses şıklatma sayılmaz (eylem yok)", async () => {
    await setup();
    try {
      await post(d.base, "/settings", { snapEnabled: true });
      const before = ydo.calls().length;
      const r = await post(d.base, "/snap/test", { silence: true });
      expect(r.status).toBe(409);
      const j = await r.json();
      expect(j.detected).toBe(false);
      expect(j.action).toBeNull();
      expect(keyCalls(before)).toHaveLength(0);
    } finally {
      await d.stop();
    }
  });

  test("CANLI: 1. şıklatma F11 (key 87), 2. şıklatma Esc (key 1), 3. tekrar F11", async () => {
    await setup();
    try {
      await post(d.base, "/settings", { snapEnabled: true });
      expect((await post(d.base, "/live", { on: true, confirm: "CANLI" })).status).toBe(200);
      const before = ydo.calls().length;
      const r1 = await (await post(d.base, "/snap/test", {})).json();
      expect(r1.status).toBe("executed");
      expect(r1.action).toBe("F11");
      expect(keyCalls(before)).toEqual(["key 87:1 87:0"]);
      const r2 = await (await post(d.base, "/snap/test", {})).json();
      expect(r2.status).toBe("executed");
      expect(r2.action).toBe("Esc");
      expect(keyCalls(before)).toEqual(["key 87:1 87:0", "key 1:1 1:0"]);
      const r3 = await (await post(d.base, "/snap/test", {})).json();
      expect(r3.action).toBe("F11");
      const keys = keyCalls(before);
      expect(keys).toHaveLength(3);
      expect(keys[2]).toBe("key 87:1 87:0");
      const aud = d.audit().filter((a) => a.eylem === "snap" && a.karar === "auto");
      expect(aud.at(-1).sonuc).toContain("F11");
      await post(d.base, "/live", { on: false });
    } finally {
      await d.stop();
    }
  });
});

describe("Kabul: parmak şıklatma — pencere kuralları (Chrome / video değil / okunamadı)", () => {
  test("Chrome penceresi video sayılır → CANLI F11 gider", async () => {
    const d = await startDaemon({ port: 14512, providerPorts: PORTS(14523), env: { ...OFF, YAREN_WINDOW_FAKE: WIN_CHROME } });
    try {
      await post(d.base, "/settings", { snapEnabled: true });
      expect((await post(d.base, "/live", { on: true, confirm: "CANLI" })).status).toBe(200);
      const before = ydo.calls().length;
      const j = await (await post(d.base, "/snap/test", {})).json();
      expect(j.status).toBe("executed");
      expect(j.action).toBe("F11");
      expect(keyCalls(before)).toEqual(["key 87:1 87:0"]);
      await post(d.base, "/live", { on: false });
    } finally {
      await d.stop();
    }
  });

  test("video olmayan pencere (Dolphin): şıklatma yok sayılır, tuş gitmez", async () => {
    const d = await startDaemon({ port: 14513, providerPorts: PORTS(14526), env: { ...OFF, YAREN_WINDOW_FAKE: WIN_DOLPHIN } });
    try {
      await post(d.base, "/settings", { snapEnabled: true });
      expect((await post(d.base, "/live", { on: true, confirm: "CANLI" })).status).toBe(200);
      const before = ydo.calls().length;
      const r = await post(d.base, "/snap/test", {});
      expect(r.status).toBe(409);
      const j = await r.json();
      expect(j.status).toBe("ignored");
      expect(j.message).toContain("video değil");
      expect(keyCalls(before)).toHaveLength(0);
      await post(d.base, "/live", { on: false });
    } finally {
      await d.stop();
    }
  });

  test("aktif pencere okunamazsa: 'Pencere okunamadı', tuş gitmez", async () => {
    const d = await startDaemon({ port: 14514, providerPorts: PORTS(14529), env: { ...OFF, YAREN_WINDOW_FAKE: "none" } });
    try {
      await post(d.base, "/settings", { snapEnabled: true });
      const before = ydo.calls().length;
      const r = await post(d.base, "/snap/test", {});
      expect(r.status).toBe(409);
      const j = await r.json();
      expect(j.message).toContain("Pencere okunamadı");
      expect(keyCalls(before)).toHaveLength(0);
    } finally {
      await d.stop();
    }
  });
});

describe("Kabul: mikrofon yok / sahte mikrofon", () => {
  test("mikrofon kaynağı açılamazsa daemon çökmez: 'Mikrofon bulunamadı' der", async () => {
    const d = await startDaemon({
      port: 14515,
      providerPorts: PORTS(14532),
      env: { ...ydo.env, YAREN_SCHEDULER: "0", YAREN_WINDOW_FAKE: WIN_VLC, YAREN_MIC_CMD: JSON.stringify(["/nonexistent/yaren-mic"]) },
    });
    try {
      expect((await post(d.base, "/settings", { snapEnabled: true })).status).toBe(200);
      let st: any = null;
      for (let i = 0; i < 30; i++) {
        st = await (await fetch(`${d.base}/snap/status`)).json();
        if (String(st.mic.reason).includes("Mikrofon bulunamadı")) break;
        await Bun.sleep(100);
      }
      expect(st.mic.available).toBe(false);
      expect(st.mic.reason).toContain("Mikrofon bulunamadı");
      const h = await (await fetch(`${d.base}/health`)).json();
      expect(h.ok).toBe(true); // çökmedi
      await post(d.base, "/settings", { snapEnabled: false });
    } finally {
      await d.stop();
    }
  });

  test("sahte mikrofon PCM akıtınca: şıklatma algılanır → CANLI F11 gider", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yaren-mic-"));
    const mic = join(dir, "fake-mic.ts");
    writeFileSync(
      mic,
      `
const sr = 16000;
const pcm = new Int16Array(Math.round(sr * 0.3));
let seed = 12345;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round((rnd() * 2 - 1) * 300);
const start = Math.round(sr * 0.1);
const len = Math.round(sr * 0.025);
for (let i = start; i < Math.min(pcm.length, start + len); i++) pcm[i] = Math.round((rnd() * 2 - 1) * 20000);
process.stdout.write(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength));
setInterval(() => {}, 10000);
`,
    );
    const d = await startDaemon({
      port: 14516,
      providerPorts: PORTS(14535),
      env: { ...ydo.env, YAREN_SCHEDULER: "0", YAREN_WINDOW_FAKE: WIN_VLC, YAREN_MIC_CMD: JSON.stringify(["bun", mic]) },
    });
    try {
      expect((await post(d.base, "/live", { on: true, confirm: "CANLI" })).status).toBe(200);
      const before = ydo.calls().length;
      expect((await post(d.base, "/settings", { snapEnabled: true })).status).toBe(200);
      let keys: string[] = [];
      for (let i = 0; i < 60 && keys.length === 0; i++) {
        await Bun.sleep(100);
        keys = keyCalls(before);
      }
      expect(keys).toContain("key 87:1 87:0"); // sahte mikrofon → gerçek F11 yolu
      const st = await (await fetch(`${d.base}/snap/status`)).json();
      expect(st.mic.available).toBe(true);
      expect(st.mic.source).toBe("bun");
      await post(d.base, "/live", { on: false });
      await post(d.base, "/settings", { snapEnabled: false });
      const st2 = await (await fetch(`${d.base}/snap/status`)).json();
      expect(st2.mic.available).toBe(false); // kapatınca mikrofon durur
    } finally {
      await d.stop();
    }
  });
});
