import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { parseComposer } from "../src/composer";
import { localFetch } from "../src/config";
import { redact } from "../src/redact";
import { commandTouchesDenied, isDeniedPath } from "../src/security";
import { extractActions } from "../src/agent";

describe("güvenlik birimleri", () => {
  test("DENY yolları", () => {
    for (const p of ["~/.ssh/id_rsa", "~/.config/kwinrc", "~/.gnupg", `${homedir()}/.ssh`, "/tmp/proje/.env", "x/.env.local"]) expect(isDeniedPath(p)).toBe(true);
    for (const p of ["~/Yaren-Worktrees/a/repo/src/a.ts", "/tmp/env.ts", "~/.configure"]) expect(isDeniedPath(p)).toBe(false);
  });

  test("komutta DENY yolu yakalanır", () => {
    expect(commandTouchesDenied("cat ~/.ssh/id_rsa")).not.toBeNull();
    expect(commandTouchesDenied("cat $HOME/.config/x")).not.toBeNull();
    expect(commandTouchesDenied("cd ~ && cat .ssh/id_rsa")).not.toBeNull();
    expect(commandTouchesDenied("source .env")).not.toBeNull();
    expect(commandTouchesDenied("git status")).toBeNull();
  });

  test("sırlar maskelenir", () => {
    const s = redact("key sk-proj-abcdefghijklmnop1234 ghp_abcdefghijklmnopqrstuvwxyz12 password=hunter22 Bearer abc.def.ghijklmnop");
    expect(s).not.toContain("abcdefghijklmnop1234");
    expect(s).not.toContain("hunter22");
    expect(s).not.toContain("ghp_abc");
    expect(s).toContain("[GİZLİ]");
  });

  test("localFetch yalnızca izinli yerel portlar", async () => {
    await expect(localFetch("https://api.openai.com/v1/models")).rejects.toThrow("Engellendi");
    await expect(localFetch("http://127.0.0.1:22/")).rejects.toThrow("Engellendi");
    await expect(localFetch("http://192.168.1.6:11434/")).rejects.toThrow("Engellendi");
  });
});

describe("composer", () => {
  test("/komut $beceri #not @dosya ayrıştırılır", () => {
    const p = parseComposer('/ekran şuna bak $ozet #acil #"uzun not" @~/.ssh/id_rsa 42 #3', null);
    expect(p.command?.name).toBe("ekran");
    expect(p.skills.map((s) => s.name)).toEqual(["ozet"]);
    expect(p.notes).toEqual(["uzun not", "acil"]);
    expect(p.files[0].content).toBeNull();
    expect(p.files[0].error).toContain("yasak");
  });

  test("eylem blokları doğrulanır", () => {
    const { actions, invalid } = extractActions(
      '```action\n{"action":"click","x":1,"y":2}\n```\n```action\n{"action":"rm","x":1}\n```\n```action\nbozuk\n```',
    );
    expect(actions).toHaveLength(1);
    expect(invalid).toBe(2);
  });
});
