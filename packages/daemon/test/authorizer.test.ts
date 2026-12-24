import { describe, expect, test } from "bun:test";
import { createAuthorizer, TicketStore } from "../src/auth";

const TOKEN = "test-token-abc123";

function setup() {
  const valid = new Set(["t-1", "t-2"]);
  const consumed: string[] = [];
  const tickets = {
    consume: (t: string) => {
      consumed.push(t);
      if (!valid.has(t)) return false;
      valid.delete(t); // tek kullanım
      return true;
    },
  };
  const auth = createAuthorizer({ token: TOKEN, tickets });
  return { auth, consumed };
}

const req = (authorization?: string) =>
  new Request("http://127.0.0.1:4096/sessions", { headers: authorization === undefined ? {} : { authorization } });
const url = (q = "") => new URL("http://127.0.0.1:4096/events" + q);

describe("auth authorizer — token ve ticket doğrulaması", () => {
  test("doğru token kabul edilir; Bearer öneki büyük/küçük harf ve boşluk varyasyonları", () => {
    const { auth } = setup();
    expect(auth.authorized(req(`Bearer ${TOKEN}`), url(), false)).toBe(true);
    expect(auth.authorized(req(`bearer ${TOKEN}`), url(), false)).toBe(true);
    expect(auth.authorized(req(`BEARER ${TOKEN}`), url(), false)).toBe(true);
    expect(auth.authorized(req(`BeArEr    ${TOKEN}   `), url(), false)).toBe(true);
    expect(auth.authorized(req(`  Bearer ${TOKEN}  `), url(), false)).toBe(true);
  });

  test("yanlış token, eksik token ve geçersiz şemalar reddedilir", () => {
    const { auth } = setup();
    expect(auth.authorized(req("Bearer yanlis-token"), url(), false)).toBe(false);
    expect(auth.authorized(req(`Bearer ${TOKEN.toUpperCase()}`), url(), false)).toBe(false);
    expect(auth.authorized(req(), url(), false)).toBe(false);
    expect(auth.authorized(req(""), url(), false)).toBe(false);
    expect(auth.authorized(req("Bearer"), url(), false)).toBe(false);
    expect(auth.authorized(req("Bearer    "), url(), false)).toBe(false);
    expect(auth.authorized(req(`Basic ${TOKEN}`), url(), false)).toBe(false);
    expect(auth.authorized(req(`Token ${TOKEN}`), url(), false)).toBe(false);
  });

  test("bearerToken: trim edilmiş token döner; geçersizde null", () => {
    const { auth } = setup();
    expect(auth.bearerToken(req(`Bearer   ${TOKEN}  `))).toBe(TOKEN);
    expect(auth.bearerToken(req("bearer x"))).toBe("x");
    expect(auth.bearerToken(req("Bearer"))).toBeNull();
    expect(auth.bearerToken(req())).toBeNull();
    expect(auth.bearerToken(req("Basic abc"))).toBeNull();
  });

  test("ticket: yalnızca ticketAllowed ise kabul edilir, tek kullanımlıktır; izin yoksa hiç tüketilmez", () => {
    const { auth, consumed } = setup();

    // izin yokken geçerli ticket bile reddedilir ve tüketilmez
    expect(auth.authorized(req(), url("?ticket=t-1"), false)).toBe(false);
    expect(consumed).toEqual([]);

    // izinliyken kabul + tüketim
    expect(auth.authorized(req(), url("?ticket=t-1"), true)).toBe(true);
    expect(consumed).toEqual(["t-1"]);
    // aynı ticket ikinci kez geçmez
    expect(auth.authorized(req(), url("?ticket=t-1"), true)).toBe(false);

    // geçersiz / eksik ticket
    expect(auth.authorized(req(), url("?ticket=yok"), true)).toBe(false);
    expect(auth.authorized(req(), url(), true)).toBe(false);
  });

  test("geçerli Bearer token varsa ticketAllowed false olsa da kabul edilir", () => {
    const { auth, consumed } = setup();
    expect(auth.authorized(req(`Bearer ${TOKEN}`), url("?ticket=t-1"), false)).toBe(true);
    expect(consumed).toEqual([]);
  });

  test("gerçek TicketStore ile tek kullanım doğrulanır", () => {
    const tickets = new TicketStore(60_000);
    const { ticket } = tickets.issue();
    const auth = createAuthorizer({ token: TOKEN, tickets });
    expect(auth.authorized(req(), url(`?ticket=${ticket}`), true)).toBe(true);
    expect(auth.authorized(req(), url(`?ticket=${ticket}`), true)).toBe(false);
  });

  test("yetkiYok: 401, JSON gövde ve güvenlik header'ları birebir", async () => {
    const { auth } = setup();
    const res = auth.yetkiYok();
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toBe(JSON.stringify({ error: "yetki yok" }));
  });
});
