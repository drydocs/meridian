import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BRAND_ASSET_FILES, BRAND_COLORS, BRAND_TYPOGRAPHY } from "../index.js";

const testDir = dirname(fileURLToPath(import.meta.url));
const brandRoot = resolve(testDir, "../..");
const repoRoot = resolve(brandRoot, "../..");

function collectFiles(dir: string, extensions: Set<string>): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === "node_modules" ||
      entry.name === "dist" ||
      entry.name === ".vitepress/cache"
    ) {
      continue;
    }
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(fullPath, extensions));
    } else if (extensions.has(entry.name.slice(entry.name.lastIndexOf(".")))) {
      results.push(fullPath);
    }
  }
  return results;
}

describe("@meridian/brand tokens and drift detection", () => {
  it("keeps tokens.css in sync with BRAND_COLORS", () => {
    const css = readFileSync(join(brandRoot, "src/tokens.css"), "utf8");
    for (const [name, hex] of Object.entries(BRAND_COLORS)) {
      const pattern = new RegExp(`--brand-${name}:\\s*${hex};`, "i");
      expect(css, `tokens.css must define --brand-${name}: ${hex}`).toMatch(
        pattern
      );
    }
  });

  it("keeps typography.css in sync with BRAND_TYPOGRAPHY", () => {
    const css = readFileSync(join(brandRoot, "src/typography.css"), "utf8");
    expect(css).toContain("--brand-font-sans:");
    expect(css).toContain('"Inter"');
    expect(css).toContain(`--brand-font-display: ${BRAND_TYPOGRAPHY.display};`);
  });

  it("contains all canonical brand asset files in packages/brand/assets", () => {
    for (const asset of BRAND_ASSET_FILES) {
      expect(
        existsSync(join(brandRoot, "assets", asset)),
        `Missing canonical asset packages/brand/assets/${asset}`
      ).toBe(true);
    }
  });

  it("forbids hardcoded brand hex values in web, strategies, landing, and docs theme", () => {
    const surfaces = [
      join(repoRoot, "apps/web/src"),
      join(repoRoot, "apps/strategies/src"),
      join(repoRoot, "apps/landing"),
      join(repoRoot, "apps/docs/.vitepress/theme"),
    ];
    const extensions = new Set([".css", ".html", ".ts", ".tsx", ".vue"]);
    const hexPattern = new RegExp(
      `(${Object.values(BRAND_COLORS)
        .map((hex) => hex.replace("#", "#"))
        .join("|")})\\b`,
      "gi"
    );

    const violations: string[] = [];
    for (const surface of surfaces) {
      for (const file of collectFiles(surface, extensions)) {
        if (
          file.includes("__tests__") ||
          file.endsWith(".test.ts") ||
          file.endsWith(".test.tsx")
        ) {
          continue;
        }
        // A theme-color meta tag cannot read a CSS variable.
        const content = readFileSync(file, "utf8").replace(
          /<meta name="theme-color"[^>]*>/g,
          ""
        );
        const matches = content.match(hexPattern);
        if (matches) {
          violations.push(
            `${relative(repoRoot, file)}: ${[...new Set(matches.map((m) => m.toLowerCase()))].join(", ")}`
          );
        }
      }
    }

    expect(
      violations,
      `Found hardcoded brand hex values outside @meridian/brand:\n${violations.join("\n")}`
    ).toEqual([]);
  });

  it("forbids duplicated brand asset files in app public/static directories", () => {
    const assetDirs = [
      join(repoRoot, "apps/web/public"),
      join(repoRoot, "apps/strategies/public"),
      join(repoRoot, "apps/landing"),
      join(repoRoot, "apps/docs/public"),
    ];
    const canonicalNames = new Set<string>(BRAND_ASSET_FILES);
    const duplicates: string[] = [];

    function scan(dir: string) {
      if (!existsSync(dir)) return;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
          scan(fullPath);
        } else if (canonicalNames.has(entry.name)) {
          duplicates.push(relative(repoRoot, fullPath));
        }
      }
    }

    for (const dir of assetDirs) {
      scan(dir);
    }

    expect(
      duplicates,
      `Found duplicated brand asset files outside packages/brand/assets:\n${duplicates.join("\n")}`
    ).toEqual([]);
  });
});
