#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$ROOT/dist"

echo "▶ Bundling workspace packages for Vercel runtime..."
mkdir -p "$ROOT/packages/shared/dist" "$ROOT/packages/stellar-sdk-helpers/dist" "$ROOT/packages/api-core/dist"
esbuild "$ROOT/packages/shared/src/index.ts" \
  --bundle --platform=node --format=esm --packages=external \
  --outfile="$ROOT/packages/shared/dist/index.js"
esbuild "$ROOT/packages/shared/src/logger.ts" \
  --bundle --platform=node --format=esm --packages=external \
  --outfile="$ROOT/packages/shared/dist/logger.js"
esbuild "$ROOT/packages/stellar-sdk-helpers/src/index.ts" \
  --bundle --platform=node --format=esm --packages=external \
  --outfile="$ROOT/packages/stellar-sdk-helpers/dist/index.js"
esbuild "$ROOT/packages/api-core/src/index.ts" \
  --bundle --platform=node --format=esm --packages=external \
  --outfile="$ROOT/packages/api-core/dist/index.js"

# esbuild above only emits JS; package.json#types now points at
# dist/index.d.ts, so generate that too.
echo "▶ Emitting type declarations for Vercel's function build…"
tsc --project "$ROOT/packages/shared/tsconfig.json" --emitDeclarationOnly
tsc --project "$ROOT/packages/stellar-sdk-helpers/tsconfig.json" --emitDeclarationOnly
tsc --project "$ROOT/packages/api-core/tsconfig.json" --emitDeclarationOnly

echo "▶ Cleaning output directory…"
rm -rf "$OUT"
mkdir -p "$OUT"

echo "▶ Building React app (base: /app/)…"
pnpm --filter @meridian/web build

echo "▶ Building docs (base: /docs/)…"
pnpm --filter @meridian/docs build

echo "▶ Rendering landing pages (en, fr)…"
node "$ROOT/apps/landing/build.mjs"

echo "▶ Checking CSP hashes against generated HTML…"
node "$ROOT/scripts/check-csp-hashes.mjs"

echo "▶ Assembling combined output…"
# Landing pages → dist/index.html (English) and dist/fr/index.html (French)
cp "$ROOT/apps/landing/index.html" "$OUT/index.html"
mkdir -p "$OUT/fr"
cp "$ROOT/apps/landing/fr/index.html" "$OUT/fr/index.html"

# Landing favicons, logo mark, brand CSS, and OG image → dist/
mkdir -p "$OUT/brand"
cp "$ROOT/packages/brand/src/tokens.css" "$OUT/brand/tokens.css"
cp "$ROOT/packages/brand/src/typography.css" "$OUT/brand/typography.css"
cp "$ROOT/packages/brand/assets/favicon-32x32.png" "$OUT/favicon-32x32.png"
cp "$ROOT/packages/brand/assets/favicon-180x180.png" "$OUT/favicon-180x180.png"
cp "$ROOT/packages/brand/assets/logo-mark.svg" "$OUT/logo-mark.svg"
cp "$ROOT/apps/landing/og_image.png" "$OUT/og_image.png"
cp "$ROOT/apps/landing/robots.txt" "$OUT/robots.txt"

# React SPA build → dist/app/
cp -r "$ROOT/apps/web/dist/." "$OUT/app/"

# VitePress docs → dist/docs/
cp -r "$ROOT/apps/docs/.vitepress/dist/." "$OUT/docs/"

node "$ROOT/scripts/generate-sitemap.mjs"

node "$ROOT/scripts/check-built-site.mjs" "$OUT"

echo "✓ dist/ structure:"
find "$OUT" -maxdepth 3 | sort

echo ""
echo "  Landing : $OUT/index.html ($(wc -c < "$OUT/index.html") bytes)"
echo "  App     : $OUT/app/index.html ($(wc -c < "$OUT/app/index.html") bytes)"
echo "  Docs    : $OUT/docs/index.html ($(wc -c < "$OUT/docs/index.html") bytes)"
