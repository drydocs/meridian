# Incident response

This page is the operational playbook for a live mainnet incident: the code
is fine, but something is actively going wrong (a suspected admin key
compromise, a keeper misbehaving, deciding whether to pause). It covers
three things that `apps/docs/overview/trust-model.md` (Trust Model) and
[Mainnet Deployment](./mainnet-deployment.md#rollback-plan) both point here
for instead of duplicating: `set_paused`, admin key rotation, and
keeper-secret rotation.

**This page is not [Mainnet Deployment](./mainnet-deployment.md#rollback-plan)'s
"Rollback plan."** That page covers what to do when the _deployed code
itself_ needs to change (a bug in adapter or vault code). This page covers
what to do when the code is fine but something operational is wrong. If
you're not sure which applies: if the fix involves deploying new contract
code, it's [#706](https://github.com/drydocs/meridian/issues/706)'s page; if it doesn't, it's this one.

## Detection: what is actually watching right now

**Read this before assuming an alert will tell you something is wrong.** As
of this writing, `MERIDIAN_ALERT_WEBHOOK_URL` is unset in production (see
[Admin-Event Alert Keeper](./alert-keeper.md#alert-destination)). The alert
keeper's cron runs on schedule but is a clean no-op, and **nothing is
currently watching the live mainnet vault for admin actions.** Configuring
that webhook is a prerequisite for everything below being actionable in
anything close to real time, not an optional enhancement. Until it's set,
detecting an incident depends on someone manually checking.

To manually check the live vault's admin action history right now (no
webhook required):

- The vault's admin events (`paused`, `transfer`, `accept`, `adapter`,
  `migrate`; see [Admin-Event Alert Keeper](./alert-keeper.md#which-events-alert))
  are visible on any Stellar block explorer against the mainnet vault
  address (`CBRAD5MD7CCXNXRLRGTRKG4NNZKR3N643VUEBNJGWB2L6KLZDLFWMXHQ`, see
  `packages/shared/src/constants.ts`), for example
  `stellar.expert/explorer/public/contract/CBRAD5MD7CCXNXRLRGTRKG4NNZKR3N643VUEBNJGWB2L6KLZDLFWMXHQ`.
  No code or RPC access needed, and this works even if every other tool on
  this page is unavailable.
- `getRpcAdminHistory` (`packages/stellar-sdk-helpers/src/admin-history.ts`)
  is the library function the alert keeper itself calls, filtering the
  vault's events server-side by the RPC. There is no HTTP endpoint wrapping
  it for ad-hoc queries yet, so using it directly means writing a small
  script against `packages/stellar-sdk-helpers` rather than curling
  anything. That is reasonable during an active incident if a block
  explorer's UI isn't giving you what you need (raw event data, a specific
  ledger range), but don't reach for it as step one when the explorer link
  above already answers "did anything happen."
- The admin dashboard's Governance panel shows a pending `begin_migration`
  with its target, the ledger it becomes executable and the time left. A
  target that is not one of the configured `MERIDIAN_ADAPTER_*` adapters is
  flagged as unrecognised. If you did not start that migration, connect the
  admin wallet and use the panel's **Cancel migration** button (type
  `CANCEL MIGRATION` to confirm), which calls `cancel_migration` and clears
  the snapshot so `migrate_adapter` rejects the target. It must happen
  before the executable ledger; after that the migration can be executed at
  any time.
- `get_migration_snapshot()` is directly callable read-only against the
  vault (any Stellar client, no special authority) and is the fastest way to
  confirm whether a `begin_migration` is currently pending and what it
  targets, without waiting on either tool above.

## Using `set_paused` to halt deposits

Both the vault `ADMIN` and the designated `OPERATOR` (when configured via `set_operator`) can pause deposits (`--paused true`); only the `ADMIN` can unpause (`--paused false`) or revoke a compromised operator immediately via `clear_operator` / `set_operator`.

```sh
stellar contract invoke --id CBRAD5MD7CCXNXRLRGTRKG4NNZKR3N643VUEBNJGWB2L6KLZDLFWMXHQ \
  --source-account "$ADMIN_KEY" --network mainnet -- set_paused --caller "$ADMIN_ADDRESS" --paused true
```

**What this does and does not do**, per
Trust Model's "What the admin key can do" section: it
rejects new deposits. It does **not** block withdrawals. That's
deliberate, so pausing during an incident can never be the thing that traps
a depositor's funds. It also does **not** block `begin_migration`,
`migrate_adapter`, `set_adapter`, or admin rotation. Pausing alone does not
stop an in-progress malicious migration; it only stops new deposits from
being added to whatever situation is unfolding.

**When to reach for it:** a suspected admin key compromise, a keeper
submitting transactions that don't look right, or any situation where you
want to stop new deposit exposure while you investigate, even before you've
confirmed whether the situation is actually dangerous.
Unpausing (`set_paused false`, same command) is equally immediate once
resolved. Because it costs so little (no funds at risk, no time pressure to
get the decision exactly right) and reverses instantly, default to pausing
when investigating anything ambiguous rather than trying to fully diagnose
the situation first. The failure mode of pausing unnecessarily is a few
minutes of blocked deposits; the failure mode of not pausing when you should
have is measured in exactly what this page exists to prevent.

## Admin key rotation via `transfer_admin`/`accept_admin`

```sh
# Current admin nominates a successor. Authority does NOT move yet.
stellar contract invoke --id CBRAD5MD7CCXNXRLRGTRKG4NNZKR3N643VUEBNJGWB2L6KLZDLFWMXHQ \
  --source-account "$ADMIN_KEY" --network mainnet -- transfer_admin --new_admin "$NEW_ADMIN"

# The nominee accepts with their own signature -- the old admin cannot do this step.
stellar contract invoke --id CBRAD5MD7CCXNXRLRGTRKG4NNZKR3N643VUEBNJGWB2L6KLZDLFWMXHQ \
  --source-account "$NEW_ADMIN_KEY" --network mainnet -- accept_admin
```

**Planned rotation** (scheduled key refresh, a signer leaving the team): run
both steps normally, confirm the new admin can sign, then decommission the
old key on your own timeline.

**Emergency rotation** (suspected compromise of the current admin key):
speed matters more than in the planned case, for the reason
Trust Model's "Key-loss and key-compromise consequences" section
states plainly: there is no on-chain recovery if the current key is lost or
if an attacker completes their own `transfer_admin`/`accept_admin` first.
Concretely:

1. **Pause first** (previous section). It costs nothing and buys time
   regardless of how the rotation race goes.
2. **Nominate the emergency successor immediately** with whatever admin
   access you still have. If the current key is only _suspected_
   compromised, not confirmed unusable, don't wait for confirmation before
   nominating. Nominating doesn't move authority, so there's no downside
   to doing it early, and every minute of delay is a minute an attacker with
   the same key could nominate their own successor first.
3. **Have the successor's `accept_admin` ready to submit the moment
   nomination lands.** Pre-sign or pre-stage this rather than starting to
   prepare it after step 2 completes.
4. If a malicious `transfer_admin` is discovered _before_ its matching
   `accept_admin` has landed, there is no way to cancel someone else's
   pending nomination directly. The legitimate admin can, however,
   immediately call `transfer_admin` again with the legitimate successor,
   which overwrites the malicious nomination (`transfer_admin`'s doc
   comment in `packages/contracts/vault/src/lib.rs` confirms it "overwrites
   any prior, not-yet-accepted nomination"). This only works if the
   legitimate admin key can still sign. If the same compromised key is what
   an attacker used to submit the malicious nomination in the first place,
   overwriting it doesn't help, since the attacker can just resubmit.

## Keeper-secret rotation

Three keepers, three different secrets, and three very different stakes if
one leaks. Treat them accordingly rather than as one undifferentiated
"rotate the keeper key" task:

- **`MERIDIAN_KEEPER_SECRET_KEY`** (accrue keeper). `accrue()` is
  permissionless, so this key only needs to be a funded Stellar account,
  not anything vault-privileged. Rotation is low-stakes: generate a new funded
  key, update the secret in your deployment's secret store, redeploy.
  Nothing vault-side changes; the old key simply stops being used.
- **`MERIDIAN_MIGRATION_KEEPER_SECRET_KEY`** (migration keeper). Per
  [Migration Keeper](./migration-keeper.md#signing-key-and-trust-model),
  **this key must be the vault's actual admin address**, because
  `migrate_adapter` is admin-gated, so this secret _is_ the admin key in
  practice.
  "Rotating the migration keeper's secret" and "rotating the vault admin"
  are the same operation here, not two separate ones: follow the admin key
  rotation procedure above, then update
  `MERIDIAN_MIGRATION_KEEPER_SECRET_KEY` in the deployment secret store to
  the new admin's secret once `accept_admin` has landed. Treat any suspected
  leak of this specific secret with the same urgency as a suspected admin
  key compromise, because that is exactly what it is.
- **`MERIDIAN_ALERT_WEBHOOK_URL`** (alert keeper). Lowest stakes of the
  three: it's a destination URL, not a signing key, and per "Detection"
  above it isn't even configured in production yet. If it leaks (posted
  somewhere public, a former team member retains it), anyone with it can
  send fake-looking alerts to your Slack/Discord or see real ones. That is
  an annoyance and a possible confusion vector during a real incident, not
  a fund-safety issue. Rotate by generating a new incoming-webhook URL from
  Slack/Discord and updating the environment variable; no coordination with
  on-chain state needed.

## Rotating a leaked keeper or deployer key

Treat any secret committed to Git (even on a fork, a deleted branch, or after a
force-push) or printed in CI logs as permanently compromised. Removing the
secret from Git history does not undo exposure; rotate the key first.

Before rotating, inspect the leaked account's public key on `stellar.expert` to
check for unauthorized transactions, unexpected `transfer_admin` or
`begin_migration` calls, or XLM balance drains.

### Leaked keeper key

- **`MERIDIAN_KEEPER_SECRET_KEY`** (accrue keeper): `accrue()` is
  permissionless, so only the account's XLM fee balance is at risk. Generate a
  new Stellar keypair (`stellar keys generate <new-alias> --network mainnet`),
  fund it with XLM, update `MERIDIAN_KEEPER_SECRET_KEY` in the deployment
  secret store (Vercel or secrets manager), and redeploy. Sweep any remaining
  XLM out of the compromised account (or close it via `account_merge`) so the
  leaked key holds zero balance, then confirm the next scheduled run in
  `.github/workflows/keepers.yml` succeeds and `/api/v1/keepers/health` reports
  a fresh heartbeat.
- **`MERIDIAN_MIGRATION_KEEPER_SECRET_KEY`** (migration keeper): this key
  carries vault `ADMIN` authority on-chain (`migrate_adapter` is admin-gated).
  Pause deposits immediately
  ([Using `set_paused` to halt deposits](#using-set_paused-to-halt-deposits))
  and execute emergency
  [Admin key rotation via `transfer_admin`/`accept_admin`](#admin-key-rotation-via-transfer_adminaccept_admin)
  (or remove the compromised signer from the admin multisig via `set_options`).
  Update `MERIDIAN_MIGRATION_KEEPER_SECRET_KEY` in the deployment secret store
  with the replacement key, redeploy, sweep remaining XLM from the compromised
  account, and verify on-chain that the leaked address no longer holds vault
  admin authority or multisig weight.
- **Paired secrets**: if the same commit or `.env` file exposed other runtime
  secrets, rotate `CRON_SECRET`, `MERIDIAN_ADMIN_SESSION_SECRET`,
  `MERIDIAN_ALERT_WEBHOOK_URL`, `MERIDIAN_ALERT_WEBHOOK_SECRET`, and
  `UPSTASH_REDIS_REST_TOKEN` at the same time.

### Leaked deployer key

- **`DEPLOYER`** (used by `scripts/deploy-mainnet.sh`,
  `scripts/deploy-testnet.sh`, and `scripts/redeploy-blend-adapter.sh`): on
  mainnet (and on testnet whenever `ADMIN` was set separately), `DEPLOYER` only
  pays deploy fees and holds **no ongoing on-chain authority** over the vault,
  adapters, or mUSDC token. Sweep any remaining XLM from the leaked account to
  a safe account (or close it with `account_merge`), delete the compromised
  alias from local CLI keystores (`stellar keys rm <alias>`) and CI environment
  variables, and generate a fresh throwaway `DEPLOYER` key before the next
  deployment or adapter redeploy. Verify the vault's on-chain admin address
  does **not** match the leaked `DEPLOYER` (possible on testnet where
  `deploy-testnet.sh` defaults `ADMIN` to `DEPLOYER` when unset); if it
  matches, immediately run
  [Admin key rotation via `transfer_admin`/`accept_admin`](#admin-key-rotation-via-transfer_adminaccept_admin).
- **`ADMIN_KEY`** (passed to `scripts/deploy-mainnet.sh` or
  `scripts/deploy-testnet.sh`): this is the vault's admin signing key.
  Immediately pause deposits and execute emergency
  [Admin key rotation via `transfer_admin`/`accept_admin`](#admin-key-rotation-via-transfer_adminaccept_admin).

### Post-rotation verification

Never reuse a rotated key. Run `gitleaks protect --staged --redact` locally
before committing the remediation change, confirm the **Secret Scan** CI check
passes, and purge the secret from Git history if it was committed to a shared
branch.

For outages of Upstash Redis, Soroban RPC, DeFiLlama, Vercel or GitHub Actions,
see the [Outage Recovery runbook](./outage-recovery.md).
