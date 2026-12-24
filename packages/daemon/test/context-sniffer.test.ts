import { afterAll, describe, expect, test } from "bun:test";
// (Görev 1 — context-sniffer testleri; aşağıda Görev 1 daemon/LLM enjeksiyonu testleri de var)
import { mkdtempSync, readlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cwdOfPid, readGitBranchFast, sniffContext, startWindowWatcher, stopWindowWatcher } from "../src/context-sniffer";
import { fakeYdotool } from "./fake-ydotool";
import { fakeOllama, makeRepo, post, readSse, startDaemon } from "./helpers";

const ydo = fakeYdotool();
// YAREN_PRIMARY_SELECTION="": testler gerçek pano/seçimi okumaz (ortamdan bağımsız).
const OFF = { ...ydo.env, YAREN_SCHEDULER: "0", YAREN_PRIMARY_SELECTION: "" };

/** /proc/<pid>/cwd erişilebilir mi? (Linux dışı/kısıtlı ortamlarda testler atlanır) */
const PROC_OK = (() => {
  try {
    readlinkSync("/proc/self/cwd");
    return true;
  } catch {
    return false;
  }
})();
const PROC_SKIP = PROC_OK ? "" : " [SKIP: /proc/<pid>/cwd erişimi yok]";

/** Canlı KWin watcher bağımlılığı: KDE Wayland + gdbus/journalctl + KWin D-Bus betikleme. */
const KW = (() => {
  if (process.env.XDG_SESSION_TYPE !== "wayland") return { ok: false, why: "Wayland değil" };
  if (!(process.env.XDG_CURRENT_DESKTOP || "").toUpperCase().includes("KDE")) return { ok: false, why: "KDE/KWin masaüstü değil" };
  if (!Bun.which("gdbus") || !Bun.which("journalctl")) return { ok: false, why: "gdbus/journalctl yok" };
  try {
    const r = Bun.spawnSync(
      ["gdbus", "call", "--session", "--dest", "org.freedesktop.DBus", "--object-path", "/org/freedesktop/DBus", "--method", "org.freedesktop.DBus.NameHasOwner", "org.kde.KWin"],
      { stdout: "pipe", stderr: "ignore", timeout: 2000 },
    );
    if (!r.stdout.toString().includes("true")) return { ok: false, why: "org.kde.KWin D-Bus servisi yok" };
  } catch {
    return { ok: false, why: "KWin D-Bus sorgusu başarısız" };
  }
  return { ok: true, why: "" };
})();
const KW_SKIP = KW.ok ? "" : ` [SKIP: canlı KWin watcher yok — ${KW.why}]`;

/** Verilen cwd'de yaşayan bir süreç başlat (pencere sürecini taklit eder). */
function spawnIn(cwd: string) {
  const proc = Bun.spawn(["/bin/sleep", "60"], { cwd, stdout: "ignore", stderr: "ignore" });
  return { pid: proc.pid, kill: () => { try { proc.kill(); } catch { /* süreç zaten kapanmış olabilir */ } } };
}

describe("Görev 1 — context-sniffer: /proc cwd + git + seçim", () => {
  test.skipIf(!PROC_OK)("cwdOfPid: süreç nerede başlatıldıysa orası; sh'de cd edilince yeni dizin; geçersiz pid → ''" + PROC_SKIP, async () => {
    const repo = makeRepo({ "a.txt": "x\n" });
    const proj = spawnIn(repo); // VS Code proje kökünde açılmış gibi
    const other = mkdtempSync(join(tmpdir(), "yaren-sh-"));
    const target = mkdtempSync(join(tmpdir(), "yaren-cd-"));
    const sh = Bun.spawn(["/bin/sh", "-c", `cd ${JSON.stringify(target)} && exec sleep 60`], { cwd: other, stdout: "ignore", stderr: "ignore" });
    try {
      expect(cwdOfPid(proj.pid)).toBe(repo);
      // kabuk cd'yi çalıştırıp exec etsin (spawn anında henüz cd etmemiş olabilir)
      for (let i = 0; i < 40 && cwdOfPid(sh.pid) !== target; i++) await Bun.sleep(50);
      expect(cwdOfPid(sh.pid)).toBe(target); // terminalde cd → /proc/<pid>/cwd yeni dizin
      expect(cwdOfPid(0)).toBe("");
      expect(cwdOfPid(999999)).toBe("");
    } finally {
      proj.kill();
      try { sh.kill(); } catch { /* süreç zaten kapanmış olabilir */ }
    }
  });

  test("readGitBranchFast: repo dalı; repo değilse ''", () => {
    const repo = makeRepo({ "a.txt": "x\n" });
    expect(readGitBranchFast(repo)).toBe("main");
    expect(readGitBranchFast(mkdtempSync(join(tmpdir(), "yaren-norepo-")))).toBe("");
  });

  test.skipIf(!PROC_OK)("repo cwd'li süreç: cwd + gitBranch + dirtyFiles döner; repo değilse git alanları yok" + PROC_SKIP, async () => {
    const repo = makeRepo({ "a.txt": "ilk\n" });
    writeFileSync(join(repo, "a.txt"), "değişti\n");
    writeFileSync(join(repo, "yeni.txt"), "y\n");
    const proj = spawnIn(repo);
    try {
      const win = { title: "a.txt - Visual Studio Code", appClass: "code", pid: proj.pid };
      let p = await sniffContext({ window: win, gitBudgetMs: 100, selectedText: "" });
      for (let i = 0; i < 150 && !(p.dirtyFiles && p.dirtyFiles.length >= 2); i++) {
        await Bun.sleep(100);
        p = await sniffContext({ window: win, gitBudgetMs: 100, selectedText: "" });
      }
      expect(p.windowTitle).toBe("a.txt - Visual Studio Code");
      expect(p.appClass).toBe("code");
      expect(p.pid).toBe(proj.pid);
      expect(p.cwd).toBe(repo);
      expect(p.selectedText).toBe("");
      expect(p.gitBranch).toBe("main");
      expect(p.dirtyFiles?.some((l) => l.includes("a.txt"))).toBe(true);
      expect(p.dirtyFiles?.some((l) => l.includes("yeni.txt"))).toBe(true);
    } finally {
      proj.kill();
    }
    const dir = mkdtempSync(join(tmpdir(), "yaren-term-"));
    const term = spawnIn(dir);
    try {
      const p = await sniffContext({ window: { title: "zsh", appClass: "konsole", pid: term.pid }, selectedText: "" });
      expect(p.cwd).toBe(dir);
      expect("gitBranch" in p).toBe(false);
      expect("dirtyFiles" in p).toBe(false);
    } finally {
      term.kill();
    }
  });
});

describe("Görev 1 — canlı masaüstü: pencere (KWin watcher) + <30ms sıcak yol", () => {
  afterAll(async () => {
    await stopWindowWatcher();
  });

  test.skipIf(!KW.ok)("aktif pencere + cwd tutarlı; sıcak çağrı ortalaması <30ms" + KW_SKIP, async () => {
    await startWindowWatcher();
    let p = await sniffContext({ waitWindowMs: 4000 });
    for (let i = 0; i < 40 && p.pid === 0; i++) {
      await Bun.sleep(150);
      p = await sniffContext({ waitWindowMs: 500 });
    }
    expect(p.pid).toBeGreaterThan(0); // bu masaüstünde açık bir pencere var
    expect(p.windowTitle.length).toBeGreaterThan(0);
    expect(p.windowTitle.startsWith("Pencere okunamadı")).toBe(false);
    expect(typeof p.appClass).toBe("string");
    expect(typeof p.selectedText).toBe("string");
    expect(typeof p.timestamp).toBe("number");
    let direct = "";
    try { direct = readlinkSync(`/proc/${p.pid}/cwd`); } catch { /* /proc erişilemezse direct boş kalır */ }
    expect(p.cwd).toBe(direct);

    // sıcak yol: watcher + git önbelleği hazır; 6 çağrının ortalaması
    const times: number[] = [];
    for (let i = 0; i < 6; i++) {
      const t0 = performance.now();
      await sniffContext();
      times.push(performance.now() - t0);
    }
    const avg = times.reduce((a, b) => a + b, 0) / times.length;
    expect(avg).toBeLessThan(30);
  });
});

describe("Görev 1 — pencere okunamazsa uydurma yok; bağlam LLM'e enjekte edilir", () => {
  test("Wayland değilse 'Pencere okunamadı', pid 0, cwd boş, git alanı yok", async () => {
    const d = await startDaemon({ port: 14301, providerPorts: [14311, 14312, 14313], env: { ...OFF, XDG_SESSION_TYPE: "x11" } });
    try {
      const p = await (await fetch(`${d.base}/context/sniff`)).json();
      expect(p.windowTitle).toStartWith("Pencere okunamadı");
      expect(p.appClass).toBe("");
      expect(p.pid).toBe(0);
      expect(p.cwd).toBe("");
      expect(p.selectedText).toBe("");
      expect("gitBranch" in p).toBe(false);
    } finally {
      await d.stop();
    }
  });

  test("daemon /context/sniff: canlı pencere + cwd; sohbet ve /ekran sistem isteminde Bağlam bloğu var", async () => {
    const fake = fakeOllama(14321, { reply: "Tamam." });
    const d = await startDaemon({ port: 14302, providerPorts: [14321, 14322, 14323], env: OFF });
    try {
      let p: any = null;
      for (let i = 0; i < 60; i++) {
        p = await (await fetch(`${d.base}/context/sniff`)).json();
        if (p.pid > 0) break;
        await Bun.sleep(150);
      }
      expect(p.windowTitle.length).toBeGreaterThan(0);
      expect(typeof p.cwd).toBe("string");
      if (p.pid > 0) {
        let direct = "";
        try { direct = readlinkSync(`/proc/${p.pid}/cwd`); } catch { /* /proc erişilemezse direct boş kalır */ }
        expect(p.cwd).toBe(direct);
      }

      const { session } = await (await post(d.base, "/sessions", { title: "bağlam" })).json();
      await readSse(await post(d.base, "/chat/stream", { session: session.id, text: "selam" }));
      const sys = fake.bodies.at(-1)!.messages[0].content as string;
      expect(sys).toContain("Bağlam (context-sniffer");
      expect(sys).toContain("- Pencere: ");
      expect(sys).toContain("- CWD: ");
      expect(sys).toContain("- Seçili metin: ");

      await readSse(await post(d.base, "/chat/stream", { session: session.id, text: "/ekran" }));
      const sys2 = fake.bodies.at(-1)!.messages[0].content as string;
      expect(sys2).toContain("Bağlam (context-sniffer");
    } finally {
      await d.stop();
      fake.stop();
    }
  });
});

