import { registerSkill } from "./registry";
import type { SkillContext, SkillManifest, SkillResult } from "./types";

const HN_TOP = "https://hacker-news.firebaseio.com/v0/topstories.json";
const HN_ITEM = (id: number) => `https://hacker-news.firebaseio.com/v0/item/${id}.json`;
const WEATHER = "https://api.open-meteo.com/v1/forecast";

type Weather = { current: number; max: number; min: number };

async function fetchHeadlines(f: typeof fetch): Promise<string[]> {
  try {
    const top = await f(HN_TOP);
    if (!top.ok) return [];
    const ids = (await top.json()) as unknown;
    if (!Array.isArray(ids)) return [];
    const first = ids.slice(0, 5).filter((x): x is number => typeof x === "number");
    const items = await Promise.allSettled(
      first.map(async (id) => {
        const res = await f(HN_ITEM(id));
        if (!res.ok) return null;
        const j = (await res.json()) as { title?: unknown };
        return typeof j?.title === "string" && j.title.trim() ? j.title.trim() : null;
      }),
    );
    return items.flatMap((r) => (r.status === "fulfilled" && r.value ? [r.value] : []));
  } catch {
    return [];
  }
}

async function fetchWeather(f: typeof fetch): Promise<Weather | null> {
  const lat = process.env.YAREN_LAT?.trim();
  const lon = process.env.YAREN_LON?.trim();
  if (!lat || !lon) return null;
  const url =
    `${WEATHER}?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}` +
    "&current=temperature_2m&daily=temperature_2m_max,temperature_2m_min&timezone=auto";
  try {
    const res = await f(url);
    if (!res.ok) return null;
    const j = (await res.json()) as {
      current?: { temperature_2m?: unknown };
      daily?: { temperature_2m_max?: unknown; temperature_2m_min?: unknown };
    };
    const current = Number(j?.current?.temperature_2m);
    const maxArr = j?.daily?.temperature_2m_max;
    const minArr = j?.daily?.temperature_2m_min;
    const max = Number(Array.isArray(maxArr) ? maxArr[0] : NaN);
    const min = Number(Array.isArray(minArr) ? minArr[0] : NaN);
    if (![current, max, min].every(Number.isFinite)) return null;
    return { current, max, min };
  } catch {
    return null;
  }
}

/** Sesli okumada ondalık ayırıcı Türkçe virgül olsun (cümle sınırı sanılmasın). */
function speechNumber(n: number): string {
  return String(n).replace(".", ",");
}

export async function runBriefing(ctx: SkillContext): Promise<SkillResult> {
  const f = ctx.fetch ?? globalThis.fetch;
  const [headlines, weather] = await Promise.all([fetchHeadlines(f), fetchWeather(f)]);

  const date = ctx.now.toLocaleDateString("tr-TR", { day: "2-digit", month: "2-digit", year: "numeric" });
  const sections: string[] = [];
  if (headlines.length) {
    sections.push(`Hacker News:\n${headlines.map((t, i) => `${i + 1}. ${t}`).join("\n")}`);
  }
  if (weather) {
    sections.push(`Hava:\nŞu an ${weather.current}°C, en yüksek ${weather.max}°C, en düşük ${weather.min}°C.`);
  }
  const text = sections.length
    ? `Sabah brifingi — ${date}\n\n${sections.join("\n\n")}`
    : `Sabah brifingi — ${date}\n\nKaynaklara şu an ulaşılamadı.`;

  const spokenParts: string[] = [];
  if (weather) {
    spokenParts.push(
      `Bugün hava ${speechNumber(weather.min)} ile ${speechNumber(weather.max)} derece arasında, şu an ${speechNumber(weather.current)} derece.`,
    );
  }
  if (headlines.length) {
    spokenParts.push(`Hacker News'te ${headlines.length} başlık sohbette.`);
  }
  if (!spokenParts.length) spokenParts.push("Şu an kaynaklara ulaşılamadı.");
  const spoken = spokenParts.slice(0, 3).join(" ");

  return { text, spoken };
}

export const briefingSkill: SkillManifest = {
  id: "briefing",
  name: "Sabah brifingi",
  role: "Sabah brifingi masası",
  triggers: ["bugün ne var", "günaydın", "brifing", "haberler ne"],
  permissions: ["network"],
  hardRules: ["Sayı uydurma yok", "Kaynak erişilemezse o bölüm atlanır, hata uydurulmaz"],
  run: runBriefing,
};

registerSkill(briefingSkill);

export default briefingSkill;
