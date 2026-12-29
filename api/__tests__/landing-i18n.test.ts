import { describe, expect, it } from "vitest";
import {
  DEFAULT_LOCALE,
  LOCALES,
  SITE_URL,
  content,
  pages,
  templateKeys,
} from "./landing-render";

const codes = LOCALES.map((locale) => locale.code);
const copy = Object.fromEntries(codes.map((code) => [code, content(code)]));
const reference = copy[DEFAULT_LOCALE] ?? {};

function page(code: string): string {
  const found = pages.find((entry) => entry.locale.code === code);
  if (!found) throw new Error(`no rendered page for ${code}`);
  return found.html;
}

describe("landing copy parity", () => {
  it("renders English and French", () => {
    expect(codes).toEqual(expect.arrayContaining(["en", "fr"]));
  });

  describe.each(codes.filter((code) => code !== DEFAULT_LOCALE))(
    "content/%s.json vs content/%s.json",
    (code) => {
      const other = copy[code] ?? {};

      it(`has exactly the keys ${DEFAULT_LOCALE}.json has`, () => {
        const missing = Object.keys(reference).filter((key) => !(key in other));
        const extra = Object.keys(other).filter((key) => !(key in reference));
        expect({ missing, extra }).toEqual({ missing: [], extra: [] });
      });
    }
  );

  describe.each(codes)("content/%s.json", (code) => {
    const entries = Object.entries(copy[code] ?? {});

    it("has no empty values", () => {
      expect(entries.filter(([, value]) => value.trim() === "")).toEqual([]);
    });

    it("defines every key the template uses and nothing it does not", () => {
      const defined = new Set(entries.map(([key]) => key));
      const used = templateKeys();
      expect([...used].filter((key) => !defined.has(key))).toEqual([]);
      expect([...defined].filter((key) => !used.has(key))).toEqual([]);
    });
  });
});

describe("rendered landing pages", () => {
  describe.each(LOCALES)("$code at $path", ({ code, path }) => {
    const html = page(code);

    it("has no unresolved placeholders", () => {
      expect(html).not.toMatch(/\{\{/);
    });

    it("declares its language", () => {
      expect(html).toContain(`<html lang="${code}">`);
    });

    it("has a canonical URL pointing at itself", () => {
      expect(html).toContain(
        `<link rel="canonical" href="${SITE_URL}${path}" />`
      );
    });

    it("lists every language and x-default as reciprocal alternates", () => {
      for (const other of LOCALES) {
        expect(html).toContain(
          `<link rel="alternate" hreflang="${other.code}" href="${SITE_URL}${other.path}" />`
        );
      }
      const fallback = LOCALES.find((l) => l.code === DEFAULT_LOCALE);
      expect(html).toContain(
        `<link rel="alternate" hreflang="x-default" href="${SITE_URL}${fallback?.path}" />`
      );
    });

    it("uses root-absolute assets so it works from /fr/", () => {
      expect(html).not.toMatch(/(?:href|src|content)="\.\//);
    });

    it("links the app call to action in its own language", () => {
      const cta = html.match(/<a\b[^>]*\bclass="nav-launch"[^>]*>/);
      expect(cta?.[0]).toMatch(/\shref="\/app\/"/);
      expect(cta?.[0]).toMatch(new RegExp(`\\sdata-set-language="${code}"`));
    });

    it("marks only its own switcher link as the current page", () => {
      const switcher = html.match(
        /<nav class="lang-switch"[^>]*>([\s\S]*?)<\/nav>/
      )?.[1];
      const links = [...(switcher ?? "").matchAll(/<a\b[^>]*>/g)].map(
        (m) => m[0]
      );
      expect(links).toHaveLength(LOCALES.length);
      const current = links.filter((tag) => /\baria-current="page"/.test(tag));
      expect(current).toHaveLength(1);
      expect(current[0]).toContain(`hreflang="${code}"`);
    });

    it("has no inline event handlers or style attributes (landing CSP forbids them)", () => {
      expect(html).not.toMatch(/\son[a-z]+\s*=\s*["']/i);
      expect(html).not.toMatch(/<[a-z][^>]*\sstyle\s*=/i);
    });
  });

  it("serves identical inline script and style on every language", () => {
    const inline = (html: string) =>
      [...html.matchAll(/<(script|style)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map(
        (m) => m[2]
      );
    const [first, ...rest] = pages.map((entry) => inline(entry.html));
    for (const other of rest) expect(other).toEqual(first);
  });

  it("translates the visible copy rather than repeating English", () => {
    const english = copy[DEFAULT_LOCALE] ?? {};
    const untranslatedOk = new Set([
      "mock.positions",
      "public.discussions.title",
    ]);
    for (const code of codes.filter((c) => c !== DEFAULT_LOCALE)) {
      const other = copy[code] ?? {};
      const same = Object.keys(english).filter(
        (key) =>
          english[key] === other[key] &&
          /[a-z]{4,}/i.test(english[key] ?? "") &&
          !untranslatedOk.has(key)
      );
      expect(same).toEqual([]);
    }
  });
});
