/**
 * Canonical Meridian brand tokens (apps/docs/overview/brand-guidelines.md).
 */
export const BRAND_COLORS = {
  night: "#070d19",
  deep: "#0d1e35",
  paper: "#f0f4ff",
  entry: "#3b82f6",
  settled: "#10b981",
} as const;

export type BrandColorName = keyof typeof BRAND_COLORS;
export type BrandColorHex = (typeof BRAND_COLORS)[BrandColorName];

/**
 * Canonical landing typography stack: Inter for text, Fraunces for the display accent.
 */
export const BRAND_TYPOGRAPHY = {
  sans: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  display: '"Fraunces", serif',
  googleFontsUrl:
    "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&family=Fraunces:ital,wght@1,500;1,600&display=swap",
} as const;

export const BRAND_ASSET_FILES = [
  "logo-mark.svg",
  "logo-mark-solid.svg",
  "favicon-16x16.png",
  "favicon-32x32.png",
  "favicon-180x180.png",
] as const;

export type BrandAssetFile = (typeof BRAND_ASSET_FILES)[number];
