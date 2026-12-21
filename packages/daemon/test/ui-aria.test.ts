import { describe, expect, test } from "bun:test";

// UI modülleri import anında location/api okur; render testi için tarayıcı benzeri minimum global.
(globalThis as any).location ??= { protocol: "http:", host: "127.0.0.1:4096" };
(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const renderToStaticMarkup = (await import("../../ui/node_modules/react-dom/server.bun.js")).renderToStaticMarkup;
const { createElement } = await import("../../ui/node_modules/react/index.js");

/** HTML'deki aria-label taşıyan öğeleri bul; etiketleyen düğmenin tag'i button olmalı. */
function ariaLabels(html: string): { label: string; tag: string }[] {
  const out: { label: string; tag: string }[] = [];
  for (const m of html.matchAll(/<([a-zA-Z0-9]+)\b[^>]*aria-label="([^"]+)"[^>]*>/g)) {
    const label = m[2]
      .replace(/&#x27;|&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&gt;/g, ">")
      .replace(/&lt;/g, "<")
      .replace(/&amp;/g, "&");
    out.push({ tag: m[1], label });
  }
  return out;
}

function expectButton(html: string, label: string) {
  const hit = ariaLabels(html).find((x) => x.label === label);
  expect(hit, `aria-label="${label}" render çıktısında yok`).toBeTruthy();
  expect(hit!.tag).toBe("button");
}

describe("UI — ana düğmelerde aria-label render çıktısında ve role=button", () => {
  test("Sidebar: Yeni sohbet ve Yeni worktree görevi düğmeleri", async () => {
    const { Sidebar } = await import("../../ui/src/components/Sidebar.tsx");
    const html = renderToStaticMarkup(createElement(Sidebar));
    expectButton(html, "Yeni sohbet");
    expectButton(html, "Yeni worktree görevi");
  });

  test("Composer: Gönder, Ekle, Sesli komut, Model ayarları, Çoklu çalıştırma düğmeleri", async () => {
    const { Composer } = await import("../../ui/src/components/Composer.tsx");
    const html = renderToStaticMarkup(createElement(Composer));
    for (const label of ["Gönder", "Ekle", "Sesli komut", "Model ayarları", "Çoklu çalıştırma"]) {
      expectButton(html, label);
    }
  });

  test("Settings: Ayarlar düğmesi", async () => {
    const { Settings } = await import("../../ui/src/components/Settings.tsx");
    const html = renderToStaticMarkup(createElement(Settings));
    expectButton(html, "Ayarlar");
  });

  test("Hud: Gönder, Durdur, Ekran görüntüsü, Workspace'e Geç düğmeleri", async () => {
    const { Hud } = await import("../../ui/src/components/Hud.tsx");
    const html = renderToStaticMarkup(createElement(Hud, { onWorkspace: () => {} }));
    for (const label of ["Gönder", "Durdur", "Ekran görüntüsü", "Workspace'e Geç"]) {
      expectButton(html, label);
    }
  });
});
