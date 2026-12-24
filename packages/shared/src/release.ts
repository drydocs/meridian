export const RELEASE_GROUP_PACKAGES = [
  "@meridian/sdk",
  "@meridian/shared",
  "@meridian/api-core",
  "@meridian/stellar-sdk-helpers",
  "@meridian/strategies",
] as const;

export interface ReleasePackageInfo {
  name: string;
  version: string;
}

export interface ReleaseCheckResult {
  ok: boolean;
  version: string | null;
  errors: string[];
}

const UNRELEASED_HEADING_RE = /^## \[Unreleased\]\s*$/m;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Verify that CHANGELOG.md has an `[Unreleased]` heading and that all five
 * packages in the fixed release group share one version.
 */
export function checkReleaseState(
  packages: readonly ReleasePackageInfo[],
  changelog: string
): ReleaseCheckResult {
  const errors: string[] = [];

  if (!UNRELEASED_HEADING_RE.test(changelog)) {
    errors.push("CHANGELOG.md is missing a `## [Unreleased]` heading.");
  }

  const byName = new Map(packages.map((pkg) => [pkg.name, pkg.version]));
  const versions = new Map<string, string[]>();

  for (const name of RELEASE_GROUP_PACKAGES) {
    const version = byName.get(name);
    if (!version) {
      errors.push(`Missing version for grouped package ${name}.`);
      continue;
    }
    const list = versions.get(version) ?? [];
    list.push(name);
    versions.set(version, list);
  }

  if (versions.size > 1) {
    const detail = Array.from(versions.entries())
      .map(([ver, names]) => `${ver} (${names.join(", ")})`)
      .join("; ");
    errors.push(`Grouped packages do not share one version: ${detail}.`);
  }

  const sharedVersion =
    versions.size === 1 && errors.length === 0
      ? (Array.from(versions.keys())[0] ?? null)
      : null;

  return {
    ok: errors.length === 0,
    version: sharedVersion,
    errors,
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Move the contents of `## [Unreleased]` into a dated `## [version] - date`
 * section and leave a fresh empty `## [Unreleased]` section above it.
 */
export function rollChangelog(
  changelog: string,
  version: string,
  date: string
): string {
  if (!SEMVER_RE.test(version)) {
    throw new Error(`Invalid release version: ${version}`);
  }
  if (!ISO_DATE_RE.test(date)) {
    throw new Error(`Invalid release date (expected YYYY-MM-DD): ${date}`);
  }

  const normalized = changelog.replace(/\r\n/g, "\n");
  const match = UNRELEASED_HEADING_RE.exec(normalized);
  if (!match || match.index === undefined) {
    throw new Error("CHANGELOG.md is missing a `## [Unreleased]` heading.");
  }

  const existingVersionRe = new RegExp(
    `^## \\[${escapeRegExp(version)}\\](?:\\s|$)`,
    "m"
  );
  if (existingVersionRe.test(normalized)) {
    throw new Error(`CHANGELOG.md already contains a section for ${version}.`);
  }

  const headingEnd = match.index + match[0].length;
  const afterHeading = normalized.slice(headingEnd);
  const nextReleaseMatch = /\n## \[/.exec(afterHeading);

  const rawSection =
    nextReleaseMatch && nextReleaseMatch.index !== undefined
      ? afterHeading.slice(0, nextReleaseMatch.index)
      : afterHeading;
  const remainder =
    nextReleaseMatch && nextReleaseMatch.index !== undefined
      ? afterHeading.slice(nextReleaseMatch.index + 1)
      : "";

  const hasTrailingRule = /\n---\s*$/.test(rawSection);
  const body = rawSection.replace(/\n---\s*$/, "").trim();

  const prefix = normalized.slice(0, match.index);
  const parts: string[] = [
    `${prefix}## [Unreleased]\n`,
    `## [${version}] - ${date}\n`,
  ];

  if (body.length > 0) {
    parts.push(`${body}\n`);
  }

  if (remainder.length > 0) {
    parts.push(hasTrailingRule ? `---\n\n${remainder}` : remainder);
  }

  return parts.join("\n").replace(/\n{3,}/g, "\n\n");
}

/**
 * Extract the release notes body for a specific `## [version]` section.
 */
export function extractChangelogSection(
  changelog: string,
  version: string
): string {
  const normalized = changelog.replace(/\r\n/g, "\n");
  const headingRe = new RegExp(
    `^## \\[${escapeRegExp(version)}\\][^\\n]*$`,
    "m"
  );
  const match = headingRe.exec(normalized);
  if (!match || match.index === undefined) {
    throw new Error(`CHANGELOG.md has no section for version ${version}.`);
  }

  const afterHeading = normalized.slice(match.index + match[0].length);
  const nextReleaseMatch = /\n## \[/.exec(afterHeading);
  const rawSection =
    nextReleaseMatch && nextReleaseMatch.index !== undefined
      ? afterHeading.slice(0, nextReleaseMatch.index)
      : afterHeading;

  return rawSection.replace(/\n---\s*$/, "").trim();
}
