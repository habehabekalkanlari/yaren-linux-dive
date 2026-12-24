import { describe, expect, test } from "bun:test";
import { createChatSpeak } from "../src/chat-speak";

function setup() {
  const presence: string[] = [];
  const said: string[] = [];
  const speak = createChatSpeak({
    setPresence: (m) => void presence.push(m),
    sayOut: (t) => void said.push(t),
  });
  return { speak, presence, said };
}

describe("chat-speak — start/event/end, tampon temizliği ve presence çağrıları", () => {
  test("start → token biriktirme → done: birleşik metin sayOut'a gider, presence voice→idle, tampon silinir", () => {
    const { speak, presence, said } = setup();
    speak.start("s1");
    expect(presence).toEqual(["voice"]);
    speak.event("s1", "token", { text: "mer" });
    speak.event("s1", "token", { text: "haba" });
    expect(said).toEqual([]); // done gelmeden okunmaz
    speak.event("s1", "done", { reason: "stop" });
    expect(said).toEqual(["merhaba"]);
    expect(presence).toEqual(["voice", "idle"]);
    // tampon temizlendi: sonraki olaylar yok sayılır
    speak.event("s1", "token", { text: "artık" });
    speak.event("s1", "done", {});
    expect(said).toEqual(["merhaba"]);
  });

  test("done'da metin boşsa sayOut çağrılmaz; kapanış yine yapılır", () => {
    const { speak, presence, said } = setup();
    speak.start("s1");
    speak.event("s1", "token", { text: "   " });
    speak.event("s1", "done", {});
    expect(said).toEqual([]);
    expect(presence).toEqual(["voice", "idle"]);
  });

  test("çoklu oturum: biri bitince presence idle olmaz, ikisi de bitince olur; tamponlar karışmaz", () => {
    const { speak, presence, said } = setup();
    speak.start("s1");
    speak.start("s2");
    speak.event("s1", "token", { text: "bir" });
    speak.event("s2", "token", { text: "iki" });
    speak.event("s1", "done", {});
    expect(said).toEqual(["bir"]);
    expect(presence).toEqual(["voice", "voice"]); // s2 hâlâ açık → idle yok
    speak.event("s2", "done", {});
    expect(said).toEqual(["bir", "iki"]);
    expect(presence).toEqual(["voice", "voice", "idle"]);
  });

  test("error olayı: mesaj varsa onu, yoksa varsayılan mesajı söyler; tampon temizlenir", () => {
    const { speak, presence, said } = setup();
    speak.start("s1");
    speak.event("s1", "token", { text: "yarım" });
    speak.event("s1", "error", { message: "model koptu" });
    expect(said).toEqual(["model koptu"]);
    expect(presence).toEqual(["voice", "idle"]);

    speak.start("s2");
    speak.event("s2", "error", {});
    expect(said.at(-1)).toBe("olmadı abi, bak");
    expect(presence.at(-1)).toBe("idle");
  });

  test("no_model olayı 'Model yok' der ve kapatır", () => {
    const { speak, presence, said } = setup();
    speak.start("s1");
    speak.event("s1", "no_model", {});
    expect(said).toEqual(["Model yok"]);
    expect(presence).toEqual(["voice", "idle"]);
  });

  test("bilinmeyen olaylar tamponu bitirmez; start edilmemiş oturumun olayı yok sayılır", () => {
    const { speak, presence, said } = setup();
    speak.event("yok", "done", {});
    expect(said).toEqual([]);
    expect(presence).toEqual([]);

    speak.start("s1");
    speak.event("s1", "token", { text: "a" });
    speak.event("s1", "usage", { prompt: 1 });
    speak.event("s1", "reasoning", { text: "düşünme" });
    speak.event("s1", "token", { text: "b" });
    speak.event("s1", "done", {});
    expect(said).toEqual(["ab"]);
    expect(presence).toEqual(["voice", "idle"]);
  });

  test("ayrı createChatSpeak örnekleri izoledir", () => {
    const a = setup();
    const b = setup();
    a.speak.start("s1");
    a.speak.event("s1", "token", { text: "A" });
    b.speak.event("s1", "done", {});
    expect(b.said).toEqual([]);
    a.speak.event("s1", "done", {});
    expect(a.said).toEqual(["A"]);
  });
});
