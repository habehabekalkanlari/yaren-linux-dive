/**
 * Anahtarsız canlı bilgi: hava durumu (wttr.in) ve web araması (DuckDuckGo HTML).
 *
 * Sandbox ağsızdır; bu iki eylem daemon tarafında (sandbox dışında) çalışır ve yalnızca
 * hava/arama için dışarı çıkar. Anahtar, hesap, telemetri yok. `f` parametresi testlerde
 * sahte `fetch` ile değiştirilebilir (skills/briefing.ts'teki `ctx.fetch` deseniyle aynı).
 */
export type WebSearchHit = { title: string; url: string; snippet: string };

const MAX_WEATHER_BYTES = 512 * 1024;
const MAX_SEARCH_BYTES = 2 * 1024 * 1024;

/** Yanıt gövdesini bellek sınırıyla okur (devasa/kötü niyetli yanıt RAM şişirmesin). */
async function readTextLimited(res: Response, maxBytes: number): Promise<string> {
  const cl = Number(res.headers.get("content-length") || 0);
  if (cl > maxBytes) throw new Error(`Yanıt boyutu sınırı aşıldı (${cl} > ${maxBytes})`);
  if (!res.body) {
    const txt = await res.text();
    if (Buffer.byteLength(txt, "utf8") > maxBytes) throw new Error(`Yanıt boyutu sınırı aşıldı (> ${maxBytes})`);
    return txt;
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let total = 0;
  let out = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw new Error(`Yanıt boyutu sınırı aşıldı (> ${maxBytes})`);
      out += dec.decode(value, { stream: true });
    }
    return out + dec.decode();
  } finally {
    reader.cancel().catch(() => {});
  }
}

/** wttr.in `current_condition` → tek satır Türkçe özet. Veri yoksa hata (sayı uydurulmaz). */
export async function fetchWeather(city = "Istanbul", f: typeof fetch = fetch): Promise<string> {
  const label = city.trim() || "Istanbul";
  const safeCity = encodeURIComponent(label);
  const res = await f(`https://wttr.in/${safeCity}?format=j1`, {
    signal: AbortSignal.timeout(8000),
    redirect: "error",
    headers: { "User-Agent": "yaren-linux-dive/0.1" },
  });
  if (!res.ok) throw new Error(`wttr.in HTTP ${res.status}`);
  const data = JSON.parse(await readTextLimited(res, MAX_WEATHER_BYTES)) as any;
  const cur = data?.current_condition?.[0];
  if (!cur) throw new Error("Hava durumu verisi okunamadı");
  const desc = String(cur.lang_tr?.[0]?.value ?? cur.weatherDesc?.[0]?.value ?? "").trim();
  const temp = cur.temp_C ?? "?";
  const feels = cur.FeelsLikeC ?? "?";
  const humidity = cur.humidity ?? "?";
  const wind = cur.windspeedKmph ?? "?";
  const detail = desc ? `, ${desc}` : ""; // açıklama yoksa virgül bırakma
  return `${label}: ${temp}°C (hissedilen ${feels}°C)${detail}, nem %${humidity}, rüzgar ${wind} km/sa`;
}

/** DuckDuckGo yönlendirme sarmalını (`//duckduckgo.com/l/?uddg=…`) gerçek adrese çevirir. */
export function unwrapDdgUrl(href: string): string {
  try {
    const u = href.startsWith("//") ? new URL(`https:${href}`) : new URL(href);
    const target = u.searchParams.get("uddg");
    return target ? decodeURIComponent(target) : u.href;
  } catch {
    return href; // çözülemeyen bağlantı olduğu gibi kalır (uydurma yok)
  }
}

export async function webSearch(query: string, limit = 5, f: typeof fetch = fetch): Promise<WebSearchHit[]> {
  const q = query.trim();
  if (!q) return [];
  const res = await f("https://html.duckduckgo.com/html/", {
    method: "POST",
    signal: AbortSignal.timeout(10000),
    redirect: "error",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36",
    },
    body: new URLSearchParams({ q }).toString(),
  });
  if (!res.ok) throw new Error(`DuckDuckGo HTTP ${res.status}`);
  const html = await readTextLimited(res, MAX_SEARCH_BYTES);
  const hits: WebSearchHit[] = [];
  const re = /class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) && hits.length < limit) {
    const strip = (s: string) =>
      s.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
    hits.push({ url: unwrapDdgUrl(m[1]), title: strip(m[2]), snippet: strip(m[3]) });
  }
  return hits;
}
