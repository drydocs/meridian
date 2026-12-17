import fs from "node:fs";
import path from "node:path";

const root = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  ".."
);
const config = JSON.parse(
  fs.readFileSync(path.join(root, "vercel.json"), "utf8")
);
const appAdminHeaders = config.headers?.filter(
  (entry) => entry.source === "/app/:path*" || entry.source === "/admin/:path*"
);

if (appAdminHeaders?.length !== 2) {
  throw new Error("vercel.json is missing app/admin noindex headers");
}

for (const entry of appAdminHeaders) {
  const robots = entry.headers?.find(
    (header) => header.key.toLowerCase() === "x-robots-tag"
  )?.value;
  if (robots !== "noindex") {
    throw new Error(
      `Expected ${entry.source} X-Robots-Tag: noindex, got ${robots ?? "missing"}`
    );
  }
}

console.log("Security-header expectations passed");
