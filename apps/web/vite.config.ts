import { readFileSync } from "fs";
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
