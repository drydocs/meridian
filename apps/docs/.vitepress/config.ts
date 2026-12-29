import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitepress";
import apiSidebar from "../api/sidebar.json";
import fs from "node:fs";
import path from "node:path";

function firstParagraph(markdown: string): string | undefined {
  const source = markdown.replace(/^---[\s\S]*?---\s*/, "");
  const paragraph = source
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .find(
      (block) =>
        block &&
        !block.startsWith("#") &&
        !block.startsWith("<") &&
        !block.startsWith("```")
    );
  if (!paragraph) return undefined;
  return paragraph
    .replace(/[`*_#[\]()>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const configDir = dirname(fileURLToPath(import.meta.url));
const brandLogoPath = resolve(
  configDir,
  "../../../packages/brand/assets/logo-mark.svg"
);

// VitePress inlines `window.__VP_HASH_MAP__=...` in every page. The map lists a
// content hash per docs page, so an inline CSP hash for it would change on any
// docs edit. Emit it as a content-hashed external script instead, which the
// docs `script-src 'self'` policy already allows.
const HASH_MAP_SCRIPT = /<script>(window\.__VP_HASH_MAP__=[\s\S]*?)<\/script>/;
const hashMapScripts = new Map<string, string>();

export default defineConfig({
  title: "Meridian",
  description:
    "Stablecoin yield aggregator on Stellar, built for emerging market savers.",
  base: "/docs/",
  sitemap: { hostname: "https://usemeridian.vercel.app/docs/" },
  lastUpdated: true,
  vite: {
    server: { port: 3002 },
    plugins: [
      {
        name: "serve-brand-logo",
        configureServer(server) {
          server.middlewares.use((req, res, next) => {
            const pathname = (req.url ?? "").split("?")[0];
            if (
              pathname === "/docs/logo-mark.svg" ||
              pathname === "/logo-mark.svg"
            ) {
              res.setHeader("Content-Type", "image/svg+xml");
              res.end(readFileSync(brandLogoPath));
              return;
            }
            next();
          });
        },
      },
    ],
  },
  transformHtml(code) {
    const match = HASH_MAP_SCRIPT.exec(code);
    if (!match) return;
    const source = match[1];
    const name = `vp-hash-map.${createHash("sha256").update(source).digest("hex").slice(0, 8)}.js`;
    hashMapScripts.set(name, source);
    return code.replace(
      match[0],
      `<script src="/docs/assets/${name}"></script>`
    );
  },
  buildEnd(siteConfig) {
    copyFileSync(brandLogoPath, join(siteConfig.outDir, "logo-mark.svg"));
    const assets = join(siteConfig.outDir, "assets");
    mkdirSync(assets, { recursive: true });
    for (const [name, source] of hashMapScripts) {
      writeFileSync(join(assets, name), `${source}\n`);
    }
  },
  head: [
    [
      "link",
      { rel: "icon", type: "image/svg+xml", href: "/docs/logo-mark.svg" },
    ],
  ],
  themeConfig: {
    editLink: {
      pattern: "https://github.com/drydocs/meridian/edit/main/apps/docs/:path",
      text: "Edit this page on GitHub",
    },
    // `logo` only accepts a path/src; an inline `{ svg: ... }` key is
    // silently ignored (see vitepress/types/default-theme.d.ts).
    logo: "/logo-mark.svg",
    nav: [
      { text: "Overview", link: "/overview/introduction" },
      { text: "Architecture", link: "/architecture/monorepo" },
      { text: "API Reference", link: "/api/" },
      { text: "Operations", link: "/operations/local-development" },
      { text: "App", link: "https://usemeridian.vercel.app" },
      { text: "GitHub", link: "https://github.com/drydocs/meridian" },
    ],
    sidebar: [
      {
        text: "Overview",
        items: [
          { text: "Introduction", link: "/overview/introduction" },
          { text: "Why Meridian", link: "/overview/why-meridian" },
          { text: "How It Works", link: "/overview/how-it-works" },
          { text: "Trust Model", link: "/overview/trust-model" },
          { text: "Brand Guidelines", link: "/overview/brand-guidelines" },
        ],
      },
      {
        text: "Architecture",
        items: [
          { text: "Monorepo Structure", link: "/architecture/monorepo" },
          { text: "Frontend", link: "/architecture/frontend" },
          {
            text: "Wallet Capability Matrix",
            link: "/architecture/wallet-capabilities",
          },
          { text: "API Layer", link: "/architecture/api" },
          { text: "API Error Reference", link: "/architecture/api-errors" },
          { text: "Vault Contract", link: "/architecture/vault-contract" },
          {
            text: "Contract Storage and TTL",
            link: "/architecture/contract-storage",
          },
          { text: "Contract Errors", link: "/architecture/contract-errors" },
          { text: "Signing Flow", link: "/architecture/signing-flow" },
          { text: "Architecture Decision Records", link: "/architecture/adr/" },
        ],
      },
      {
        text: "API Reference",
        items: apiSidebar,
      },
      {
        text: "Strategies",
        items: [
          {
            text: "Strategies App Guide",
            link: "/strategies/app",
          },
          {
            text: "Architecture Overview",
            link: "/strategies/architecture",
          },
          {
            text: "Custom Strategy Tutorial",
            link: "/strategies/custom-strategy",
          },
          {
            text: "Delta-Neutral Strategy",
            link: "/strategies/delta-neutral",
          },
          {
            text: "Self-Repaying Loan Strategy",
            link: "/strategies/self-repaying-loan",
          },
          {
            text: "Strategy Composition Guide",
            link: "/strategies/composition",
          },
          { text: "Risk Metrics", link: "/strategies/risk-metrics" },
        ],
      },
      {
        text: "Operations",
        items: [
          { text: "Local Development", link: "/operations/local-development" },
          {
            text: "Contract Storage and TTL",
            link: "/architecture/contract-storage",
          },
          {
            text: "Testnet Deployment",
            link: "/operations/testnet-deployment",
          },
          {
            text: "Mainnet Deployment",
            link: "/operations/mainnet-deployment",
          },
          {
            text: "Environment Variables",
            link: "/operations/environment-variables",
          },
          {
            text: "Blend Accrual Keeper",
            link: "/operations/accrual-keeper",
          },
          {
            text: "Migration Keeper",
            link: "/operations/migration-keeper",
          },
          {
            text: "Admin-Event Alert Keeper",
            link: "/operations/alert-keeper",
          },
          {
            text: "Keeper Health & Doctor",
            link: "/operations/keeper-health",
          },
          {
            text: "Incident Response",
            link: "/operations/incident-response",
          },
          {
            text: "Outage Recovery",
            link: "/operations/outage-recovery",
          },
          {
            text: "Wallet Signing Troubleshooting",
            link: "/operations/wallet-signing-troubleshooting",
          },
          {
            text: "Security Headers",
            link: "/operations/security-headers",
          },
        ],
      },
    ],
    socialLinks: [
      { icon: "github", link: "https://github.com/drydocs/meridian" },
    ],
    search: {
      provider: "local",
    },
  },
  async transformPageData(pageData) {
    const filePath =
      (pageData as { filePath?: string }).filePath ??
      path.resolve(process.cwd(), pageData.relativePath);
    if (!fs.existsSync(filePath)) return;

    const description =
      firstParagraph(fs.readFileSync(filePath, "utf8")) ??
      "Meridian documentation";
    pageData.description = description;
    const frontmatter = pageData.frontmatter as Record<string, unknown>;
    pageData.frontmatter = {
      ...frontmatter,
      head: [
        ...((frontmatter.head as unknown[]) ?? []),
        ["meta", { name: "description", content: description }],
        ["meta", { property: "og:title", content: pageData.title }],
        ["meta", { property: "og:description", content: description }],
      ],
    };
  },
});
