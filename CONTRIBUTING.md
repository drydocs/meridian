# Contributing to Meridian

Thank you for considering a contribution to Meridian. Meridian is an open-source stablecoin yield aggregator on Stellar and Soroban, and contributions across TypeScript, Rust, and frontend UI are welcome.

This document is the single source of truth for contributing. Please read it in full before opening an issue or pull request.

---

## Table of Contents

- [Code of Conduct](#code-of-conduct)
- [Ways to Contribute](#ways-to-contribute)
- [First-Time Contributors](#first-time-contributors)
- [Prerequisites](#prerequisites)
- [Getting Started](#getting-started)
- [Project Structure](#project-structure)
- [Opening Issues](#opening-issues)
- [Security Vulnerabilities](#security-vulnerabilities)
- [Branch Naming](#branch-naming)
- [Commit Convention](#commit-convention)
- [Code Standards](#code-standards)
- [Pull Request Process](#pull-request-process)
- [GitHub Actions Security](#github-actions-security)
- [Running Checks Locally](#running-checks-locally)
- [Getting Help](#getting-help)

---

## Code of Conduct

Participation in this project is governed by the [Meridian Code of Conduct](CODE_OF_CONDUCT.md). By contributing, you agree to uphold it. Violations may be reported via [GitHub Discussions](https://github.com/drydocs/meridian/discussions) (select the Q&A category and mark it private if needed).

---

## Ways to Contribute

**In scope:**

- Bug reports and bug fixes
- Features that have been discussed and approved in a GitHub Discussion
- Documentation -- README, JSDoc, guides, inline comments
- Additional test coverage for any package
- Performance improvements with benchmarks
- Dependency updates and CI improvements

**Not accepted:**

- Unsolicited refactors of code you did not introduce -- if cleanup is needed, open a `[Chore]` issue first
- Features that have not been approved in a GitHub Discussion -- PRs for unapproved features will be closed without review
- PRs that bundle multiple unrelated changes -- one PR per issue, always
- Changes to formatting or naming conventions that contradict the existing code style

If you are unsure whether a contribution fits, open a GitHub Discussion before writing any code.

---

## First-Time Contributors

If this is your first open-source contribution, start here:

1. Filter issues by [`good first issue`](https://github.com/drydocs/meridian/issues?q=is%3Aopen+label%3A%22good+first+issue%22) -- these are fully isolated tasks that do not require deep knowledge of Stellar or Soroban.
2. Comment on the issue to signal you are picking it up before starting.
3. Follow the [Getting Started](#getting-started) guide below to set up the project.
4. When your PR is ready, follow the [Pull Request Process](#pull-request-process) section exactly.

---

## Prerequisites

Before cloning, confirm you have the required tools installed:

| Tool           | Required version | Check               |
| -------------- | ---------------- | ------------------- |
| Node.js        | `22.x`           | `node --version`    |
| pnpm           | `9.x`            | `pnpm --version`    |
| Rust toolchain | stable (latest)  | `rustc --version`   |
| Stellar CLI    | latest           | `stellar --version` |

Rust and the Stellar CLI (`cargo install stellar-cli`; the binary is `stellar`, the older `soroban-cli` is deprecated) are only required if you are working on the smart contracts in `packages/contracts`. TypeScript-only contributors can skip them.

To install pnpm at the correct version:

```bash
npm install -g pnpm@9
```

### Toolchain Version Pinning

Meridian pins its supported Node.js and pnpm versions to ensure consistent local development and CI environments:

- **Node.js**: The supported Node.js major version is pinned in `.node-version` and `.nvmrc` (`22`). CI workflows (`.github/workflows/ci.yml` and `.github/workflows/verify-contract-addresses.yml`) read `.node-version` via `actions/setup-node`'s `node-version-file` input.
- **pnpm**: The package manager is declared in `package.json` under `"packageManager"` (`pnpm@9.0.0`) and enforced in `"engines"`.
- **Preinstall Enforcement**: A preinstall check (`scripts/check-version.js`) runs before `pnpm install` to verify that the active Node.js and package manager versions match the repository pins. If an unsupported version is detected, it fails with a clear error message.

#### Updating the Version Pins

When upgrading the repository toolchain (e.g. migrating to a newer Node.js LTS or pnpm major version):

1. **Update `.node-version` and `.nvmrc`**: Update the major version number (e.g., `22`) in both `.node-version` and `.nvmrc`.
2. **Update `package.json`**:
   - Update `"packageManager"` with the new target version (e.g., `"pnpm@10.0.0"`).
   - Update the `"engines"` field (`"node"` and `"pnpm"`) to reflect the supported ranges.
3. **Update Documentation**: Update the versions listed in the Prerequisites table in this file.
4. **Verify**: Run `pnpm install`, `pnpm lint`, and `pnpm typecheck` to confirm the new versions pass all checks.

---

## Getting Started

1. Fork the repo on GitHub, then clone your fork:

   ```bash
   git clone https://github.com/<your-username>/meridian.git
   cd meridian
   ```

2. Add the upstream remote so you can keep your fork in sync:

   ```bash
   git remote add upstream https://github.com/drydocs/meridian.git
   ```

3. Before starting any work, sync your fork with upstream:

   ```bash
   git fetch upstream
   git checkout main
   git rebase upstream/main
   ```

4. Install dependencies:

   ```bash
   pnpm install
   ```

5. Bootstrap your local environment and start Redis + the Upstash-compatible REST proxy:

   ```bash
   pnpm dev:setup
   docker compose up -d
   ```

   `pnpm dev:setup` copies `.env.example` to `.env.local` (without overwriting an existing file), generates `MERIDIAN_ADMIN_SESSION_SECRET`, points `REDIS_URL` and `UPSTASH_REDIS_REST_*` at the local compose services, validates required variables, and builds the workspace packages.

   If you open the repository in a Dev Container (`.devcontainer/devcontainer.json`), the compose stack and `pnpm dev:setup` run automatically.

   | Variable                        | Required for | Description                                                                                                      |
   | ------------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------- |
   | `PORT`                          | API          | Port for the Fastify API server. Default `3001`.                                                                 |
   | `ALLOWED_ORIGIN`                | API          | CORS allowed origin. Default `https://usemeridian.vercel.app`.                                                   |
   | `STELLAR_NETWORK`               | API, SDK     | Target network: `testnet` or `mainnet`. Default `mainnet`; `.env.example` sets `testnet` for local dev.          |
   | `REDIS_URL`                     | API          | Redis connection string for `api-local` rate limiting (`redis://localhost:6379` with `docker-compose.yml`).      |
   | `UPSTASH_REDIS_REST_URL`        | API, SDK     | Upstash REST endpoint (`http://localhost:8079` with `docker-compose.yml`) used by admin auth and shared caches.  |
   | `UPSTASH_REDIS_REST_TOKEN`      | API, SDK     | Bearer token for the Upstash REST proxy (`local-dev-token` in `docker-compose.yml`).                             |
   | `MERIDIAN_ADMIN_SESSION_SECRET` | API          | HMAC secret (at least 32 characters) for admin sessions; auto-generated by `pnpm dev:setup`.                     |
   | `DEFINDEX_VAULT_ID`             | API          | DeFindex vault contract address (C-address). Leave empty to disable DeFindex; only Blend positions are returned. |
   | `VITE_API_URL`                  | Web          | URL the web app uses to reach the API. Default `http://localhost:3001`.                                          |
   | `VITE_BLEND_FAUCET_URL`         | Web          | Overrides Blend's testnet faucet endpoint. Leave empty to use the default.                                       |

6. Start the development servers (and optionally run the local smoke test):

   ```bash
   pnpm dev
   # Web:    http://localhost:3000
   # API:    http://localhost:3001
   # Health: http://localhost:3001/health
   # Smoke:  pnpm smoke:local
   ```

7. Confirm the full check suite passes before making any changes:

   ```bash
   pnpm lint && pnpm typecheck && pnpm test
   ```

   Note: generated Soroban contract test snapshots under `packages/contracts/**/test_snapshots` are ignored by Git and should not be committed manually.

---

## Project Structure

Meridian is a pnpm monorepo managed with Turborepo:

```text
meridian/
  apps/
    web/        -- Vite + React frontend (Freighter wallet, yield dashboard)
    api-local/  -- Fastify API, local dev only (yield aggregation, Soroban tx building)
    docs/       -- Documentation site (VitePress)
    landing/    -- Landing page
    strategies/ -- Strategies simulation and visualization dashboard
  api/          -- Vercel serverless functions (api/v1/...), the production API
  packages/
    api-core/   -- Framework-agnostic route handlers shared by both servers
    contracts/  -- Soroban smart contracts (Rust)
    sdk/        -- Public TypeScript SDK (@meridian/sdk)
    shared/     -- Shared utilities used by both api and web
    stellar-sdk-helpers/ -- Typed wrappers around @stellar/stellar-sdk
    strategies/ -- Strategy engine and simulation library (@meridian/strategies)
```

Changes to `packages/` affect multiple apps. If you modify a shared package, run the full check suite from the repo root.

---

## Opening Issues

Use one of the two GitHub issue templates. Blank issues are disabled.

### Title format

Every issue title must use the bracket prefix format:

```text
[Type] Short imperative description
```

| Prefix             | When to use                                 |
| ------------------ | ------------------------------------------- |
| `[Bug]` or `[Fix]` | Something is broken or behaving incorrectly |
| `[Feature]`        | New capability or significant enhancement   |
| `[Frontend]`       | Frontend-scoped work (React, UI, Tailwind)  |
| `[Test]`           | Adds or improves test coverage              |
| `[Docs]`           | Documentation, README, JSDoc, guides        |
| `[Chore]`          | Refactor, cleanup, dependency update, CI    |

### Which template to use

- **Bug Report** -- for anything broken, incorrect, or behaving unexpectedly
- **Feature Request** -- for features, frontend tasks, tests, docs, and chores

### Labels

Apply labels from all three categories before submitting. PRs linked to unlabelled issues will be asked to add labels before review begins.

| Category   | Pick           | Options                                                                         |
| ---------- | -------------- | ------------------------------------------------------------------------------- |
| Purpose    | one            | `bug`, `enhancement`, `docs`, `testing`, `chore`, `security`                    |
| Area       | all that apply | `frontend`, `api`, `sdk`, `contracts`, `ci`, `ui`, `i18n`, `stellar`, `soroban` |
| Complexity | one            | `trivial`, `medium`, `hard`                                                     |

Use `good first issue` in place of a complexity label for tasks that are fully isolated and require no Stellar or Soroban knowledge.

---

## Security Vulnerabilities

**Do not open a public GitHub issue for security vulnerabilities.**

Report security issues via [GitHub's private vulnerability reporting](https://github.com/drydocs/meridian/security/advisories/new). Include:

- A description of the vulnerability
- Steps to reproduce
- Potential impact
- Any suggested fix (optional)

You will receive a response within 72 hours. Please allow time for the issue to be triaged and patched before public disclosure.

---

## Branch Naming

All branches must follow this pattern:

```text
<type>/<short-description>
```

**Types:** `feat`, `fix`, `docs`, `chore`, `refactor`, `test`, `ci`

**Examples:**

```text
feat/freighter-wallet-integration
fix/apy-cache-stale-data
docs/blend-integration-guide
test/yield-routing-edge-cases
```

Branches that do not match this pattern will fail the branch naming ruleset and cannot be merged.

---

## Commit Convention

Meridian uses [Conventional Commits](https://www.conventionalcommits.org/). Every commit must follow this format:

```text
<type>[(<scope>)]: <subject>
```

**Types:** `feat`, `fix`, `test`, `docs`, `refactor`, `perf`, `chore`, `ci`

**Scopes (optional):** Use the relevant package or app: `api`, `web`, `contracts`, `sdk`, `shared`, `ci`, `docs`

**Rules:**

- Subject line under 72 characters
- Use imperative mood: "add" not "added" or "adds"
- No period at the end of the subject

**Examples:**

```text
feat(api): add Blend pool APY aggregation endpoint
fix(sdk): handle Soroban RPC timeout on testnet
test(api): add edge case coverage for empty pool response
docs: update CONTRIBUTING with Soroban contract standards
chore: pin Node.js to v20 in GitHub Actions workflow
```

> Issue references (`Closes #N`) go in the **PR body**, not in commit messages. Squash merge is enforced -- the PR title becomes the squash commit, so issue refs in individual commits are discarded.

Commits that do not match the `^(feat|fix|docs|chore|refactor|test|style|ci|perf)(\(.+\))?: .{1,72}$` pattern will be blocked by the commit message ruleset.

---

## Code Standards

### Architecture Decision Records

When a change alters an accepted architectural decision, update the relevant
ADR or add a new one in [`apps/docs/architecture/adr/`](apps/docs/architecture/adr/).
Use the [ADR template](apps/docs/architecture/adr/template.md), update the
[index](apps/docs/architecture/adr/index.md), and link the record from the
affected architecture documentation. Routine changes that do not alter an
architectural decision do not need an ADR.

### TypeScript (`apps/web`, `apps/api-local`, `packages/*`)

- **Formatting:** Run `pnpm format` before committing. Prettier with default settings.
- **Linting:** Must pass `pnpm lint` with zero errors.
- **Types:** No `any`. Use `unknown` and narrow explicitly. Zod schemas are the source of truth for all external data shapes.
- **Naming:**
  - `PascalCase` for types, interfaces, classes, and React components
  - `camelCase` for variables, functions, and object keys
  - `UPPER_SNAKE_CASE` for module-level constants
  - `kebab-case` for filenames
- **Error handling:** Never swallow errors silently. Log with context and re-throw or return a typed error result.
- **No side effects at module load time.** Protocol clients must be instantiated inside functions, not at the top level of a module. Module-level `localStorage`, `navigator`, or SDK `.init()` calls are violations.
- **Comments:** Only comment on WHY, not what the code does. If the code needs a what-comment, the code should be rewritten.

### Rust / Soroban (`packages/contracts`)

- **Formatting:** Run `cargo fmt --all` before committing.
- **Linting:** Must pass `cargo clippy --all-targets -- -D warnings` with zero warnings.
- **Naming:**
  - `snake_case` for functions and variables
  - `PascalCase` for types and traits
  - `UPPER_SNAKE_CASE` for constants
- **Error handling:** Use `Result<T, E>` everywhere. No `.unwrap()` in contract code except on values that are provably infallible; explain why in an inline comment.
- **Adding a `ContractError` variant:** When adding a new variant to `ContractError` in any contract crate (`vault`, `blend-adapter`, `defindex-adapter`, or `musdc-token`), assign the next unused `u32` discriminant (never reuse or renumber existing codes), add a `///` doc comment explaining when it is raised, and document the variant with its cause and recommended client/operator response in `apps/docs/architecture/contract-errors.md`. Run `pnpm --filter @meridian/docs test` (included in `pnpm test`) to verify every variant is cataloged.
- **Documentation:** All public functions must have doc comments (`///`). Include a one-line summary and a note on any panics or preconditions.
- **Security:** Validate all inputs. Assume callers are adversarial. Never read from storage without checking the key exists first.

#### Contract WASM size budgets

Each contract's release WASM has a size budget in [`packages/contracts/wasm-size-budgets.json`](packages/contracts/wasm-size-budgets.json), keyed by the WASM file name (`meridian_vault`, `meridian_blend_adapter`, ...). The **Soroban Contract Tests** CI job builds the contracts, then runs `pnpm check:wasm-size`, which prints each contract's size, budget, share of the budget used and the delta from the PR's base commit (also shown in the job summary). It fails when a contract is over its budget, when a newly built contract has no budget, or when a budgeted contract was not built. The job only runs when contract sources, build settings or the check itself change.

To check locally (needs the `wasm32v1-none` target; uses `stellar contract build` when the Stellar CLI is installed, `cargo build --target wasm32v1-none --release` otherwise):

```bash
pnpm check:wasm-size -- --build                  # sizes vs budgets
pnpm check:wasm-size -- --build --base-ref main  # plus the delta from main
```

**Updating a budget.** When a contract grows on purpose, raise its number in `wasm-size-budgets.json` in the same PR and say in the PR description what grew and why; reviewers treat the budget change as an explicit sign-off on the larger binary. For a new contract, add an entry. Budgets are set to roughly the current size plus 10%, rounded up to a whole KiB, so routine changes don't need an update but significant growth gets a deliberate review.

#### Reproducible contract builds

Contract CI builds every contract twice in clean target directories and fails unless both builds produce the same SHA-256 for every released WASM ([#1421](https://github.com/drydocs/meridian/issues/1421)). The verified build is staged into `packages/contracts/target/wasm32v1-none/release`, and a hash manifest recording the Rust compiler, Soroban SDK, Stellar CLI and target versions is written to `packages/contracts/target/reproducible-build.json` and published as the `reproducible-build-manifest` artifact. The Rust toolchain is pinned in `packages/contracts/rust-toolchain.toml`; the Stellar CLI pin and the Rust and Soroban SDK versions of the pinned build toolchain are recorded in `packages/shared/deployed-contracts.json` under `toolchain`.

To run the same check locally:

```bash
pnpm verify:reproducible-build -- --build
# verify WASM built elsewhere against its published manifest:
pnpm verify:reproducible-build -- --no-build --manifest path/to/reproducible-build.json
```

The deploy scripts run this before uploading. `SKIP_BUILD=1` does not skip verification: it requires `REPRODUCIBLE_BUILD_MANIFEST` (default `packages/contracts/target/reproducible-build.json`) and refuses any WASM that is missing from it or whose hash differs. WASM is not byte-identical across operating systems, so use Linux (CI) for mainnet artifacts.

---

## Pull Request Process

### PR body format

Every PR must use this structure (the GitHub PR template pre-fills it):

```markdown
## Summary

- What changed and why (bullet points, not a list of files touched)

## Test plan

- [ ] `pnpm lint && pnpm typecheck && pnpm test` pass locally
- [ ] What you manually verified

Closes #N
```

`Closes #N` must reference the issue this PR resolves. PRs with no linked issue will not be reviewed.

### Changelog

Maintainers own the changelog. Contributors do not need to update it.

### Rules

1. **One PR per issue.** Do not bundle multiple issues into a single PR.
2. **Keep PRs small.** A PR that changes more than 400 lines of non-test code will be asked to split.
3. **Fill out the PR template fully.** Incomplete templates will be closed without review.
4. **All CI checks must pass** before a review will begin. Do not open a PR with known failures.
5. **Resolve all review comments** before requesting a re-review. Mark a thread as resolved only after you have addressed it.
6. **Do not force-push** after a review has started. Add new commits to address feedback so the reviewer can see what changed.
7. **Squash on merge** is enforced. Your commit history inside the branch does not need to be clean, but your PR title must follow the commit convention -- it becomes the squash commit message.

### What to expect

Pull requests are reviewed within 72 hours of submission. You will receive one of:

- **Approved** -- the PR will be merged promptly
- **Changes requested** -- address the comments and request a re-review
- **Closed** -- the PR is out of scope, a duplicate, or does not meet the standards in this guide; the closing comment will explain why

### CI Concurrency and Timeouts

All GitHub Actions workflows under `.github/workflows/` define explicit concurrency groups and per-job timeouts:

- **Concurrency groups** are keyed by workflow and ref (`${{ github.workflow }}-${{ github.ref }}`).
- **Pull request workflows** (`ci.yml`, `pr-title.yml`, `verify-contract-addresses.yml`) set `cancel-in-progress` for pull request runs so pushing a new commit cancels superseded runs on the same ref.
- **Default branch and keeper runs** are never cancelled by concurrency (`cancel-in-progress` is disabled for pushes to `main` and for `keepers.yml`), ensuring scheduled keeper runs and main-branch checks run to completion.
- **Job timeouts** (`timeout-minutes`) are set explicitly on every job, sized above observed runtimes so hung installs, builds, or tests fail promptly instead of waiting for the default 6-hour limit. When adding a new job or workflow, always include both a `concurrency` block and an explicit `timeout-minutes` value.

---

## GitHub Actions Security

Every action reference in `.github/workflows/` must use a full 40-character commit SHA, followed by a comment containing the upstream release tag or ref. Version tags alone are mutable and are not accepted.

### Updating an action pin

1. Identify the intended release from the action's official Releases page.
2. Resolve the release tag to its commit SHA. If the tag points to an annotated tag object, dereference it to the underlying commit.
3. Replace the `uses:` reference with the full commit SHA and retain the human-readable release comment, for example:

   ```yaml
   - uses: actions/checkout@<40-character-commit-sha> # v7.0.1
   ```

4. Review the action's release notes and confirm any changed inputs or permissions. Some actions use the ref name as an implicit input; when pinning those, pass the selected toolchain or tool explicitly (for example, `toolchain: stable` or `tool: cargo-llvm-cov`).
5. Run the workflow lint checks locally where possible and open a pull request with the pin and version comment changed together.

Dependabot is configured for the `github-actions` ecosystem in `.github/dependabot.yml` and checks for updates weekly. Keep that update enabled: Dependabot should update both the SHA and its version comment in the same change. Review its proposed release notes and permission changes before merging; do not replace a SHA with a floating tag to resolve a dependency alert.

The `GitHub Actions Security` workflow runs `actionlint` and `zizmor` on pull requests and pushes to `main`. Fix new findings rather than suppressing them; any narrowly scoped suppression must include a clear reason next to the affected workflow configuration.

## Running Checks Locally

Run all checks before pushing. CI will catch failures, but fixing them locally is faster.

```bash
# Full check suite (run this before every push)
pnpm lint && pnpm typecheck && pnpm test

# Individual checks
pnpm lint          # ESLint across all packages
pnpm typecheck     # tsc --noEmit across all packages
pnpm test          # Vitest across all packages
pnpm coverage      # Vitest with coverage thresholds across all packages
pnpm format        # Prettier (auto-fix)
pnpm lint:md       # markdownlint (config: .markdownlint.json)
pnpm check:links   # Internal links and heading anchors in all Markdown (needs lychee)

# Run tests for a single package
pnpm --filter @meridian/stellar-sdk-helpers test

# Run a single test file
pnpm --filter @meridian/stellar-sdk-helpers exec vitest run src/tx.test.ts

# Soroban contract checks (only needed when modifying packages/contracts)
cargo fmt --all
cargo clippy --all-targets -- -D warnings
cargo test --all
cargo build --target wasm32v1-none --release

# Regenerate TypeScript contract bindings after any contract ABI/spec change
pnpm generate:bindings
```

### Dependency audit and license checks

CI runs `pnpm audit:js` for JavaScript and `cargo audit` for Rust on every pull request. Both fail on high or critical advisories. The JavaScript gate checks [`scripts/audit-allowlist.json`](scripts/audit-allowlist.json), and the license gate checks JavaScript and Rust dependency licenses against [`scripts/license-allowlist.json`](scripts/license-allowlist.json).

Run the checks locally:

```bash
pnpm audit:js
pnpm license:check
(cd packages/contracts && cargo audit)
```

Add a license to the allowlist only when it is compatible with the project's MIT license. Exceptions require an owner and an expiry date in `scripts/license-allowlist.json`. JavaScript advisory exceptions require an owner and an expiry date in `scripts/audit-allowlist.json`, and Rust advisory exceptions require the same in `packages/contracts/.cargo/audit.toml`. Do not add secrets to the allowlist or workflow.

### Adding a new API error code

When introducing a new error code or status mapping in `packages/api-core`:

1. Define the error code string and handler response shape in `packages/api-core`.
2. Add the code, status, trigger condition, retry guidance, and recommended client action to the catalog in [`apps/docs/architecture/api-errors.md`](apps/docs/architecture/api-errors.md).
3. If introducing a new user-fixable Soroban contract error mapping, add it to `USER_FIXABLE_CONTRACT_ERRORS` in `packages/api-core/src/tx.ts` and document it in the Contract Simulation Errors table.
4. Run `pnpm --filter @meridian/docs test` to verify the catalog is complete.

### Updating the OpenAPI schema

[`docs/openapi.yaml`](docs/openapi.yaml) is the OpenAPI 3.1 description of every public `/api/v1` route. Update it in the same pull request whenever a route, status code, request body, or response body changes:

1. Add or edit the path under `paths`, with the status codes the handler can return and the request and response schemas. List every key the handler always returns under `required` in the response schema.
2. Reuse the shared entries under `components` instead of repeating schemas, and keep every `$ref` pointing at an entry that exists.
3. Run `pnpm --filter @meridian/api test`. `api/__tests__/openapi.test.ts` checks the document structure, resolves every internal reference, and fails when a route under `api/v1` is missing from the document or the document lists a route that does not exist. The conformance suite in `api/__tests__/conformance.test.ts` fails when a handler returns a status code or omits a required key that the document does not describe.

### Docs checks

The **Docs Lint & Links** CI job runs when a pull request (or a push to `main`) touches Markdown, `apps/docs`, or the checker configs. It runs `pnpm lint:md` and `pnpm check:links`, which are strict: a broken relative link, root-relative VitePress link, or heading anchor fails the job. External links are checked with `pnpm check:links:external`, which only warns on pull requests. Install the link checker locally with `brew install lychee` (or `cargo install lychee`).

Hosts that block or rate-limit CI runners, and GitHub-relative links such as `../../issues`, are allowlisted in [`lychee.toml`](lychee.toml); add a comment explaining any new entry. Heading anchors must resolve on both GitHub and VitePress, so avoid apostrophes and other punctuation in headings that are linked to.

### End-to-end tests

The e2e suite (`apps/web/e2e/`) drives the real `apps/web` and `apps/api-local` dev servers with real headless browsers via [Playwright](https://playwright.dev) across three projects: `chromium` (Desktop Chrome), `chromium-mobile` (Pixel 7), and `webkit-mobile` (iPhone 14). It hits the real API and real Stellar testnet RPC end to end; wallet extensions (Freighter, LOBSTR, xBull) and WalletConnect are mocked via fixtures in `apps/web/e2e/fixtures.ts`, since real browser extensions can't run in CI. Only needed when modifying `apps/web`, `apps/api-local`, or anything the deposit/withdraw/vault-list flows depend on.

```bash
# One-time: install Chromium and WebKit binaries
pnpm --filter @meridian/web exec playwright install chromium webkit

# Run the full cross-browser suite (boots both dev servers automatically)
pnpm --filter @meridian/web test:e2e

# Run a single browser project (for example, Desktop Chrome only)
pnpm --filter @meridian/web test:e2e -- --project=chromium

# Interactive UI mode, useful for debugging a failing spec
pnpm --filter @meridian/web test:e2e:ui
```

The desktop `E2E Tests` job is a blocking CI check, and `E2E Cross-Browser` runs all three projects (Chromium desktop, Chromium mobile, and WebKit mobile) on pull requests that change `apps/web/**` or `packages/**`. Tests that depend on live testnet RPC or other external services
(such as the vault-list APY/TVL/route assertions) stub the API with `page.route()` to keep the
suite deterministic. Real testnet RPC is still exercised in the deposit/withdraw tx-build specs, which
accept valid RPC failure states as expected outcomes. Before merging a PR, `E2E Tests` must pass (see #535).

#### Visual snapshots

`apps/web/e2e/visual-snapshots.spec.ts` captures baseline screenshots with Playwright's `toHaveScreenshot` for the dashboard, deposit tab, withdraw tab, risk disclosure modal, status page, and admin login at `1280x720` on desktop (`chromium`) and `390x844` on mobile (`chromium-mobile`, `webkit-mobile`), with animations disabled and `maxDiffPixelRatio: 0.01`. Snapshot tests run with zero retries so visual regressions fail immediately.

When an intentional UI change causes a snapshot mismatch:

1. Regenerate the affected baselines locally:

   ```bash
   pnpm --filter @meridian/web test:e2e -- visual-snapshots.spec.ts --update-snapshots
   ```

2. Review every changed image before committing. Use `git status` and `git diff --stat -- apps/web/e2e/` to confirm only the expected screens and viewports changed, and inspect the actual PNG diffs (either in your editor/GitHub rich diff or in `apps/web/test-results/` when a test fails, which saves `-expected.png`, `-actual.png`, and `-diff.png`).
3. Re-run the snapshot spec without `--update-snapshots` to confirm it passes cleanly:

   ```bash
   pnpm --filter @meridian/web test:e2e -- visual-snapshots.spec.ts
   ```

4. Commit the updated baseline PNGs alongside the UI change and briefly note the intentional visual change in the PR description.

### Fuzz and property tests

CI runs a bounded set of fuzz cases on every pull request (256 seeded random cases per target), so every run is deterministic:

- `packages/stellar-sdk-helpers/src/fuzz-decoders.test.ts` covers ScVal decoding and the signed transaction parser used by `submitTx`. Invalid input must return `null` or reject with a typed `Error`.
- `packages/api-core/src/request-fuzz.test.ts` covers the request body schemas and `handleSubmitRequest`. Invalid input must produce `{ success: false }` or a 400 response and never an uncaught exception.

For a longer local run, set `FUZZ_TRIALS` to the number of random cases per target:

```sh
FUZZ_TRIALS=20000 pnpm --filter @meridian/stellar-sdk-helpers test fuzz-decoders
FUZZ_TRIALS=20000 pnpm --filter @meridian/api-core test request-fuzz
```

---

## Getting Help

- **Questions about an issue?** Comment on the issue directly.
- **Dev setup broken?** Open a GitHub Discussion under the Q&A category.
- **Found a bug not covered by an existing issue?** Open a new issue using the Bug Report template before starting any work.
- **Have a feature idea?** Open a Discussion first. Do not open a PR for a feature that has not been discussed and approved.
- **Security issue?** Use [GitHub private vulnerability reporting](https://github.com/drydocs/meridian/security/advisories/new) -- do not open a public issue.

---

By contributing to Meridian, you agree that your contributions will be licensed under the project's [MIT License](LICENSE).
