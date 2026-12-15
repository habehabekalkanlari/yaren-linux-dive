import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Sahte ydotool: gerçek fareyi OYNATMAZ, her çağrıyı dosyaya yazar. */
export function fakeYdotool() {
  const dir = mkdtempSync(join(tmpdir(), "yaren-ydo-"));
  const log = join(dir, "calls.log");
  const bin = join(dir, "ydotool");
  const sock = join(dir, "sock");
  writeFileSync(bin, `#!/bin/sh\necho "$*" >> "${log}"\n`);
  chmodSync(bin, 0o755);
  writeFileSync(sock, "");
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : []);
  return {
    env: { YAREN_YDOTOOL_BIN: bin, YDOTOOL_SOCKET: sock },
    calls,
    /** Durum yoklaması ("mousemove -x 0 -y 0" — göreli sıfır, imleç oynamaz) hariç gerçek girdiler */
    realInput: () => calls().filter((c) => c !== "mousemove -x 0 -y 0"),
  };
}

export async function waitPending(base: string): Promise<string> {
  for (let i = 0; i < 100; i++) {
    const p = await (await fetch(`${base}/permissions`)).json();
    if (p.pending[0]?.id) return p.pending[0].id;
    await Bun.sleep(50);
  }
  throw new Error("izin kartı gelmedi");
}
