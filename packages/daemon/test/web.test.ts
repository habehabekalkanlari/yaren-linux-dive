import { describe, expect, test } from "bun:test";
import { describe as describeAction, validateAction } from "../src/actions";
import { fetchWeather, unwrapDdgUrl, webSearch } from "../src/web";

/** Testte ağ yok: fetch yerine sabit cevap döndüren sahte fonksiyon. */
function fakeFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>): typeof fetch {
  return (async (input: any, init?: RequestInit) => handler(String(input), init)) as unknown as typeof fetch;
}

const wttr = {
  current_condition: [
    {
      temp_C: "13",
      FeelsLikeC: "10",
      humidity: "74",
      windspeedKmph: "12",
      lang_tr: [{ value: "Parçalı bulutlu" }],
    },
  ],
};

const ddgHtml = `
<div class="result results_links">
  <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fbir&amp;rut=abc">Bir &amp; <b>Başlık</b></a>
  <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fbir">Birinci <b>özet</b> metni.</a>
</div>
<div class="result results_links">
  <a rel="nofollow" class="result__a" href="https://ornek.test/iki">İkinci başlık</a>
  <a class="result__snippet" href="https://ornek.test/iki">İkinci özet.</a>
</div>
<div class="result results_links">
  <a rel="nofollow" class="result__a" href="https://ornek.test/uc">Üçüncü başlık</a>
  <a class="result__snippet" href="https://ornek.test/uc">Üçüncü özet.</a>
</div>
`;

describe("web — hava durumu (wttr.in)", () => {
  test("şehir, sıcaklık, hissedilen, açıklama, nem ve rüzgar tek satırda", async () => {
    let seen = "";
    const msg = await fetchWeather(
      "Ankara",
      fakeFetch((url) => {
        seen = url;
        return Response.json(wttr);
      }),
    );
    expect(seen).toBe("https://wttr.in/Ankara?format=j1");
    expect(msg).toBe("Ankara: 13°C (hissedilen 10°C), Parçalı bulutlu, nem %74, rüzgar 12 km/sa");
  });

  test("açıklama yoksa fazladan virgül bırakmaz; boş şehir Istanbul'a düşer", async () => {
    const msg = await fetchWeather(
      "   ",
      fakeFetch(() => Response.json({ current_condition: [{ temp_C: "5", FeelsLikeC: "3", humidity: "90", windspeedKmph: "4" }] })),
    );
    expect(msg).toBe("Istanbul: 5°C (hissedilen 3°C), nem %90, rüzgar 4 km/sa");
  });

  test("HTTP hatası gerçek hatayı verir (cevap uydurulmaz)", async () => {
    await expect(fetchWeather("X", fakeFetch(() => new Response("yok", { status: 503 })))).rejects.toThrow("wttr.in HTTP 503");
  });

  test("gövde beklenen biçimde değilse açık hata", async () => {
    await expect(fetchWeather("X", fakeFetch(() => Response.json({ current_condition: [] })))).rejects.toThrow(
      "Hava durumu verisi okunamadı",
    );
  });
});

describe("web — DuckDuckGo araması", () => {
  test("başlık/özet HTML'i temizlenir, yönlendirme sarmalı gerçek adrese çözülür", async () => {
    const hits = await webSearch("örnek", 5, fakeFetch(() => new Response(ddgHtml, { status: 200 })));
    expect(hits).toEqual([
      { title: "Bir & Başlık", url: "https://example.com/bir", snippet: "Birinci özet metni." },
      { title: "İkinci başlık", url: "https://ornek.test/iki", snippet: "İkinci özet." },
      { title: "Üçüncü başlık", url: "https://ornek.test/uc", snippet: "Üçüncü özet." },
    ]);
  });

  test("limit uygulanır; boş sorgu istek atmaz", async () => {
    let calls = 0;
    const f = fakeFetch(() => {
      calls++;
      return new Response(ddgHtml, { status: 200 });
    });
    expect(await webSearch("örnek", 2, f)).toHaveLength(2);
    expect(await webSearch("   ", 5, f)).toEqual([]);
    expect(calls).toBe(1);
  });

  test("sonuç yoksa boş dizi; HTTP hatası gerçek hatayı verir", async () => {
    expect(await webSearch("boş", 5, fakeFetch(() => new Response("<html></html>")))).toEqual([]);
    await expect(webSearch("x", 5, fakeFetch(() => new Response("yok", { status: 503 })))).rejects.toThrow("DuckDuckGo HTTP 503");
  });

  test("unwrapDdgUrl: uddg parametresi çözülür, sarmal yoksa adres korunur, çöp aynen döner", () => {
    expect(unwrapDdgUrl("//duckduckgo.com/l/?uddg=https%3A%2F%2Fa.test%2Fyol%3Fq%3D1")).toBe("https://a.test/yol?q=1");
    expect(unwrapDdgUrl("https://b.test/x")).toBe("https://b.test/x");
    expect(unwrapDdgUrl("://bozuk")).toBe("://bozuk");
  });
});

describe("actions — weather / web_search doğrulama ve tanım", () => {
  test("weather: city opsiyonel, boşluklar kırpılır (boşsa undefined → Istanbul); web_search: boş sorgu reddedilir, 200 karaktere kırpılır", () => {
    expect(validateAction({ action: "weather" })).toEqual({ action: "weather", city: undefined });
    expect(validateAction({ action: "weather", city: "  İzmir  " })).toEqual({ action: "weather", city: "İzmir" });
    expect(validateAction({ action: "weather", city: "   " })).toEqual({ action: "weather", city: undefined });
    expect(validateAction({ action: "web_search", query: "  güncel haberler " })).toEqual({
      action: "web_search",
      query: "güncel haberler",
    });
    expect(validateAction({ action: "web_search", query: "   " })).toBeNull();
    expect(validateAction({ action: "web_search" })).toBeNull();
    const long = validateAction({ action: "web_search", query: "a".repeat(400) });
    expect(long && long.action === "web_search" ? long.query.length : -1).toBe(200);
  });

  test("describe: ikisi de kart/izin akışına girmeyen 'info' türü", () => {
    expect(describeAction({ action: "weather", city: "Bursa" })).toEqual({ kind: "info", summary: "Hava durumu", detail: "Bursa" });
    expect(describeAction({ action: "web_search", query: "haber" })).toEqual({
      kind: "info",
      summary: "Web araması",
      detail: "haber",
    });
  });
});
