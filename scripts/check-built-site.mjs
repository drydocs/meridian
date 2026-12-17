import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

function fail(errors, message) {
  errors.push(message);
}

function resolveInternal(target, htmlFile, distDir) {
  let pathname;
  if (target.startsWith("/")) {
    pathname = target;
  } else {
    const relativeRoot = path
      .relative(distDir, path.dirname(htmlFile))
      .split(path.sep)
      .join("/");
    const base = relativeRoot
      ? `/${relativeRoot}/${path.basename(htmlFile)}`
      : `/${path.basename(htmlFile)}`;
    pathname = new URL(target, `https://built.invalid${base}`).pathname;
  }
  pathname = decodeURIComponent(pathname.split("#")[0]);
  const candidates =
    pathname === "/"
      ? [path.join(distDir, "index.html")]
      : [
          path.join(distDir, pathname),
          path.join(distDir, `${pathname.replace(/\/$/, "")}.html`),
          path.join(distDir, pathname.replace(/\/$/, ""), "index.html"),
        ];
  return candidates.some((candidate) => fs.existsSync(candidate));
}

export function checkBuiltSite(distDir) {
  distDir = path.resolve(distDir);
  const errors = [];
  if (!fs.existsSync(path.join(distDir, "robots.txt")))
    fail(errors, "dist/robots.txt is missing");
  if (!fs.existsSync(path.join(distDir, "sitemap.xml")))
    fail(errors, "dist/sitemap.xml is missing");

  const htmlFiles = walk(distDir).filter((file) => file.endsWith(".html"));
  const checkedRoots = htmlFiles.filter(
    (file) =>
      file === path.join(distDir, "index.html") ||
      file.startsWith(path.join(distDir, "docs") + path.sep)
  );

  for (const file of checkedRoots) {
    const html = fs.readFileSync(file, "utf8");
    for (const tag of html.matchAll(/<meta\b[^>]*>/gi)) {
      const meta = tag[0];
      const property = meta.match(/\b(?:property|name)=["']([^"']+)["']/i)?.[1];
      const url = meta.match(/\bcontent=["']([^"']+)["']/i)?.[1];
      if (
        !url ||
        !["og:image", "twitter:image"].includes(property?.toLowerCase())
      )
        continue;
      let parsed;
      try {
        parsed = new URL(url);
      } catch {
        fail(
          errors,
          `${path.relative(distDir, file)} has non-absolute ${property}: ${url}`
        );
        continue;
      }
      if (!["http:", "https:"].includes(parsed.protocol)) {
        fail(
          errors,
          `${path.relative(distDir, file)} has non-absolute ${property}: ${url}`
        );
        continue;
      }
      const asset = path.join(
        distDir,
        decodeURIComponent(parsed.pathname).replace(/^\/+/, "")
      );
      if (!fs.existsSync(asset))
        fail(
          errors,
          `${path.relative(distDir, file)} ${property} file is missing: ${parsed.pathname}`
        );
    }

    for (const match of html.matchAll(/(?:href|src)=["']([^"']+)["']/gi)) {
      const target = match[1];
      if (
        !target ||
        target.startsWith("#") ||
        /^(?:[a-z]+:|\/\/)/i.test(target)
      )
        continue;
      if (!resolveInternal(target, file, distDir)) {
        fail(
          errors,
          `${path.relative(distDir, file)} unresolved internal reference: ${target}`
        );
      }
    }
  }

  const appIndex = path.join(distDir, "app", "index.html");
  if (!fs.existsSync(appIndex)) {
    fail(errors, "dist/app/index.html is missing");
  } else {
    const appHtml = fs.readFileSync(appIndex, "utf8");
    if (
      !/<meta[^>]+name=["']robots["'][^>]+content=["']noindex["'][^>]*>/i.test(
        appHtml
      )
    ) {
      fail(errors, "dist/app/index.html is missing the noindex robots meta");
    }
  }

  return errors;
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : "";
if (invokedPath === import.meta.url) {
  const distDir =
    process.argv[2] ??
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist");
  const errors = checkBuiltSite(distDir);
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exit(1);
  }
  console.log(`Built-site checks passed for ${distDir}`);
}
