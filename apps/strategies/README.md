# @meridian/strategies-app

React + Vite front end for browsing and simulating Meridian strategies. It
consumes the `@meridian/strategies` engine package.

## Development

```sh
pnpm --filter @meridian/strategies-app dev
```

## Testing

Tests use [Vitest](https://vitest.dev) with the `jsdom` environment and
[Testing Library](https://testing-library.com/docs/react-testing-library/intro/)
(`globals: true`, so `describe`/`it`/`expect` need no imports). Setup lives in
`vitest.config.ts`. Test files sit under `src/__tests__/`.

```sh
# Run the suite once
pnpm --filter @meridian/strategies-app test

# Run the suite with v8 coverage (text summary + lcov in ./coverage)
pnpm --filter @meridian/strategies-app coverage
```

The `coverage` command enforces minimum thresholds and fails when coverage
drops below them. The thresholds live in `coverage.thresholds` in
`vitest.config.ts` (statements 90%, branches 79%, functions 92%, lines 91%).
Raise them when coverage improves; do not lower them to make a change pass.

Both commands pass when no tests are found (`--passWithNoTests`). From the
repository root, `pnpm test` and `pnpm coverage` run every workspace package
through Turbo.

## Visual Regression Testing

Visual regression tests use [Playwright](https://playwright.dev) with
`toHaveScreenshot` to capture the app shell and empty states at two viewport
sizes (1280×720 desktop, 390×844 mobile). Animations and transitions are
disabled for deterministic snapshots. Baselines live in `e2e/__snapshots__/`.

```sh
# Run visual tests (builds the app first)
pnpm --filter @meridian/strategies-app test:e2e

# Update baselines after intentional UI changes
pnpm --filter @meridian/strategies-app test:e2e:update
```

### Reviewing and Updating Baselines

1. **Run the tests locally** to generate new snapshots:

   ```sh
   pnpm --filter @meridian/strategies-app build
   pnpm --filter @meridian/strategies-app test:e2e:update
   ```

2. **Review the changes** in `e2e/__snapshots__/` (new or updated PNG
   baselines). Pixel differences from a failed run are written to
   `test-results/`.

3. **Commit the updated baselines** if the visual changes are intentional.

4. **In CI**, the "Strategies Visual" job runs on PRs touching
   `apps/strategies/**` or `packages/strategies/**`. It uploads the baselines
   and `test-results/` as a `strategies-visual-diffs` artifact for review.
   This job is **not a required check** — it surfaces visual regressions
   without blocking merges.

### Configuration

- Viewports: `chromium-desktop` (1280×720) and `chromium-mobile` (390×844)
- Diff tolerance: `maxDiffPixelRatio: 0.01` (1% of pixels may differ)
- Animations are disabled by `toHaveScreenshot` while capturing
- Snapshots served via `vite preview` on port 3003
