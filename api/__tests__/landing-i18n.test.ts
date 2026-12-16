import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error ESM build script has no type declarations
import { assertContentParity, collectKeys } from "../../apps/landing/build.mjs";

const root = new URL("../../", import.meta.url);
const enContent = JSON.parse(
  readFileSync(new URL("apps/landing/content/en.json", root), "utf8")
);
const frContent = JSON.parse(
  readFileSync(new URL("apps/landing/content/fr.json", root), "utf8")
);
const enHtml = readFileSync(new URL("apps/landing/index.html", root), "utf8");
const frHtml = readFileSync(
  new URL("apps/landing/fr/index.html", root),
  "utf8"
);

describe("landing page i18n parity and metadata", () => {
  it("keeps en.json and fr.json keys in exact parity", () => {
    expect(collectKeys(enContent)).toEqual(collectKeys(frContent));
    expect(() => assertContentParity(enContent, frContent)).not.toThrow();
  });

  it("fails parity check when a key is missing in either locale", () => {
    const incompleteFr = structuredClone(frContent);
    delete incompleteFr.hero.ctaStart;
    expect(() => assertContentParity(enContent, incompleteFr)).toThrow(
      /hero\.ctaStart/
    );

    const incompleteEn = structuredClone(enContent);
    delete incompleteEn.footer.docs;
    expect(() => assertContentParity(incompleteEn, frContent)).toThrow(
      /footer\.docs/
    );
  });

  it("renders English and French pages with lang, canonical, and reciprocal hreflang links", () => {
    expect(enHtml).toContain('<html lang="en">');
    expect(frHtml).toContain('<html lang="fr">');

    expect(enHtml).toContain(
      '<link rel="canonical" href="https://usemeridian.vercel.app/" />'
    );
    expect(frHtml).toContain(
      '<link rel="canonical" href="https://usemeridian.vercel.app/fr/" />'
    );

    for (const html of [enHtml, frHtml]) {
      expect(html).toMatch(
        /rel="alternate"\s+hreflang="en"\s+href="https:\/\/usemeridian\.vercel\.app\/"/
      );
      expect(html).toMatch(
        /rel="alternate"\s+hreflang="fr"\s+href="https:\/\/usemeridian\.vercel\.app\/fr\/"/
      );
      expect(html).toMatch(
        /rel="alternate"\s+hreflang="x-default"\s+href="https:\/\/usemeridian\.vercel\.app\/"/
      );
      expect(html).not.toMatch(/\{\{[a-zA-Z0-9_.]+\}\}/);
    }

    expect(enHtml).toContain('href="/app/?lang=en"');
    expect(frHtml).toContain('href="/app/?lang=fr"');
  });
});
