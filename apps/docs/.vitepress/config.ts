import { defineConfig } from "vitepress";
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

export default defineConfig({
  title: "Meridian",
  description:
    "Stablecoin yield aggregator on Stellar, built for emerging market savers.",
  base: "/docs/",
  sitemap: { hostname: "https://usemeridian.vercel.app/docs/" },
  lastUpdated: true,
  vite: { server: { port: 3002 } },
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
          { text: "API Layer", link: "/architecture/api" },
          { text: "Vault Contract", link: "/architecture/vault-contract" },
          { text: "Signing Flow", link: "/architecture/signing-flow" },
        ],
      },
      {
        text: "Strategies",
        items: [
          {
            text: "Architecture Overview",
            link: "/strategies/architecture",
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
        ],
      },
      {
        text: "Operations",
        items: [
          { text: "Local Development", link: "/operations/local-development" },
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
            text: "Incident Response",
            link: "/operations/incident-response",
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
