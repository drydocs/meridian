import { describe, expect, it } from "vitest";
import {
  checkReleaseState,
  extractChangelogSection,
  RELEASE_GROUP_PACKAGES,
  rollChangelog,
} from "./release";

const SAMPLE_CHANGELOG = `# Changelog

---

## [Unreleased]

### Added

- New SDK retry policy.

---

## [0.1.0] - 2026-05-09

### Added

- Initial release.
`;

function groupedPackages(version = "0.1.0") {
  return RELEASE_GROUP_PACKAGES.map((name) => ({ name, version }));
}

describe("checkReleaseState", () => {
  it("passes when CHANGELOG.md has [Unreleased] and all grouped packages share one version", () => {
    const result = checkReleaseState(
      groupedPackages("0.2.0"),
      SAMPLE_CHANGELOG
    );
    expect(result).toEqual({
      ok: true,
      version: "0.2.0",
      errors: [],
    });
  });

  it("fails when CHANGELOG.md has no [Unreleased] heading", () => {
    const withoutUnreleased = `# Changelog\n\n## [0.1.0] - 2026-05-09\n\n- Initial.\n`;
    const result = checkReleaseState(
      groupedPackages("0.1.0"),
      withoutUnreleased
    );
    expect(result.ok).toBe(false);
    expect(result.version).toBeNull();
    expect(result.errors).toContain(
      "CHANGELOG.md is missing a `## [Unreleased]` heading."
    );
  });

  it("fails when grouped packages do not share one version", () => {
    const pkgs = groupedPackages("0.1.0");
    pkgs[2] = { name: RELEASE_GROUP_PACKAGES[2], version: "0.2.0" };
    const result = checkReleaseState(pkgs, SAMPLE_CHANGELOG);
    expect(result.ok).toBe(false);
    expect(result.version).toBeNull();
    expect(result.errors[0]).toMatch(/do not share one version/);
  });

  it("fails when a grouped package is missing", () => {
    const pkgs = groupedPackages("0.1.0").slice(0, -1);
    const result = checkReleaseState(pkgs, SAMPLE_CHANGELOG);
    expect(result.ok).toBe(false);
    expect(result.errors[0]).toMatch(/Missing version for grouped package/);
  });
});

describe("rollChangelog", () => {
  it("moves [Unreleased] into a dated release section with a fresh [Unreleased] above it", () => {
    const rolled = rollChangelog(SAMPLE_CHANGELOG, "0.2.0", "2026-12-17");
    expect(rolled).toContain("## [Unreleased]\n\n## [0.2.0] - 2026-12-17");
    expect(rolled).toContain("- New SDK retry policy.");
    expect(rolled).toContain("## [0.1.0] - 2026-05-09");
    expect(extractChangelogSection(rolled, "0.2.0")).toBe(
      "### Added\n\n- New SDK retry policy."
    );
  });

  it("throws if [Unreleased] heading is missing", () => {
    expect(() => rollChangelog("# Changelog\n", "0.2.0", "2026-12-17")).toThrow(
      /missing a `## \[Unreleased\]` heading/
    );
  });

  it("throws if the target version already exists", () => {
    expect(() =>
      rollChangelog(SAMPLE_CHANGELOG, "0.1.0", "2026-12-17")
    ).toThrow(/already contains a section for 0\.1\.0/);
  });
});

describe("extractChangelogSection", () => {
  it("extracts an existing release section without trailing separators", () => {
    expect(extractChangelogSection(SAMPLE_CHANGELOG, "0.1.0")).toBe(
      "### Added\n\n- Initial release."
    );
  });

  it("throws when the requested version is not in CHANGELOG.md", () => {
    expect(() => extractChangelogSection(SAMPLE_CHANGELOG, "9.9.9")).toThrow(
      /has no section for version 9\.9\.9/
    );
  });
});
