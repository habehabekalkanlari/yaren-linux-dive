# Yaren Linux Dive — Skill Sistemi

Her yetenek bir **skill**'dir: bir rol, Türkçe tetik cümleleri, izinler, sert kurallar ve bir `run(ctx)` teslimi.
Skill'ler `packages/daemon/src/skills/` altında yaşar; `registry.ts` eşleştirme ve izin kapısını yönetir.

> Bu şablon, **X Virality Score (【entity-MIT¦canonical_name=MIT】)** deseninden uyarlandı:
> rol + tetik + izin + sert kurallar + teslim formatı aynı disiplinle tek bir manifestte toplanır.

## İzin seviyeleri

| İzin | Varsayılan | Anlamı |
| --- | --- | --- |
| `local` | açık | Yalnızca bu makinede çalışır; dış istek yok. Her zaman açık. |
| `network` | kapalı | Dış kaynağa istek atar. `YAREN_SKILLS` ile açılır. |
| `action` | kapalı | Eylem yapar. `YAREN_SKILLS` ile açılır **ve** her çağrıda taze insan onayı (`ctx.approved === true`) ister. |

`network` ve `action` skill'leri varsayılan **kapalıdır**. Açmak için:

```bash
YAREN_SKILLS=briefing,başka_skill
```

Kapalı bir skill çalıştırılmak istendiğinde `run()` hiç çağrılmaz:

- network: `skill kapalı: <id> (ağ izni gerekli)`
- action, onay yok: `onay gerekli: <id>`
- action, liste dışı: `skill kapalı: <id>`

## Skill yazma şablonu

```ts
import { registerSkill } from "./registry";
import type { SkillManifest } from "./types";

export const ornekSkill: SkillManifest = {
  id: "ornek",
  name: "Örnek Skill",
  // 1) Rol: bu skill kimin masası / neyi üstlenir?
  role: "Örnek masası",
  // 2) Tetik: Türkçe, küçük harfli kalıplar (noktalama duyarsız eşleşir).
  triggers: ["örnek çalıştır", "bir örnek ver"],
  // 3) İzin: local | network | action
  permissions: ["network"],
  // 4) Sert kurallar: asla ihlal edilmeyecek maddeler.
  hardRules: [
    "Sayı uydurma yok",
    "Kaynak erişilemezse o bölüm atlanır, hata uydurulmaz",
  ],
  // 5) Teslim formatı: text sohbete düşer, spoken sesli okunur (en fazla 3 cümle).
  async run(ctx) {
    const res = await (ctx.fetch ?? fetch)("https://example.com/veri");
    if (!res.ok) return { text: "Kaynağa ulaşılamadı.", spoken: "Kaynağa ulaşılamadı." };
    const data = (await res.json()) as { baslik?: string };
    const baslik = data.baslik ?? "(başlık yok)";
    return {
      text: `Örnek sonuç:\n- ${baslik}`,
      spoken: `Örnek sonuç: ${baslik}.`,
    };
  },
};

registerSkill(ornekSkill);
```

### Teslim formatı

- `run(ctx): Promise<SkillResult>`
- `SkillResult.text`: sohbete düşen tam metin. Bölümlü ve okunur olmalı.
- `SkillResult.spoken`: sesli okunacak kısa hâl; **en fazla 3 cümle**, sayı/tarih gibi değerler kaynaktan geldiği gibi.
- `ctx`: `{ now, fetch?, approved? }` — `fetch` testlerde sahte fonksiyonla değiştirilebilir; `approved` yalnızca action skill'lerde ve her çağrıda tazedir.

### Kurallar

1. Kullanıcının cümlesini tetik kalıbına göre `matchSkill` bulur; sesli finalde kapalı skill için log basılır: `[skill] matched=<id> enabled=false`.
2. Skill çalıştığında `spoken` TTS ile okunur, `text` sohbete düşer.
3. Bir kaynak patlarsa diğer kaynaklar yine döner; boş/eksik veride sayı veya haber uydurulmaz.
4. Action skill'leri onaysız hiçbir eylem yapmaz; onay her eylemden önce yeniden istenir.
5. İlk örnek: `packages/daemon/src/skills/briefing.ts` — Hacker News ilk 5 başlık + Open-Meteo hava (`YAREN_LAT`, `YAREN_LON`).
