#!/usr/bin/env tsx
/**
 * Release preflight check.
 *
 *   pnpm release:check
 *
 * Fails when CHANGELOG.md has no `## [Unreleased]` heading or when the five
 * packages in the fixed release group do not share one version.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkReleaseState,
  RELEASE_GROUP_PACKAGES,
  type ReleasePackageInfo,
} from "../packages/shared/src/release";

const REPO_ROOT = join(__dirname, "..");

const PACKAGE_PATHS: Record<(typeof RELEASE_GROUP_PACKAGES)[number], string> = {
  "@meridian/sdk": "packages/sdk/package.json",
  "@meridian/shared": "packages/shared/package.json",
  "@meridian/api-core": "packages/api-core/package.json",
  "@meridian/stellar-sdk-helpers": "packages/stellar-sdk-helpers/package.json",
  "@meridian/strategies": "packages/strategies/package.json",
};

function loadGroupedPackages(): ReleasePackageInfo[] {
  return RELEASE_GROUP_PACKAGES.map((name) => {
    const filePath = join(REPO_ROOT, PACKAGE_PATHS[name]);
    const pkg = JSON.parse(readFileSync(filePath, "utf8")) as {
      name?: string;
      version?: string;
    };
    return {
      name: pkg.name ?? name,
      version: pkg.version ?? "",
    };
  });
}

function main(): void {
  const changelogPath = join(REPO_ROOT, "CHANGELOG.md");
  const changelog = readFileSync(changelogPath, "utf8");
  const packages = loadGroupedPackages();
  const result = checkReleaseState(packages, changelog);

  if (!result.ok) {
    for (const error of result.errors) {
      console.error(`release:check: ${error}`);
    }
    process.exit(1);
  }

  console.log(
    `release:check: OK (${RELEASE_GROUP_PACKAGES.length} grouped packages at v${result.version})`
  );
}

main();
