#!/usr/bin/env node
/**
 * Renders the landing page in every locale from one template and one copy
 * file per language:
 *
 *   content/<locale>.json  ->  index.html        (English, served at /)
 *                              fr/index.html     (French, served at /fr/)
 *
 * The output is a build artifact (git-ignored). `scripts/build-vercel.sh`
 * runs this before it assembles `dist/`; tests and `check-csp-hashes.mjs`
 * call `renderAll()` and never read the generated files.
 *
 * Template syntax:
 *   {{ key }}    the copy value, HTML-escaped (use in text and attributes)
 *   {{{ key }}}  the copy value as raw HTML (headings with <br /> or <span>)
 * Keys are dotted paths into the content JSON (`hero.title`) or one of the
 * computed `page.*` values from `pageVariables`. A key the content does not
 * define is a build error, so a missing translation can never ship silently.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/** Canonical origin; matches the `og:url` the page has always declared. */
export const SITE_URL = "https://usemeridian.vercel.app";

/** `x-default` points here. */
export const DEFAULT_LOCALE = "en";

/**
 * `label` and `name` are the language switcher's text; the name is written in
 * its own language (an endonym), so it is the same on every page.
 */
export const LOCALES = [
  {
    code: "en",
    path: "/",
    file: "index.html",
    ogLocale: "en_US",
    label: "EN",
    name: "English",
  },
  {
    code: "fr",
    path: "/fr/",
    file: "fr/index.html",
    ogLocale: "fr_FR",
    label: "FR",
    name: "Français",
  },
];

const PLACEHOLDER = /\{\{\{\s*([\w.]+)\s*\}\}\}|\{\{\s*([\w.]+)\s*\}\}/g;

export function escapeHtml(value) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Flattens nested copy into `{ "hero.title": "..." }`; leaves must be strings. */
export function flatten(value, prefix = "") {
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof child === "string") {
      out[path] = child;
    } else if (child !== null && typeof child === "object") {
      Object.assign(out, flatten(child, path));
    } else {
      throw new Error(`Copy value ${path} must be a string or an object.`);
    }
  }
  return out;
}

export function loadContent(code, dir = here) {
  const file = join(dir, "content", `${code}.json`);
  return flatten(JSON.parse(readFileSync(file, "utf8")));
}

export function loadTemplate(dir = here) {
  return readFileSync(join(dir, "index.template.html"), "utf8");
}

/** Every key the template asks for, excluding the computed `page.*` ones. */
export function templateKeys(template) {
  const keys = new Set();
  for (const match of template.matchAll(PLACEHOLDER)) {
    const key = match[1] ?? match[2];
    if (!key.startsWith("page.")) keys.add(key);
  }
  return keys;
}

function absoluteUrl(locale) {
  return `${SITE_URL}${locale.path}`;
}

/** Computed per-page values: language, URLs, and the SEO/switcher markup. */
function pageVariables(locale) {
  const alternates = LOCALES.map(
    (other) =>
      `<link rel="alternate" hreflang="${other.code}" href="${absoluteUrl(other)}" />`
  );
  const defaultLocale = LOCALES.find((l) => l.code === DEFAULT_LOCALE);
  alternates.push(
    `<link rel="alternate" hreflang="x-default" href="${absoluteUrl(defaultLocale)}" />`
  );

  const links = [
    `<link rel="canonical" href="${absoluteUrl(locale)}" />`,
    ...alternates,
  ].join("\n    ");

  const ogAlternates = LOCALES.filter((l) => l.code !== locale.code)
    .map(
      (other) =>
        `<meta property="og:locale:alternate" content="${other.ogLocale}" />`
    )
    .join("\n    ");

  const switcher = LOCALES.map((other) => {
    const current = other.code === locale.code ? ' aria-current="page"' : "";
    return (
      `<a href="${other.path}" lang="${other.code}" hreflang="${other.code}"` +
      ` data-set-language="${other.code}" aria-label="${escapeHtml(other.name)}"` +
      `${current}>${other.label}</a>`
    );
  }).join("\n        ");

  return {
    "page.lang": locale.code,
    "page.site": SITE_URL,
    "page.url": absoluteUrl(locale),
    "page.og_locale": locale.ogLocale,
    "page.links": links,
    "page.og_alternates": ogAlternates,
    "page.switcher": switcher,
  };
}

export function renderPage(template, content, locale) {
  const variables = { ...content, ...pageVariables(locale) };
  return template.replace(PLACEHOLDER, (_all, raw, escaped) => {
    const key = raw ?? escaped;
    const value = variables[key];
    if (value === undefined) {
      throw new Error(
        `index.template.html uses "${key}" but content/${locale.code}.json does not define it.`
      );
    }
    return raw !== undefined ? value : escapeHtml(value);
  });
}

/** Renders every locale in memory: `[{ locale, html }]`. */
export function renderAll(dir = here) {
  const template = loadTemplate(dir);
  return LOCALES.map((locale) => ({
    locale,
    html: renderPage(template, loadContent(locale.code, dir), locale),
  }));
}

/** Writes each rendered page to `<outDir>/<locale.file>`. */
export function writeAll(outDir = here, dir = here) {
  const written = [];
  for (const { locale, html } of renderAll(dir)) {
    const target = join(outDir, locale.file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, html, "utf8");
    written.push(target);
  }
  return written;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const target of writeAll()) console.log(`Wrote ${target}`);
}
