# Testnet Deployment

Meridian ships two deploy scripts, both in `scripts/`. Which one you need depends on what you're doing:

| Script                        | Use when                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/deploy-testnet.sh`   | Standing up a brand new environment: vault, a `BlendAdapter`, and the mUSDC share token (a custom SEP-41 contract, [#578](https://github.com/drydocs/meridian/issues/578)), all initialized and wired together.                                                                                                                                                                                                                                                                                       |
| `scripts/redeploy-adapter.sh` | Deploying a new `blend` or `defindex` adapter (`ADAPTER=blend\|defindex`) onto an **already-live** vault, verifying `get_vault`/`get_usdc`/`get_pool`, and recording it in `deployed-contracts.json`. After `migrate_adapter` or `set_adapter`, run `pnpm write:deployment-manifest -- --network testnet --set-active-adapter <address> --ledger <n> --tx <hash>` to update `expectedState.activeAdapter` and `adapterHistory`. `scripts/redeploy-blend-adapter.sh` is a wrapper for `ADAPTER=blend`. |

Neither script requires manual `stellar contract invoke` steps. Read them before running if you want to understand exactly what they do; they're short and heavily commented.

## Prerequisites

- Stellar CLI: `cargo install stellar-cli` (the CLI binary is `stellar`, not `soroban`, since the older `soroban-cli` is deprecated)
- Rust with the `wasm32v1-none` target: `rustup target add wasm32v1-none`. Note `stellar contract build` targets `wasm32v1-none`, not `wasm32-unknown-unknown`. If you've followed older Soroban tutorials, this is the one place that trips people up.
- Repository dependencies installed with `pnpm install --frozen-lockfile`; the deployment script uses the checked-in TypeScript manifest writer after the on-chain transactions succeed.

## Reproducible builds and hash verification

Every deployment build goes through `scripts/verify-reproducible-build.ts` ([#1421](https://github.com/drydocs/meridian/issues/1421)). It builds every contract twice in separate, empty target directories and fails unless both builds produce the same SHA-256 for every released WASM. Only after they match is the first build staged into `packages/contracts/target/wasm32v1-none/release`, the directory the deploy scripts upload from. A hash manifest is written to `packages/contracts/target/reproducible-build.json` recording the Rust compiler, Soroban SDK, Stellar CLI and target versions alongside each hash; CI publishes it as the `reproducible-build-manifest` artifact.

The toolchain is pinned in two places: `packages/contracts/rust-toolchain.toml` fixes the Rust version and `wasm32v1-none` target, and `packages/shared/deployed-contracts.json` pins `toolchain.stellarCli` and records the Rust and Soroban SDK versions of the pinned build toolchain. `stellar contract build` is not byte-identical across operating systems, so use a Linux runner (CI) for artifacts that will be compared with, or deployed to, mainnet.

To reproduce a build locally:

```bash
pnpm install --frozen-lockfile
pnpm verify:reproducible-build -- --build
```

To verify WASM that was already built elsewhere, pass its manifest instead of rebuilding:

```bash
pnpm verify:reproducible-build -- --no-build \
  --manifest path/to/reproducible-build.json
```

`SKIP_BUILD=1` still requires that manifest (`REPRODUCIBLE_BUILD_MANIFEST`, default `packages/contracts/target/reproducible-build.json`). The deploy scripts hash the WASM already in `target/wasm32v1-none/release` and refuse to upload any artifact that is missing from the manifest or whose hash differs. A `SKIP_BUILD` run without a verified manifest aborts before any transaction.

## The `DEPLOYER` / `ADMIN` split

Both scripts require a `DEPLOYER` secret key, funded via [Friendbot](https://friendbot.stellar.org/). `DEPLOYER` only pays transaction fees and signs the setup calls. It does **not** need to be kept around afterward, and can be thrown away once the script finishes.

`deploy-testnet.sh` additionally accepts an optional `ADMIN` **public key**. This becomes the deployed vault's permanent admin, the only address that can ever call `transfer_admin`, `set_paused`, `set_adapter`, or `migrate_adapter` on it. `ADMIN` is deliberately independent of `DEPLOYER` as an identity, though not as a _signer_. The vault takes `admin`/`usdc`/`musdc`/`adapter` as **constructor arguments** ([#551](https://github.com/drydocs/meridian/issues/551), same fix [#505](https://github.com/drydocs/meridian/issues/505)/#550 already applied to the adapters/mUSDC), so its state is set inside its own deploying transaction with no separate `initialize()` step to front-run. Unlike the adapters/mUSDC's constructor arguments, `admin` is a human-held key, not a programmatically-derived contract address, so the constructor calls `admin.require_auth()` too, and Soroban only honors that inside a constructor for the transaction's own source account. So when `ADMIN` differs from `DEPLOYER`, pass the `ADMIN` signing key as `ADMIN_KEY` (a secret key, or a `stellar keys` alias) alongside it, and the script sources the vault's deploy transaction with `ADMIN_KEY` itself rather than `DEPLOYER`. `ADMIN_KEY` is validated up front: if it resolves to an address other than `ADMIN`, the script exits before building anything. If you don't set `ADMIN`, the script defaults it (and `ADMIN_KEY`) to `DEPLOYER`'s own address/key. That default is fine for a quick throwaway test, but you should always set `ADMIN` explicitly to a separate, durable key for anything you intend to keep testing against, and it **must** be set explicitly ahead of any mainnet deployment.

**Set `ADMIN_KEY` whenever the key is on the machine running the script.** Without it, the script cannot source the vault's deploy transaction itself, so it deploys `BlendAdapter` and mUSDC (both already wired to the vault's precomputed address) and then prints the vault's own deploy command, using that same precomputed address's salt, for the `ADMIN` key holder to run. Unlike the old two-step deploy-then-`initialize()` flow this replaced, there is no "deployed but claimable" window in that case: the vault simply does not exist on-chain at all until that command is run, by `ADMIN` specifically.

Save the `ADMIN` secret key somewhere durable (a password manager, not a plaintext file) the moment you deploy with it. There is no recovery path if it's lost. `transfer_admin`/`set_paused`/`set_adapter` become permanently inaccessible, and since adapters have no in-place upgrade path, that also means the vault can never be pointed at fixed adapter code again.

## Performance-fee treasury

Set `TREASURY` to the approved public key or contract address that will
receive fee shares. The testnet script warns and defaults it to `ADMIN` if
unset; use an explicit, dedicated test treasury for a realistic rehearsal.
The treasury is fixed in the vault constructor and cannot be changed after
deployment. Follow [Treasury Operations and Fee Accounting](./treasury-fees.md)
to select/review the address, verify it on-chain, monitor fee events, and
perform a testnet redemption.

## Standing up a fresh environment

```bash
# Generate and fund a throwaway deployer key
stellar keys generate my-deployer --fund --network testnet
DEPLOYER_ADDR=$(stellar keys address my-deployer)

# Generate and fund a separate, durable admin key (keep this one). It must be
# funded too: it sources the vault's own deploy transaction, see below.
stellar keys generate my-admin --fund --network testnet
ADMIN_ADDR=$(stellar keys address my-admin)

# Use a separately controlled test treasury address; this example generates
# a test key only. Do not reuse it for mainnet.
stellar keys generate my-treasury --fund --network testnet
TREASURY_ADDR=$(stellar keys address my-treasury)

# ADMIN_KEY lets the script source the vault's deploy transaction itself, so
# the vault is never left undeployed and waiting on a second manual step.
DEPLOYER=my-deployer ADMIN=$ADMIN_ADDR ADMIN_KEY=my-admin TREASURY=$TREASURY_ADDR bash scripts/deploy-testnet.sh

# To deploy a EURC vault stack (Meridian EURC / mEURC) instead of USDC:
ASSET=EURC DEPLOYER=my-deployer ADMIN=$ADMIN_ADDR ADMIN_KEY=my-admin TREASURY=$TREASURY_ADDR bash scripts/deploy-testnet.sh
```

Set `ASSET` to `USDC` (default) or `EURC` to choose which stablecoin vault stack to deploy. The script derives the share token name and symbol (`Meridian USDC` / `mUSDC` for `USDC`, `Meridian EURC` / `mEURC` for `EURC`), verifies that `BLEND_POOL_ID` lists the asset in `get_reserve_list` before creating any contracts, and records the stack under `contracts.testnet.vaults.<ASSET>` in `packages/shared/deployed-contracts.json`. Override the underlying asset contract address with `ASSET_ID` (deprecated alias: `USDC_ID`).

This builds all four contract crates (`vault`, `blend-adapter`, `defindex-adapter`, `musdc-token`), uploads and deploys the vault, a `BlendAdapter`, and mUSDC, a custom SEP-41 token ([#578](https://github.com/drydocs/meridian/issues/578)) rather than a Stellar Asset Contract, and wires everything together:

1. Reserves the vault's contract address up front via `stellar contract id wasm --source-account $ADMIN_ADDR --salt`, without deploying anything yet. Soroban contract IDs are deterministic from (network, source account, salt) alone, independent of the wasm deployed, so this address is known before the vault itself exists. The source account used here must match whichever account actually sources the vault's own deploy in step 4, since the computed address depends on it.
2. Deploys the `BlendAdapter` with that reserved vault address, Blend's testnet pool, and USDC passed as **constructor arguments**, so the adapter is wired inside the transaction that creates it. There is no separate adapter `initialize()` step: that gap was front-runnable ([#505](https://github.com/drydocs/meridian/issues/505)). See "Adapter deployment and initialization" in [`architecture/vault-contract.md`](../architecture/vault-contract.md).
3. Deploys mUSDC with that same reserved vault address, decimals, name, and symbol passed as **constructor arguments** too, for the same reason: mUSDC's `admin` is set inside the transaction that creates it, so it's never observable on-ledger with the wrong admin.
4. Deploys the vault itself, sourced by `ADMIN_KEY` and using the same salt from step 1 so it lands at the address already reserved and handed to the two contracts above, with `admin`, `usdc`, `musdc`, and `adapter` passed as constructor arguments. Its own state is set inside this deploying transaction the same way, so there is no deploy-then-initialize gap here either ([#551](https://github.com/drydocs/meridian/issues/551)), and `admin.require_auth()` inside the constructor proves `ADMIN`'s key genuinely exists and its holder consents.
5. Atomically updates `packages/shared/deployed-contracts.json` with contract addresses, WASM hashes, salts, constructor arguments, deployment transaction hashes, and the source commit. The writer accepts no signing-key input, and the generated manifest contains public deployment facts only.

It prints the three contract IDs you need at the end:

```text
VAULT_CONTRACT_ID=...
BLEND_ADAPTER_CONTRACT_ID=...
MUSDC_CONTRACT_ID=...
```

USDC and the Blend pool address default to the existing testnet contracts (`USDC_ID`, `BLEND_POOL_ID` env vars override them if you need to point somewhere else).

## Updating the app to use the new deployment

The frontend and API discover the vault and mUSDC contract addresses from two places, and both need updating:

```typescript
// packages/stellar-sdk-helpers/src/known-pools.ts
KNOWN_POOLS.testnet["meridian-usdc"].contractId = "..."; // VAULT_CONTRACT_ID

// packages/shared/src/constants.ts
VAULT_REGISTRY.testnet.USDC = {
  vault: "...", // VAULT_CONTRACT_ID
  shareToken: "...", // MUSDC_CONTRACT_ID
};
```

Review and commit the generated `packages/shared/deployed-contracts.json` change with these address updates. Then run `pnpm verify:contracts -- --live`; it checks the manifest against live bytecode, admin, treasury, USDC, mUSDC, adapter wiring, and pause state.

The adapter contract address is **not** hardcoded anywhere in the app. The frontend discovers the active adapter live via `vault.get_adapter()`, and that adapter's `get_pool()`/`get_protocol()`, rather than tracking it in config. This is deliberate: it means the app self-updates if the adapter is ever swapped via `set_adapter` or `migrate_adapter`, with nothing that could drift out of sync.

## Verifying the deployment

After deployment, check `GET /api/v1/health/live` for process liveness and
`GET /api/v1/health/ready` for dependency readiness. Configure uptime monitors
and traffic readiness probes to use the readiness endpoint; use liveness only
for process restart decisions. Readiness reports Soroban RPC, Upstash Redis,
the snapshot registry, and build metadata separately, and returns HTTP 503 if
any required dependency is unhealthy. Deployed environments must have
persistent Upstash credentials and a build commit SHA. An empty snapshot
registry is healthy.

The existing `/api/v1/keepers/health` route remains a separate report about
keeper heartbeat freshness.

```bash
stellar contract invoke --network testnet --source my-deployer \
  --id $VAULT_CONTRACT_ID -- get_total_assets
```

`0` confirms the contract is initialized and responding (a fresh vault has no deposits yet). You can also confirm the full adapter chain resolves correctly:

```bash
stellar contract invoke --network testnet --source my-deployer \
  --id $VAULT_CONTRACT_ID -- get_adapter
# -> BLEND_ADAPTER_CONTRACT_ID

stellar contract invoke --network testnet --source my-deployer \
  --id $BLEND_ADAPTER_CONTRACT_ID -- get_pool
# -> the Blend pool address

stellar contract invoke --network testnet --source my-deployer \
  --id $BLEND_ADAPTER_CONTRACT_ID -- get_protocol
# -> "blend"
```

This is exactly the call chain the frontend uses to discover live APY (`vault.get_adapter()` → `adapter.get_pool()`/`get_protocol()`). If any of these calls fail with `HostError: Error(WasmVm, MissingValue)`, the deployed contract predates the functions you're calling, which means you're pointed at a stale vault rather than this one.

## Pushing new adapter code to a live vault

Adapter contracts have no in-place upgrade path. To get new adapter code (a bug fix, a new feature) onto an already-live vault, deploy a fresh adapter and swap the vault onto it:

```bash
# VAULT_ID is required: the vault address is a constructor argument, baked into
# the adapter permanently by the deploying transaction.
VAULT_ID=$VAULT_CONTRACT_ID DEPLOYER=my-deployer bash scripts/redeploy-blend-adapter.sh
```

This builds and deploys a new `BlendAdapter`, wired to the same vault/pool/USDC through its constructor arguments, and then **prints, but does not run**, the final swap command. Which command it prints depends on whether the vault already has depositors, so check that first:

```bash
stellar contract invoke --network testnet --source my-deployer \
  --id $VAULT_CONTRACT_ID -- get_total_shares
```

### Vault with depositors (`get_total_shares > 0`): use `migrate_adapter`

```bash
stellar contract invoke --network testnet --source $DEPLOYER \
  --id $VAULT_ID -- migrate_adapter --new-adapter $NEW_ADAPTER_ID --max-slippage-bps 100
```

`migrate_adapter` moves the vault's entire position from the old adapter to the new one atomically, comparing the value that lands on the new adapter against the old adapter's value before extraction and reverting if the difference exceeds `--max-slippage-bps` (basis points, max `500` as of [#557](https://github.com/drydocs/meridian/issues/557); previously `10000`). Per-depositor bookkeeping is denominated in vault shares, not adapter shares, so it is left untouched, meaning **no depositor has to withdraw first**. It fails with `SameAdapter` if the new adapter is the one already installed, and with `NoAdapterPosition` if the vault holds no adapter position at all (which is the zero-depositor case below).

### Fresh vault, no depositors yet (`get_total_shares == 0`): use `set_adapter`

```bash
stellar contract invoke --network testnet --source $DEPLOYER \
  --id $VAULT_ID -- set_adapter --new-adapter $NEW_ADAPTER_ID
```

`set_adapter` is simpler but moves no funds: it only repoints the vault at the new adapter. The contract rejects it with `AdapterSwapUnsafe` unless both `TOTAL_SH` and the vault's adapter-share accounting (`ADPT_SH`) are already zero, and it deliberately leaves `ADPT_SH` as it is rather than resetting it, so a stranded position at the old adapter stays visible instead of being erased. On a vault that _does_ hold a position, `migrate_adapter` is the correct choice.

Both commands are deliberately left for you to run by hand, and both require `admin.require_auth()`, so the `--source` key must be the vault's actual admin. The script prints them with `--source $DEPLOYER`, so if your deployer key is not the vault admin, substitute the admin key before running.

## Getting testnet USDC

Blend's testnet pool uses USDC issued by Blend's own controlled test key, not Circle's testnet USDC. The two are different Stellar assets that happen to share an asset code. Fund a testnet wallet from [Blend's public faucet](https://testnet.blend.capital) or via its API endpoint (`fundFromBlendFaucet()` in `apps/web/src/hooks/useBlendFaucet.ts` calls this automatically when a depositing wallet has no USDC balance). In practice the default faucet call reliably grants BLND/wETH/wBTC but has not reliably granted USDC in testing. If a deposit fails with a missing-trustline or insufficient-balance error, you may need to fund the wallet directly through Blend's own faucet UI.

## Vault migration history

Adapter and vault contracts have no in-place upgrade path (see "Pushing new adapter code to a live vault" above for adapters; the vault itself is the same story). Shipping a vault-level change, whether new functionality or a bugfix, means a full cutover: deploy a new vault (+ new mUSDC), point `CONTRACT_ADDRESSES`/`KNOWN_POOLS` at it, and leave the old vault contract running, untouched, but unreachable through the app/docs from then on. This section is the durable record of each cutover: what the old address was, why it was superseded, and whether it still holds anything.

### 2026-08-20: redeployed for `migrate_adapter` ([#514](https://github.com/drydocs/meridian/issues/514))

The live testnet vault predated `migrate_adapter` (added in [#464](https://github.com/drydocs/meridian/issues/464)/#507, never on the live contract since). See [#514](https://github.com/drydocs/meridian/issues/514) for the full writeup, including how `.github/workflows/verify-contract-addresses.yml`'s bytecode check caught it.

**Pre-cutover status, at the time this PR was opened:** the old vault below held `get_total_assets() = 200000000000` (20,000 USDC) in outstanding testnet deposits. If you hold a position there, **withdraw before this PR merges**. Once merged, the app and `KNOWN_POOLS`/`CONTRACT_ADDRESSES` point at the new vault, and the old one is no longer reachable through the UI (though it keeps working, see below).

**Old vault (superseded):**

| Field               | Value                                                      |
| ------------------- | ---------------------------------------------------------- |
| Vault contract      | `CBQYEHWIRJWIPWCJFQZAOP3VAZHRWFGAUS5GZHWFDDYKMFHJ5S3YS2Q5` |
| mUSDC (share token) | `CBC5G4HXTOOZHTBCJQACZB3NJ636JHA5NEBQX5Q265QZN6XEG4LVZ5SB` |
| mUSDC issuer        | `GDZX7DOZMVEZJSWPDIZCTSCAKW4LBB3UGNWYAG5YTCBL4JPMUPAWWEUD` |
| Admin               | `GDZX7DOZMVEZJSWPDIZCTSCAKW4LBB3UGNWYAG5YTCBL4JPMUPAWWEUD` |

This contract is not deleted or disabled, since Soroban has no such operation; it keeps running exactly as deployed. `withdraw()` still works on it for anyone who already holds shares there:

```bash
stellar contract invoke --network testnet --source <your-key> \
  --id CBQYEHWIRJWIPWCJFQZAOP3VAZHRWFGAUS5GZHWFDDYKMFHJ5S3YS2Q5 \
  -- withdraw --caller <your-address> --shares <amount>
```

There is no automatic migration or sweep of old positions into the new vault. Moving a position across a cutover is a manual withdraw-then-redeposit, not something the vault or its keepers do for you.

**New vault (current):**

| Field               | Value                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vault contract      | `CBOE7JPROCMUKQ4NJWPKCLBBQGHLTGV4X3463DHK4D7KX6KWXGZETAJL`                                                                                                                                                                                                                                                                                                                    |
| Blend adapter       | `CDFIDKNA2ZTB37I7RN32WH7VU5AP2PAOXLGFWMTW6T2RSUM23AJIV2YM`                                                                                                                                                                                                                                                                                                                    |
| mUSDC (share token) | `CCSYXC4SDCPTGENHM6CSQY4HMSZOPOY5TJW4QYYLE5RDBUBJX4N7ZHV5`                                                                                                                                                                                                                                                                                                                    |
| mUSDC issuer        | `GBLYQ5EHXMMULOA7KA4KK2S5Q5GTTWYFVSC3FKLXRLH34EJX35BIAL35`                                                                                                                                                                                                                                                                                                                    |
| Admin               | `GB74ZDVMBYMPKWBBVJ7TAN2QK2EAKQQ5OZO6ETYAMPN5VQVNLZSQUYHH`, a fresh, separate key generated for this deployment (not the deploying key), per "The `DEPLOYER` / `ADMIN` split" above. Its secret is currently held by this PR's author; rotate it via `transfer_admin`/`accept_admin` (no redeploy required) if maintainers want a different durable key in control long-term. |

Verified against [#514](https://github.com/drydocs/meridian/issues/514)'s acceptance criteria before opening this PR: `migrate_adapter` is present in the deployed vault's function list (`stellar contract invoke ... -- --help`), `vault.get_adapter()` resolves to the Blend adapter above, and that adapter's `get_pool()`/`get_protocol()` resolve correctly. This is the same chain "Verifying the deployment" above walks through. Also confirmed the deployed vault's on-chain bytecode hash byte-for-byte against a from-source rebuild done on GitHub Actions itself (not a local machine; see the note below on why that distinction matters), matching what `.github/workflows/verify-contract-addresses.yml`'s "Verify On-Chain Bytecode" job independently rebuilds and checks.

**A note on reproducible builds:** see "Reproducible builds and hash verification" above for the current process. The underlying caveat still applies: `stellar contract build`'s WASM output is not guaranteed byte-identical across different `stellar-cli`/Rust toolchain versions or operating systems, even from identical source. A newer `stellar-cli` can apply a different (or newly-default) optimization pass and pull in different `soroban-sdk` transitive versions, changing the compiled bytecode. That is why the build manifest records both toolchain versions and CI builds twice at the pinned versions, rather than rebuilding with whatever happens to be installed at run time. If your local toolchain has drifted, `pnpm verify:reproducible-build -- --build` fails loudly instead of producing a silently different artifact.

### 2026-09-01: redeployed for `deposit()`'s `min_shares_out` and two-phase migration ([#604](https://github.com/drydocs/meridian/issues/604), [#606](https://github.com/drydocs/meridian/issues/606))

The live testnet vault predated both [#604](https://github.com/drydocs/meridian/issues/604) (`deposit()` gained a required `min_shares_out` parameter) and [#606](https://github.com/drydocs/meridian/issues/606) (`begin_migration`/two-phase migration cooldown), landing exactly the ABI mismatch [#602](https://github.com/drydocs/meridian/issues/602) was filed to prevent. [#602](https://github.com/drydocs/meridian/issues/602) covered [#600](https://github.com/drydocs/meridian/issues/600)'s `withdraw()` change and closed before [#604](https://github.com/drydocs/meridian/issues/604)/#606 merged, so neither was ever redeployed. Callers built against current source (three-argument `deposit()`) were failing simulation against the old two-argument contract with `HostError: Error(WasmVm, UnexpectedSize)`.

**Pre-cutover status:** the old vault below held `get_total_assets() = 0`, meaning no outstanding testnet deposits, so no withdrawal-announcement window was needed.

**Old vault (superseded):**

| Field               | Value                                                      |
| ------------------- | ---------------------------------------------------------- |
| Vault contract      | `CBOE7JPROCMUKQ4NJWPKCLBBQGHLTGV4X3463DHK4D7KX6KWXGZETAJL` |
| Blend adapter       | `CDFIDKNA2ZTB37I7RN32WH7VU5AP2PAOXLGFWMTW6T2RSUM23AJIV2YM` |
| mUSDC (share token) | `CCSYXC4SDCPTGENHM6CSQY4HMSZOPOY5TJW4QYYLE5RDBUBJX4N7ZHV5` |
| Admin               | `GB74ZDVMBYMPKWBBVJ7TAN2QK2EAKQQ5OZO6ETYAMPN5VQVNLZSQUYHH` |

This contract is not deleted or disabled, since Soroban has no such operation; it keeps running exactly as deployed. There is no automatic migration or sweep of old positions into the new vault, but there were none to move at cutover time.

**New vault (current):**

| Field               | Value                                                      |
| ------------------- | ---------------------------------------------------------- |
| Vault contract      | `CC3WA7SSJOI7WJPLWEGHSK3GRD3PSQXAIOQTXQEHBXYIIVJFZR4ZVAYP` |
| Blend adapter       | `CDHUA2PW62YTU4MS2KDBPQ3UKXSZORVTHM43PMIT2VDIMVGXTKQHANY5` |
| mUSDC (share token) | `CDMPSG5HRSSPADIR5JKZM5CWTZFN3AAJEJV5K5QXOXVOZHAWJ7EKZB7H` |
| Admin               | `GDZX7DOZMVEZJSWPDIZCTSCAKW4LBB3UGNWYAG5YTCBL4JPMUPAWWEUD` |

Deployed and initialized via `scripts/deploy-testnet.sh`, `DEPLOYER` and `ADMIN` both defaulting to the same key (a pre-existing, already-funded testnet identity previously used as the [#514](https://github.com/drydocs/meridian/issues/514) cutover's admin too). `begin_migration`, `migrate_adapter`, and the three-argument `deposit()` all confirmed present in the deployed vault's exported function list.

### 2026-09-02: redeployed to fix a `stellar-cli` version drift ([#701](https://github.com/drydocs/meridian/issues/701))

`.github/workflows/verify-contract-addresses.yml`'s "Verify On-Chain Bytecode" job started failing: rebuilding the vault from current source on CI produced a WASM hash (`d46c31020b6eb369ba84a87cbdbd9b0972c3ac8fa732b08a4915f6b262d5f179`) that didn't match the on-chain hash of the live vault below. Source hadn't drifted. The vault had simply been deployed with an older `stellar-cli` than what CI's dynamic `cargo install --locked stellar-cli` now resolves to (v28.0.0), and `stellar contract build`'s output isn't guaranteed byte-identical across CLI versions (see "A note on reproducible builds" above). Confirmed independently: rebuilding locally after upgrading to `stellar-cli` v28.0.0 produced the identical `d46c31020b...` hash CI did, on a separate machine.

**Pre-cutover status:** the old vault below held `get_total_assets() = 0`, meaning no outstanding testnet deposits, so no withdrawal-announcement window was needed.

**Old vault (superseded):**

| Field               | Value                                                      |
| ------------------- | ---------------------------------------------------------- |
| Vault contract      | `CC3WA7SSJOI7WJPLWEGHSK3GRD3PSQXAIOQTXQEHBXYIIVJFZR4ZVAYP` |
| Blend adapter       | `CDHUA2PW62YTU4MS2KDBPQ3UKXSZORVTHM43PMIT2VDIMVGXTKQHANY5` |
| mUSDC (share token) | `CDMPSG5HRSSPADIR5JKZM5CWTZFN3AAJEJV5K5QXOXVOZHAWJ7EKZB7H` |
| Admin               | `GDZX7DOZMVEZJSWPDIZCTSCAKW4LBB3UGNWYAG5YTCBL4JPMUPAWWEUD` |

This contract is not deleted or disabled, since Soroban has no such operation; it keeps running exactly as deployed. There is no automatic migration or sweep of old positions into the new vault, but there were none to move at cutover time.

**New vault (current):**

| Field               | Value                                                      |
| ------------------- | ---------------------------------------------------------- |
| Vault contract      | `CBOQTI3C7UHTBRHSF3AJEQYXDINJ354XRWIZKSEV6PFIEUSJF2YWZPME` |
| Blend adapter       | `CCXB5BRVBFNPAN72PRODGFWKGGDHEHJMHJLC7G2OEQFF4PZNNO3C4XBH` |
| mUSDC (share token) | `CAJASVPQ365EYUQ62Z54SRSZWJ4C7WJNDYXIYVWKLSRWJTTWET35JPYE` |
| Admin               | `GDZX7DOZMVEZJSWPDIZCTSCAKW4LBB3UGNWYAG5YTCBL4JPMUPAWWEUD` |

The admin is the same durable key as the two prior cutovers, kept across this one too. Deployed via `scripts/deploy-testnet.sh` with a fresh throwaway `DEPLOYER` and `ADMIN`/`ADMIN_KEY` set explicitly to that durable admin key, so the vault was signed and initialized in the same run rather than left briefly claimable. `get_total_assets()`, `get_pool()`, and `get_protocol()` confirmed resolving correctly on the new vault and its Blend adapter.

### 2026-09-06: redeployed for the TTL, event, and migration-timelock changes ([#701](https://github.com/drydocs/meridian/issues/701))

The previous vault predated four contract-touching PRs merged since the last cutover: [#704](https://github.com/drydocs/meridian/issues/704) (instance/position TTL management), [#711](https://github.com/drydocs/meridian/issues/711) (event emission on deposit/withdraw), [#705](https://github.com/drydocs/meridian/issues/705) (an off-chain migration-keeper fix, no contract change but confirms the pairing), and [#710](https://github.com/drydocs/meridian/issues/710) (`MAX_ADMIN_SLIPPAGE_BPS` slippage cap and the `MIN_LEDGER_GAP` timelock extension from ~1 minute to ~1 day). None of these changed argument counts the way [#604](https://github.com/drydocs/meridian/issues/604)/#606 did, so the vault kept simulating deposits successfully, but shipping the security-relevant [#557](https://github.com/drydocs/meridian/issues/557) fix (the longer timelock) live only once [#701](https://github.com/drydocs/meridian/issues/701) completed the build-pipeline fix made this the natural point to redeploy rather than leave the fix undeployed indefinitely.

**Pre-cutover status:** the old vault below held `get_total_assets() = 0`, no outstanding testnet deposits, so no withdrawal-announcement window was needed.

**Old vault (superseded):**

| Field               | Value                                                      |
| ------------------- | ---------------------------------------------------------- |
| Vault contract      | `CBOQTI3C7UHTBRHSF3AJEQYXDINJ354XRWIZKSEV6PFIEUSJF2YWZPME` |
| Blend adapter       | `CCXB5BRVBFNPAN72PRODGFWKGGDHEHJMHJLC7G2OEQFF4PZNNO3C4XBH` |
| mUSDC (share token) | `CAJASVPQ365EYUQ62Z54SRSZWJ4C7WJNDYXIYVWKLSRWJTTWET35JPYE` |
| Admin               | `GDZX7DOZMVEZJSWPDIZCTSCAKW4LBB3UGNWYAG5YTCBL4JPMUPAWWEUD` |

This contract is not deleted or disabled: Soroban has no such operation, it keeps running exactly as deployed. There is no automatic migration or sweep of old positions into the new vault, but there were none to move at cutover time.

**New vault (current):**

| Field               | Value                                                      |
| ------------------- | ---------------------------------------------------------- |
| Vault contract      | `CAIQBVLBIUWQGE6DQUHDMZ2QWI7QP6KTCN7GP2BIZ6JZC4ES47JO4SSM` |
| Blend adapter       | `CCKOKEMM7X6NQ6C6XXRRH6BPKLINDZBNHHCHY4YDR3VZNOLOQJCSZCEA` |
| mUSDC (share token) | `CCU7RWT246CODH2455WTSGUYKXRL3J4F5C2QXIEVCN7QHCRC4BAWGKV7` |
| Admin               | `GDZX7DOZMVEZJSWPDIZCTSCAKW4LBB3UGNWYAG5YTCBL4JPMUPAWWEUD` |

The admin is the same durable key as all three prior cutovers, kept across this one too. `DEPLOYER=cutover-deployer` (a pre-funded throwaway testnet identity), `ADMIN`/`ADMIN_KEY` set explicitly to that durable admin key.

The WASM itself was built in a Linux GitHub Actions job rather than locally, then uploaded and deployed with `stellar contract upload`/`stellar contract deploy` directly rather than through `scripts/deploy-testnet.sh` (which always builds locally). An earlier attempt at this same cutover, built locally on Windows, produced a vault whose bytecode hash did not match what `.github/workflows/verify-contract-addresses.yml` independently rebuilds on Linux and checks against `CONTRACT_ADDRESSES.testnet.vault`, since `stellar contract build`'s `--remap-path-prefix` only normalizes Linux-style registry paths and cannot make a Windows build byte-identical to a Linux one. That attempt (vault `CBNXROTWUVHNRRI2LRKHEXJXIWPJTOZOMMMMX7KNQEJAY5ZOGSM7LYZ7`, blend adapter `CB2GNYVHJ6O2QX2ZEP5EIHRBC26W6VE3APVPU3PD6JVQR5KQIVBOLALC`, mUSDC `CDJ6A3ISCVLZRHVUQC6SWVZDFMMXSK5I6XUUUO3FKJWCQSMXKOZK3YIO`) never had its address recorded in `CONTRACT_ADDRESSES`/`KNOWN_POOLS` and is not counted as a real cutover, so it is noted here rather than given its own history entry. `extend_position_ttl`, `begin_migration`, `migrate_adapter`, and `on_transfer` all confirmed present in the deployed vault's exported function list, and `begin_migration`'s own doc text in that output already reflects the ~1-day timelock. `get_total_assets()`, `get_adapter()`, and the resulting Blend adapter's `get_pool()`/`get_protocol()` confirmed resolving correctly.

## Run the signing flow end-to-end

With the contracts deployed and `known-pools.ts`/`constants.ts` updated:

1. Open the app, connect your wallet (testnet mode).
2. Enter a USDC amount and click **Deposit**.
3. Your wallet displays the transaction details; verify the contract address matches `VAULT_CONTRACT_ID`.
4. Approve the transaction.
5. After ~5 seconds, the position summary updates with your deposited amount.
