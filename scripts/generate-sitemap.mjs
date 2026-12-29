import fs from "node:fs";
import path from "node:path";

const root = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  ".."
);
const outDir = path.join(root, "dist");
const docsSitemap = path.join(root, "apps/docs/.vitepress/dist/sitemap.xml");

if (!fs.existsSync(docsSitemap)) {
  throw new Error(`Docs sitemap not found: ${docsSitemap}`);
}

const docsXml = fs.readFileSync(docsSitemap, "utf8");
const urls = ["https://usemeridian.vercel.app/"];
for (const match of docsXml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
  if (!urls.includes(match[1])) urls.push(match[1]);
}

const xml = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ...urls.map(
    (url) => `  <url><loc>${url.replaceAll("&", "&amp;")}</loc></url>`
  ),
  "</urlset>",
  "",
].join("\n");

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "sitemap.xml"), xml);
