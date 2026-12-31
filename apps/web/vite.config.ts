import { copyFileSync, mkdirSync, readFileSync } from "fs";
import { resolve } from "path";
import { pathToFileURL } from "url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { sentryVitePlugin } from "@sentry/vite-plugin";

const webPackage = JSON.parse(
  readFileSync(resolve(__dirname, "package.json"), "utf8")
) as { name: string; version: string };
const appVersion =
  process.env.SENTRY_RELEASE ??
  process.env.VERCEL_GIT_COMMIT_SHA ??
  `${webPackage.name}@${webPackage.version}`;
const hasSentryUploadConfig = Boolean(
  process.env.SENTRY_AUTH_TOKEN &&
  process.env.SENTRY_ORG &&
  process.env.SENTRY_PROJECT
);
const sentryUploadConfig = [
  process.env.SENTRY_AUTH_TOKEN,
  process.env.SENTRY_ORG,
  process.env.SENTRY_PROJECT,
].some(Boolean);

const brandPackageDir = resolve(__dirname, "../../packages/brand");
const brandAssetsDir = resolve(brandPackageDir, "assets");
const brandSrcDir = resolve(brandPackageDir, "src");

const brandRoutes: Record<string, { file: string; contentType: string }> = {
  "/brand/tokens.css": {
    file: resolve(brandSrcDir, "tokens.css"),
    contentType: "text/css; charset=utf-8",
  },
  "/brand/typography.css": {
    file: resolve(brandSrcDir, "typography.css"),
    contentType: "text/css; charset=utf-8",
  },
  "/brand/logo-mark.svg": {
    file: resolve(brandAssetsDir, "logo-mark.svg"),
    contentType: "image/svg+xml",
  },
  "/brand/logo-mark-solid.svg": {
    file: resolve(brandAssetsDir, "logo-mark-solid.svg"),
    contentType: "image/svg+xml",
  },
  "/logo-mark.svg": {
    file: resolve(brandAssetsDir, "logo-mark.svg"),
    contentType: "image/svg+xml",
  },
  "/favicon-16x16.png": {
    file: resolve(brandAssetsDir, "favicon-16x16.png"),
    contentType: "image/png",
  },
  "/favicon-32x32.png": {
    file: resolve(brandAssetsDir, "favicon-32x32.png"),
    contentType: "image/png",
  },
  "/favicon-180x180.png": {
    file: resolve(brandAssetsDir, "favicon-180x180.png"),
    contentType: "image/png",
  },
};

const serveBrandAssets = {
  name: "serve-brand-assets",
  configureServer(server: import("vite").ViteDevServer) {
    server.middlewares.use((req, res, next) => {
      const pathname = (req.url ?? "").split("?")[0];
      const normalized = pathname.startsWith("/app/")
        ? pathname.slice("/app".length)
        : pathname;
      const asset = brandRoutes[normalized];
      if (asset) {
        res.setHeader("Content-Type", asset.contentType);
        res.end(readFileSync(asset.file));
        return;
      }
      next();
    });
  },
  writeBundle(options: { dir?: string }) {
    const outDir = options.dir ?? resolve(__dirname, "dist");
    mkdirSync(resolve(outDir, "brand"), { recursive: true });
    copyFileSync(
      resolve(brandAssetsDir, "logo-mark.svg"),
      resolve(outDir, "brand/logo-mark.svg")
    );
    copyFileSync(
      resolve(brandAssetsDir, "logo-mark-solid.svg"),
      resolve(outDir, "brand/logo-mark-solid.svg")
    );
    for (const file of [
      "favicon-16x16.png",
      "favicon-32x32.png",
      "favicon-180x180.png",
    ]) {
      copyFileSync(resolve(brandAssetsDir, file), resolve(outDir, file));
    }
  },
};

// The landing pages (English at "/", French at "/fr/") are rendered from
// apps/landing/index.template.html and content/*.json, so render them per
// request instead of reading a built file that a fresh clone does not have.
const serveLanding = {
  name: "serve-landing",
  configureServer(server: import("vite").ViteDevServer) {
    server.middlewares.use(async (req, res, next) => {
      const path = (req.url ?? "").split(/[?#]/)[0] || "/";
      try {
        // A computed specifier keeps the config bundler from inlining it.
        const builder = resolve(__dirname, "../landing/build.mjs");
        const { renderAll } = (await import(pathToFileURL(builder).href)) as {
          renderAll: () => { locale: { path: string }; html: string }[];
        };
        const page = renderAll().find(
          ({ locale }) =>
            path === locale.path || path === locale.path.replace(/\/$/, "")
        );
        if (!page) return next();
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end(page.html);
      } catch (error) {
        next(error);
      }
    });
  },
};

export default defineConfig(({ command }) => {
  if (command === "build" && sentryUploadConfig && !hasSentryUploadConfig) {
    throw new Error(
      "Sentry source-map upload requires SENTRY_AUTH_TOKEN, SENTRY_ORG, and SENTRY_PROJECT."
    );
  }

  const sentryUploadEnabled = command === "build" && hasSentryUploadConfig;

  return {
    resolve: {
      alias: [
        {
          // The built `@meridian/shared` is one esbuild bundle, so the bundler
          // cannot drop the unused zod schemas from it. The source modules can
          // be tree-shaken (the package is marked side-effect free), which keeps
          // zod out of the startup chunks.
          find: /^@meridian\/shared$/,
          replacement: resolve(__dirname, "../../packages/shared/src/index.ts"),
        },
      ],
    },
    plugins: [
      react(),
      ...(sentryUploadEnabled
        ? [
            sentryVitePlugin({
              authToken: process.env.SENTRY_AUTH_TOKEN,
              org: process.env.SENTRY_ORG,
              project: process.env.SENTRY_PROJECT,
              release: { name: appVersion },
              sourcemaps: { filesToDeleteAfterUpload: ["./dist/**/*.map"] },
            }),
          ]
        : []),
      serveBrandAssets,
      serveLanding,
    ],
    base: "/app/",
    build: {
      sourcemap: sentryUploadEnabled ? "hidden" : false,
    },
    // packages/shared's dist/constants.ts reads process.env.STELLAR_NETWORK, and
    // Vite does not replace process.env references in the pre-built file it
    // serves in dev, so `process` would be undefined in the browser and the
    // app would fail to boot. Define an object carrying the real value in both
    // modes: an unset variable still resolves to the mainnet default, and a
    // dev server or E2E run started with STELLAR_NETWORK=testnet now sees
    // testnet, which is what the network guard and the E2E fixtures compare
    // against. A production build inlines the build-time value the same way.
    define: {
      "import.meta.env.VITE_APP_VERSION": JSON.stringify(appVersion),
      "process.env": JSON.stringify({
        STELLAR_NETWORK: process.env.STELLAR_NETWORK,
      }),
    },
    server: {
      port: 3000,
      strictPort: true,
      proxy: {
        "/api": {
          target: "http://localhost:3001",
          changeOrigin: true,
        },
        "/docs": {
          target: "http://localhost:3002",
          changeOrigin: true,
        },
      },
    },
    preview: {
      port: 3000,
    },
  };
});
