// Renders the landing pages in memory from apps/landing, so tests never depend
// on the git-ignored output of `node apps/landing/build.mjs`.
import { readFileSync } from "node:fs";

export interface LandingLocale {
  code: string;
  path: string;
  file: string;
}

interface LandingBuild {
  SITE_URL: string;
  DEFAULT_LOCALE: string;
  LOCALES: LandingLocale[];
  flatten(value: unknown): Record<string, string>;
  templateKeys(template: string): Set<string>;
  renderAll(): { locale: LandingLocale; html: string }[];
}

const landingDir = new URL("../../apps/landing/", import.meta.url);

// A computed specifier keeps tsc from trying to type-check the plain .mjs file.
const build = (await import(
  new URL("build.mjs", landingDir).href
)) as LandingBuild;

export const { SITE_URL, DEFAULT_LOCALE, LOCALES } = build;

export const pages = build.renderAll();

export function content(code: string): Record<string, string> {
  return build.flatten(
    JSON.parse(
      readFileSync(new URL(`content/${code}.json`, landingDir), "utf8")
    )
  );
}

export function templateKeys(): Set<string> {
  return build.templateKeys(
    readFileSync(new URL("index.template.html", landingDir), "utf8")
  );
}
