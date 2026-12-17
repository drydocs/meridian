#!/usr/bin/env tsx
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

interface AuditException {
  module: string;
  ids: string[];
  owner: string;
  expires: string;
  reason?: string;
}

interface AuditAllowlist {
  exceptions: AuditException[];
}

interface AuditAdvisory {
  id: number | string;
  module_name: string;
  severity: string;
  title: string;
  url: string;
}

interface AuditReport {
  advisories?: Record<string, AuditAdvisory>;
}

const REPO_ROOT = join(__dirname, "..");
const ALLOWLIST_PATH = join(__dirname, "audit-allowlist.json");
const PNPM = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

function loadAllowlist(): AuditAllowlist {
  const parsed = JSON.parse(
    readFileSync(ALLOWLIST_PATH, "utf8")
  ) as AuditAllowlist;
  if (!Array.isArray(parsed.exceptions)) {
    throw new Error("audit-allowlist.json must contain an exceptions array");
  }
  for (const exception of parsed.exceptions) {
    if (
      !exception.module ||
      !Array.isArray(exception.ids) ||
      exception.ids.length === 0 ||
      !exception.owner ||
      !exception.expires
    ) {
      throw new Error(
        "Each audit exception needs module, ids, owner, and expires"
      );
    }
  }
  return parsed;
}

function runAudit(): AuditReport {
  try {
    const output = execFileSync(PNPM, ["audit", "--json"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      maxBuffer: 50 * 1024 * 1024,
      shell: process.platform === "win32",
    });
    return JSON.parse(output) as AuditReport;
  } catch (error) {
    const stdout = (error as { stdout?: string | Buffer }).stdout;
    if (!stdout) {
      throw error;
    }
    return JSON.parse(stdout.toString()) as AuditReport;
  }
}

function advisoryId(advisory: AuditAdvisory): string {
  return advisory.url.split("/").pop() ?? String(advisory.id);
}

function main(): void {
  const allowlist = loadAllowlist();
  const report = runAudit();
  const today = new Date().toISOString().slice(0, 10);
  const failures: string[] = [];
  let checked = 0;
  let allowlisted = 0;

  for (const advisory of Object.values(report.advisories ?? {})) {
    if (advisory.severity !== "high" && advisory.severity !== "critical") {
      continue;
    }
    checked += 1;
    const id = advisoryId(advisory);
    const exception = allowlist.exceptions.find(
      (entry) => entry.module === advisory.module_name && entry.ids.includes(id)
    );
    if (!exception) {
      failures.push(
        `${advisory.module_name} ${id}: ${advisory.severity} advisory is not allowlisted (${advisory.title})`
      );
      continue;
    }
    allowlisted += 1;
    if (exception.expires < today) {
      failures.push(
        `${advisory.module_name} ${id}: audit exception expired on ${exception.expires}`
      );
    }
  }

  if (failures.length > 0) {
    throw new Error(
      `JavaScript audit check failed:\n${failures
        .map((failure) => `  ${failure}`)
        .join("\n")}`
    );
  }
  console.log(
    `Checked ${checked} high or critical advisories; ${allowlisted} allowlisted.`
  );
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
