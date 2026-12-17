import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkBuiltSite } from "./check-built-site.mjs";

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "meridian-built-"));
  fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
  fs.mkdirSync(path.join(dir, "app"), { recursive: true });
  fs.writeFileSync(path.join(dir, "robots.txt"), "User-agent: *");
  fs.writeFileSync(path.join(dir, "sitemap.xml"), "<urlset/>");
  fs.writeFileSync(path.join(dir, "og_image.png"), "");
  fs.writeFileSync(
    path.join(dir, "index.html"),
    '<html><head><meta property="og:image" content="https://usemeridian.vercel.app/og_image.png"></head><body><a href="./missing.html">missing</a></body></html>'
  );
  fs.writeFileSync(path.join(dir, "docs", "index.html"), "<html></html>");
  fs.writeFileSync(
    path.join(dir, "app", "index.html"),
    '<html><head><meta name="robots" content="noindex"></head></html>'
  );
  return dir;
}

test("reports a deliberately broken landing link", () => {
  const dir = fixture();
  const errors = checkBuiltSite(dir);
  assert.ok(
    errors.some((error) =>
      error.includes("unresolved internal reference: ./missing.html")
    )
  );
});
