# Changesets

This directory configures [Changesets](https://github.com/changesets/changesets) for Meridian's maintainer-triggered release workflow.

**Contributors do not need to add changesets.** Maintainers own `CHANGELOG.md` and trigger releases via the `Release` GitHub Actions workflow (`.github/workflows/release.yml`), which generates a changeset for the fixed package group, versions the packages together, and dates the `[Unreleased]` section of `CHANGELOG.md`.
