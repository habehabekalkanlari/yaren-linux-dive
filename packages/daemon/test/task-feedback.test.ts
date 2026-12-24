import { describe, expect, test } from "bun:test";
import { createTaskFeedback } from "../src/task-feedback";

function setup(known: string[] = ["s1"]) {
  const c = {
    addMessage: [] as any[],
    touched: [] as any[],
    changed: 0,
    broadcasts: [] as { ev: string; data: any }[],
    said: [] as string[],
  };
  let nextId = 100;
  const sessions = {
    get: (id: string) => (known.includes(id) ? { id } : null),
    addMessage: (session: string, role: string, text: string, meta?: { kind?: string }) => {
      c.addMessage.push({ session, role, text, meta });
      return nextId++;
    },
    touch: (id: string, unread?: boolean) => void c.touched.push({ id, unread }),
    changed: () => void c.changed++,
  };
  const feedback = createTaskFeedback({
    sessions,
    broadcast: (ev, data) => void c.broadcasts.push({ ev, data }),
    sayOut: (t) => void c.said.push(t),
  });
  return { feedback, c };
}

describe("task-feedback — expiredMessage, publishSessionStep, present* payload'ları", () => {
  test("expiredMessage: adım yoksa base, varsa '<adım>. adımda durdum abi: <base>'", () => {
    const { feedback } = setup();
    expect(feedback.expiredMessage("Onay süresi doldu, basmadım abi.", null)).toBe("Onay süresi doldu, basmadım abi.");
    expect(feedback.expiredMessage("Onay süresi doldu, basmadım abi.", 3)).toBe("3. adımda durdum abi: Onay süresi doldu, basmadım abi.");
    expect(feedback.expiredMessage("x", 0)).toBe("x"); // 0 falsy → base
  });

  test("publishSessionStep (bilinen oturum): mesaj eklenir, broadcast+sayOut, touch/changed sırası", () => {
    const { feedback, c } = setup();
    const before = Date.now();
    feedback.publishSessionStep("s1", "adım metni", "deny");
    const after = Date.now();

    expect(c.addMessage).toEqual([{ session: "s1", role: "step", text: "adım metni", meta: { kind: "deny" } }]);
    expect(c.broadcasts.length).toBe(1);
    expect(c.broadcasts[0].ev).toBe("step");
    expect(c.broadcasts[0].data).toMatchObject({ session: "s1", id: 100, text: "adım metni", kind: "deny" });
    expect(typeof c.broadcasts[0].data.at).toBe("number");
    expect(c.broadcasts[0].data.at).toBeGreaterThanOrEqual(before);
    expect(c.broadcasts[0].data.at).toBeLessThanOrEqual(after);
    expect(c.touched).toEqual([{ id: "s1", unread: true }]);
    expect(c.changed).toBe(1);
    expect(c.said).toEqual(["adım metni"]);
  });

  test("publishSessionStep (oturum yok/null): broadcast yok ama sayOut yine çağrılır", () => {
    const { feedback, c } = setup();
    feedback.publishSessionStep(null, "mesaj", "info");
    feedback.publishSessionStep("yok", "mesaj2", "info");
    expect(c.addMessage).toEqual([]);
    expect(c.broadcasts).toEqual([]);
    expect(c.touched).toEqual([]);
    expect(c.changed).toBe(0);
    expect(c.said).toEqual(["mesaj", "mesaj2"]);
  });

  test("presentTaskStep: bilinen oturumda id mesajdan gelir, sayOut çağrılmaz; varsayılan kind 'info'", () => {
    const { feedback, c } = setup();
    feedback.presentTaskStep("s1", "zincir adımı");
    expect(c.addMessage).toEqual([{ session: "s1", role: "step", text: "zincir adımı", meta: { kind: "info" } }]);
    expect(c.broadcasts.length).toBe(1);
    expect(c.broadcasts[0].ev).toBe("step");
    expect(c.broadcasts[0].data).toMatchObject({ session: "s1", id: 100, text: "zincir adımı", kind: "info" });
    expect(c.touched).toEqual([{ id: "s1", unread: true }]);
    expect(c.changed).toBe(1);
    expect(c.said).toEqual([]); // presentTaskStep seslendirmez
  });

  test("presentTaskStep: oturum yoksa broadcast id:0 ile yayınlanır; özel kind korunur", () => {
    const { feedback, c } = setup();
    feedback.presentTaskStep(null, "yayın", "action");
    expect(c.addMessage).toEqual([]);
    expect(c.broadcasts.length).toBe(1);
    expect(c.broadcasts[0]).toMatchObject({ ev: "step", data: { session: null, id: 0, text: "yayın", kind: "action" } });
    expect(c.said).toEqual([]);

    feedback.presentTaskStep("yok", "yayın2", "deny");
    expect(c.broadcasts.at(-1).data).toMatchObject({ session: "yok", id: 0, text: "yayın2", kind: "deny" });
  });

  test("presentConfirmReply: approved → kind 'action'; diğer → 'deny'; press/type sarmalayıcıları aynı yolu kullanır", () => {
    const approved = setup();
    approved.feedback.presentConfirmReply({ session: "s1", message: "bastım", outcome: "approved" } as any);
    expect(approved.c.broadcasts[0].data).toMatchObject({ session: "s1", text: "bastım", kind: "action", id: 100 });
    expect(approved.c.said).toEqual(["bastım"]);

    const denied = setup();
    denied.feedback.presentConfirmReply({ session: "s1", message: "vazgeçildi", outcome: "denied" } as any);
    expect(denied.c.broadcasts[0].data).toMatchObject({ session: "s1", text: "vazgeçildi", kind: "deny" });

    const press = setup();
    press.feedback.presentPressReply({ session: "s1", message: "press ok", outcome: "approved" } as any);
    expect(press.c.broadcasts[0].data).toMatchObject({ text: "press ok", kind: "action" });

    const type = setup();
    type.feedback.presentTypeReply({ session: "s1", message: "type yok", outcome: "expired" } as any);
    expect(type.c.broadcasts[0].data).toMatchObject({ text: "type yok", kind: "deny" });
    expect(type.c.said).toEqual(["type yok"]);
  });
});
