#!/usr/bin/env tsx
/**
 * Changelog helper used by .github/workflows/release.yml.
 *
 *   tsx scripts/release-changelog.ts roll <version> [YYYY-MM-DD]
 *   tsx scripts/release-changelog.ts notes <version>
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  extractChangelogSection,
  rollChangelog,
} from "../packages/shared/src/release";

const REPO_ROOT = join(__dirname, "..");
const CHANGELOG_PATH = join(REPO_ROOT, "CHANGELOG.md");

function main(): void {
  const [command, version, dateArg] = process.argv.slice(2);
  if (!command || !version) {
    console.error(
      "Usage: tsx scripts/release-changelog.ts <roll|notes> <version> [YYYY-MM-DD]"
    );
    process.exit(1);
  }

  const changelog = readFileSync(CHANGELOG_PATH, "utf8");

  if (command === "roll") {
    const date = dateArg ?? new Date().toISOString().slice(0, 10);
    const updated = rollChangelog(changelog, version, date);
    writeFileSync(CHANGELOG_PATH, updated, "utf8");
    return;
  }

  if (command === "notes") {
    const notes = extractChangelogSection(changelog, version);
    process.stdout.write(`${notes}\n`);
    return;
  }

  console.error(`Unknown command: ${command}`);
  process.exit(1);
}

main();
