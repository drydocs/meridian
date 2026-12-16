import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function collectKeys(obj, prefix = "") {
  const keys = [];
  for (const [key, value] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      keys.push(...collectKeys(value, full));
    } else {
      keys.push(full);
    }
  }
  return keys.sort();
}

export function assertContentParity(enContent, frContent) {
  const enKeys = new Set(collectKeys(enContent));
  const frKeys = new Set(collectKeys(frContent));
  const missingInFr = [...enKeys].filter((k) => !frKeys.has(k));
  const missingInEn = [...frKeys].filter((k) => !enKeys.has(k));
  if (missingInFr.length > 0 || missingInEn.length > 0) {
    const parts = [];
    if (missingInFr.length > 0) {
      parts.push(`missing in fr.json: ${missingInFr.join(", ")}`);
    }
    if (missingInEn.length > 0) {
      parts.push(`missing in en.json: ${missingInEn.join(", ")}`);
    }
    throw new Error(`Landing content key mismatch (${parts.join("; ")})`);
  }
}

function lookup(obj, path) {
  return path.split(".").reduce((acc, part) => {
    if (acc === null || acc === undefined || typeof acc !== "object") {
      return undefined;
    }
    return acc[part];
  }, obj);
}

export function renderLanding(template, content) {
  const normalized = template.replace(/\r\n/g, "\n");
  return normalized.replace(/\{\{([a-zA-Z0-9_.]+)\}\}/g, (_match, keyPath) => {
    const value = lookup(content, keyPath);
    if (value === undefined) {
      throw new Error(`Missing landing content key: ${keyPath}`);
    }
    return escapeHtml(value);
  });
}

export function buildLanding(landingDir = __dirname) {
  const templatePath = join(landingDir, "index.template.html");
  const enPath = join(landingDir, "content", "en.json");
  const frPath = join(landingDir, "content", "fr.json");

  const template = readFileSync(templatePath, "utf8");
  const enContent = JSON.parse(readFileSync(enPath, "utf8"));
  const frContent = JSON.parse(readFileSync(frPath, "utf8"));

  assertContentParity(enContent, frContent);

  const enHtml = renderLanding(template, enContent);
  const frHtml = renderLanding(template, frContent);

  writeFileSync(join(landingDir, "index.html"), enHtml, "utf8");
  mkdirSync(join(landingDir, "fr"), { recursive: true });
  writeFileSync(join(landingDir, "fr", "index.html"), frHtml, "utf8");

  return { enHtml, frHtml };
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) ===
    fileURLToPath(new URL(`file:///${process.argv[1].replace(/\\/g, "/")}`))
) {
  buildLanding();
  console.log("Built apps/landing/index.html and apps/landing/fr/index.html");
}
