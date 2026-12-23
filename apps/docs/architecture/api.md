# API Layer

Meridian has two API implementations that share the same interface:

| Implementation              | Used in           | Location          |
| --------------------------- | ----------------- | ----------------- |
| Vercel serverless functions | Production        | `api/v1/`         |
| Fastify server              | Local development | `apps/api-local/` |

## Request IDs and errors

Every response includes an `X-Request-ID` header. Clients may send a
well-formed value in the same header; otherwise the API generates a UUID. The
ID is included in structured server logs so operators can match a client
failure to its request.

Responses with status `400` or higher use one stable envelope in both API
implementations:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "walletAddress: Invalid input",
    "requestId": "support-2026.11:abc"
  }
}
```

`code` is stable for the HTTP failure class (or an existing explicit code),
`message` is safe for the caller, and `requestId` is the value from the
response header. Resource-specific fields remain alongside the envelope for
backward-compatible access.

The codes, their causes and the recommended client action for each are listed in the [API Error Reference](./api-errors.md).

## Idempotency

The transaction routes `POST /api/v1/tx/deposit`, `withdraw`, `withdraw-assets`, `add-trustline`, `set-paused`, `cancel-migration`, and `submit` accept an optional `Idempotency-Key` header, so a client can retry after a timeout without building or submitting twice. The key is 1 to 255 letters, digits, or `. _ : -`; use a fresh random value for each logical operation.

| Situation                                                      | Response                                                     |
| -------------------------------------------------------------- | ------------------------------------------------------------ |
| First request with a key                                       | Runs normally and stores a successful response for 24 hours  |
| Repeat with the same key and body                              | The stored response, without building or submitting again    |
| Same key, different body                                       | `409`                                                        |
| Same key while the first request is still running              | `409`                                                        |
| First request failed (any non-2xx response)                    | The key is released, so a retry with the same key runs again |
| Key does not match the allowed pattern                         | `400`                                                        |
| Redis unavailable, or not configured on a deployed environment | `503`; the request does not run                              |

Keys are scoped per route and per network. Requests without the header behave as before. The store is Upstash Redis on deployed environments; local development without Upstash credentials uses an in-memory store that is lost on restart.

## Endpoints

The machine-readable OpenAPI specification lives at [`docs/openapi.yaml`](https://github.com/drydocs/meridian/blob/main/docs/openapi.yaml). It is an OpenAPI 3.1 document covering every public `/api/v1` route, and CI fails when a handler and the document disagree. The "Updating the OpenAPI schema" section of `CONTRIBUTING.md` explains how to change it.

### `GET /api/v1/config`

Returns public network, contract, active adapter, supported asset, and feature-flag metadata derived from `@meridian/shared` constants. Never includes secrets, private infrastructure URLs, keeper settings, or admin-only data.

**Response**

```json
{
  "network": "mainnet",
  "passphrase": "Public Global Stellar Network ; September 2015",
  "contracts": {
    "vault": "CBRAD5MD7CCXNXRLRGTRKG4NNZKR3N643VUEBNJGWB2L6KLZDLFWMXHQ",
    "usdc": "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
    "musdc": "CAEJJPN73VOEWUVCXCXMIXOHMFLUXAYVFMCTCJHQFI5R2NIB2S5YTOFL",
    "eurc": "CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV",
    "blendPool": "CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD",
    "defindexVault": null,
    "defindexFactory": null
  },
  "activeAdapter": {
    "address": "CBNKERYAG7VZNBH2V3TF5JBXLD3MXLVQW5GG4AO445EUDCPKP4D2DDP2",
    "protocol": "blend"
  },
  "degraded": false,
  "supportedAssets": ["USDC", "EURC"],
  "features": {
    "defindexEnabled": false,
    "musdcTrustlineRequired": false,
    "riskAcknowledgementRequired": true
  }
}
```

Cached briefly with `Cache-Control: public, max-age=60, s-maxage=60, stale-while-revalidate=300`. If live active adapter resolution fails, `activeAdapter` is returned as `null` with `degraded: true` (distinguishing an RPC failure from a vault with no adapter) and `Cache-Control: no-store` so transient RPC failures are not cached.

### `GET /api/v1/vaults`

Returns all available vaults with live APY and TVL.

**Response**

```json
{
  "vaults": [
    {
      "id": "blend-usdc-variable",
      "protocol": "blend",
      "asset": "USDC",
      "name": "Blend Capital",
      "label": "Variable Rate",
      "apy": 7.42,
      "tvl": 1240000,
      "userBalance": 0,
      "riskLevel": "safe"
    }
  ],
  "recommendedVaultId": "blend-usdc-variable",
  "updatedAt": "2026-05-26T12:00:00.000Z",
  "cached": false
}
```

APY data is sourced from DeFiLlama's `/pools` endpoint filtered to Stellar stablecoins. Pools are matched against a curated registry (`known-pools.ts`) that maps DeFiLlama pool UUIDs to protocol metadata. `recommendedVaultId` is the vault with the highest APY, or `null` if none qualifies.

When DeFiLlama and Soroban RPC both fail, the response serves the last shared vault list (kept for one hour) with `"stale": true` and `cacheAgeSeconds`, so clients can show the outage instead of an empty list. After three consecutive total failures a circuit breaker skips live fetches for 30 seconds, and a failed probe after that window reopens it immediately. With no cached copy, the route answers with an error instead of an empty list.

### `GET /api/v1/vaults/:vaultId`

Returns a single vault or 404.

### `GET /api/v1/positions/:publicKey`

Returns the user's on-chain position. Results are cached for 15 seconds by
network, wallet, and latest Stellar ledger, with concurrent cold reads for the
same wallet coalesced. Responses include an `ETag` derived from those same
values; send it as `If-None-Match` to receive `304 Not Modified`. Add
`?refresh=true` to bypass the position cache and force a fresh contract read.
The response remains `Cache-Control: no-store`; this conditional request
support is for clients rather than intermediary caching.

**Response**

```json
{
  "positions": [
    {
      "vaultId": "blend-usdc-variable",
      "shares": 100.0,
      "deposited": 100.0,
      "earned": 2.34,
      "entryTime": 1716729600
    }
  ]
}
```

Reads position data directly from the vault contract via `simulateTransaction`. Returns an empty array if the wallet holds no shares.

### `GET /api/v1/positions/:publicKey/history`

Returns the stored position-value time series for a wallet, oldest first ([#973](https://github.com/drydocs/meridian/issues/973)). Soroban retains no queryable historical state, so history exists only from the moment snapshots started being captured.

**Query:** `days` (optional positive integer, default `30`, capped at the `90`-day retention window). Anything else returns `400`.

Three optional parameters switch the endpoint to bucketed, paginated responses. A request that sends none of them gets the response shown below with every stored snapshot, oldest first.

| Parameter    | Values                               | Meaning                                                                                                                               |
| ------------ | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `resolution` | `hour` (default) or `day`            | Bucket size in UTC. Each bucket reports the latest `totalValue`, `totalEarned` and `vaults`, plus the `min` and `max` of both totals. |
| `limit`      | integer `1` to `1000`, default `720` | Maximum number of buckets in one page.                                                                                                |
| `cursor`     | timestamp in milliseconds            | Return only buckets after this timestamp. Use the `nextCursor` from the previous page.                                                |

A paginated response adds `resolution`, `nextCursor` (the timestamp of the last bucket in the page, or `null` when there is nothing more) and `truncated` (`true` when more buckets remain). An invalid `resolution`, `limit` or `cursor` returns `400`.

**Response**

```json
{
  "publicKey": "G...",
  "days": 30,
  "snapshots": [
    {
      "timestamp": 1716729600000,
      "totalValue": 102.34,
      "totalEarned": 2.34,
      "vaults": [
        {
          "vaultId": "blend-usdc-variable",
          "protocol": "blend",
          "value": 102.34,
          "earned": 2.34
        }
      ]
    }
  ]
}
```

`value` is the current worth of the holding and `earned` is cumulative yield (the same figures `GET /positions/:publicKey` reports as `deposited` and `earned`). An empty `snapshots` array means no history has been captured yet, not an error; `503` means the store could not be read.

**How snapshots are captured.** A snapshot is written (at most one per user per 30 minutes) whenever `GET /positions/:publicKey` succeeds, which also registers the wallet as tracked. `POST /api/v1/keepers/snapshot` (cron-authenticated, hourly via `.github/workflows/keepers.yml`) then snapshots up to 200 tracked wallets per run so history keeps accruing between visits. The last 90 days (2160 snapshots) are kept per wallet. Storage is the same Upstash Redis as the keepers (`UPSTASH_REDIS_REST_URL`/`_TOKEN`); without it the store is per-process and history does not persist. An event indexer was not chosen because it cannot reconstruct yield accrual between deposits and withdrawals.

### `POST /api/v1/tx/deposit`

Builds an unsigned Soroban deposit transaction.

**Request**

```json
{
  "walletAddress": "G...",
  "vaultId": "blend-usdc-variable",
  "amount": "100.00"
}
```

**Response**

```json
{
  "xdr": "AAAAAgAAAAA...",
  "fee": "12345",
  "simulationResult": "995000000"
}
```

The `xdr` field is a base64-encoded unsigned `TransactionEnvelope`. The `fee` is the assembled transaction's total fee in stroops, including the inclusion fee. `simulationResult` is the contract call's simulated return amount in stroops (shares minted for a deposit, USDC paid out for a withdrawal), from the same simulation used to assemble the XDR and fee. The client must show the simulation result before forwarding the XDR to the wallet for signing.

### `POST /api/v1/tx/withdraw`

Builds an unsigned Soroban withdraw transaction.

**Request**

```json
{
  "walletAddress": "G...",
  "vaultId": "blend-usdc-variable",
  "shares": "95.5000000"
}
```

**Response:** same shape as deposit: `{ xdr, fee, simulationResult }`.

For both deposit and withdraw, an omitted `min_shares_out` or `min_usdc_out` is no longer treated as zero. The API prices the action with the same simulation as `POST /api/v1/tx/quote` and applies the quote's `recommendedMinimum` (the expected output less the default slippage), so the transaction is protected without the client choosing a floor.

### `POST /api/v1/tx/withdraw-assets`

Builds an unsigned Soroban transaction that withdraws an exact amount of USDC. The vault burns whatever mUSDC shares that takes, after the performance fee and rounding, and pays out `assets` minus at most 1 stroop. Use [`/tx/withdraw`](#post-apiv1txwithdraw) instead to burn a chosen share count.

**Request**

```json
{
  "walletAddress": "G...",
  "vaultId": "meridian-usdc",
  "assets": "25.5000000",
  "max_shares_in": "25.7000000"
}
```

`assets` is the USDC to receive, a decimal string with at most 7 fractional digits and greater than zero. `max_shares_in` is optional: the most mUSDC shares the transaction may burn. When it is omitted the API quotes the withdrawal and uses the quoted shares plus the default slippage, rounded up and capped at the wallet's balance.

**Response:** same shape as deposit: `{ xdr, fee, simulationResult }`. `simulationResult` is the USDC the simulated call pays out, in stroops.

An `assets` value above what the position is worth is rejected by the vault with `MaxSharesExceeded` (`31`) and returns `400` with a readable message. The route accepts an `Idempotency-Key`, requires the same trustlines as `withdraw`, and returns `400` for a missing trustline.

### `POST /api/v1/tx/quote`

Prices a deposit or withdrawal without building a transaction.

**Request**

```json
{
  "action": "deposit",
  "walletAddress": "G...",
  "vaultId": "blend-usdc-variable",
  "amount": "100.00",
  "slippageBps": 50
}
```

`action` is `deposit`, `withdraw` or `withdraw_assets`. A deposit requires `amount`, a withdrawal requires `shares`, and a `withdraw_assets` quote requires `assets`, the exact USDC to receive. Optional `slippageBps` must be an integer from 0 to 500; when omitted it defaults to 50. Missing or malformed fields return `400`.

**Response**

```json
{
  "action": "deposit",
  "expectedShares": "98.5",
  "recommendedMinimum": "98.0075",
  "slippageBps": 50,
  "grossAssets": "100",
  "performanceFee": "0",
  "treasuryShares": "0",
  "availableLiquidity": null,
  "depositCapHeadroom": null,
  "maxWithdrawable": null,
  "isLiquidityExceeded": false,
  "networkFee": null,
  "ledger": 123456
}
```

A withdrawal returns `expectedAssets` in place of `expectedShares`, plus the contract's `grossAssets`, `performanceFee`, and `treasuryShares`. `availableLiquidity` is the current adapter liquidity and `maxWithdrawable` is the lesser of the whole position's gross value and that liquidity. A `withdraw_assets` request above available liquidity returns `isLiquidityExceeded: true` before simulating a transaction; its gross amount and fee fields are `null` because no executable quote exists. Other quotes return `isLiquidityExceeded: false` unless a share withdrawal's gross amount exceeds available liquidity. A `withdraw_assets` quote returns both expected values: `expectedShares` is what the vault will burn, read from a simulation that caps the burn at the wallet's whole balance; `recommendedMinimum` is `assets` less 1 stroop; and `recommendedMaximum` is the share cap the withdraw route applies by default, `expectedShares` plus `slippageBps` rounded up and capped at the balance. For deposits, `depositCapHeadroom` is the remaining total-assets cap, or `null` when uncapped; it is `null` for withdrawals. Liquidity and max-withdrawable fields are `null` for deposits. `networkFee` is `null` because a quote does not build a transaction. The quote is a simulation at the reported `ledger`, so it can differ from the executed result.

### `POST /api/v1/tx/add-trustline`

Builds an unsigned transaction that adds a trustline for each classic Stellar asset the caller doesn't already hold: USDC always, and mUSDC too on any network where `MUSDC_ISSUER` is still set (only true before a [#578](https://github.com/drydocs/meridian/issues/578) cutover; mUSDC is now a custom SEP-41 token, not a classic asset, so it needs no trustline on a network deployed against the new contract). Must be submitted before a first deposit, on whichever assets it covers. Throws if every required trustline already exists.

**Request**

```json
{ "walletAddress": "G..." }
```

**Response**

```json
{ "xdr": "AAAAAgAAAAA..." }
```

### `POST /api/v1/tx/set-paused`

Builds an unsigned transaction that calls the vault's `set_paused` function, for the admin dashboard's pause and unpause controls. The route does not check who is asking. The vault contract accepts the call only from its admin account, so `walletAddress` must be the vault admin and a different account gets a transaction that fails.

**Request**

```json
{ "walletAddress": "G...", "vaultId": "meridian-usdc", "paused": true }
```

**Response**

```json
{ "xdr": "AAAAAgAAAAA...", "fee": "100" }
```

### `POST /api/v1/tx/cancel-migration`

Builds an unsigned transaction that calls the vault's `cancel_migration` function, for the admin dashboard's Cancel migration button. As with `set-paused`, the route does not check who is asking: the vault contract accepts the call only from its admin account, and answers `NoPendingMigration` when there is nothing to cancel.

**Request**

```json
{ "walletAddress": "G...", "vaultId": "meridian-usdc" }
```

**Response**

```json
{ "xdr": "AAAAAgAAAAA...", "fee": "100" }
```

### `POST /api/v1/tx/submit`

Submits a wallet-signed XDR to the Stellar network.

**Request**

```json
{ "xdr": "AAAAAgAAAAA..." }
```

**Response**

```json
{ "hash": "abc123..." }
```

A `PENDING` or `DUPLICATE` status from the Stellar RPC is treated as success and the hash is returned. A rejected submission returns a specific `code`, and the server never retries it:

| Status | `code`           | Meaning                                                         | Client action                                                |
| ------ | ---------------- | --------------------------------------------------------------- | ------------------------------------------------------------ |
| `409`  | `TX_EXPIRED`     | The transaction's validity window passed before inclusion.      | Build a new transaction and sign it again.                   |
| `409`  | `TX_STALE`       | The account's sequence number moved after the build.            | Build a new transaction and sign it again.                   |
| `409`  | `TX_FEE_TOO_LOW` | The inclusion fee was below the network's current requirement.  | Build a new transaction, priced from current fee statistics. |
| `400`  | `TX_NO_XLM`      | The account cannot pay the network fee.                         | Add XLM, then start again.                                   |
| `422`  | `TX_FAILED`      | The transaction was included and failed. `resultCode` says how. | Show the result code.                                        |

A client must never resubmit the XDR of a `409` rejection: it can no longer land as built.

### Fees

Transactions are built with an inclusion fee taken from the network's recent fee statistics: the p90 Soroban inclusion fee from `getFeeStats`, held between 100 stroops and 100000 stroops (0.01 XLM). If the statistics cannot be read, the 100 stroop minimum is used. The simulated instructions and resource fee are raised by 15% so a ledger that moves between simulation and inclusion does not fail the transaction.

### `GET /api/v1/keepers/health`

Read-only status of both scheduled keepers, for the admin dashboard's Keeper Health card ([#615](https://github.com/drydocs/meridian/issues/615)). It is public, the same as `/api/v1/vaults`, and it reports on runs already recorded elsewhere, never triggers one, and holds no signing authority.

**Response**

```json
{
  "keepers": [
    {
      "id": "accrual",
      "intervalMs": 900000,
      "lastSuccessMs": 1716729600000,
      "healthy": true
    },
    {
      "id": "migration",
      "intervalMs": 3600000,
      "lastSuccessMs": null,
      "healthy": false
    }
  ],
  "checkedAt": "2026-05-26T12:00:00.000Z"
}
```

`lastSuccessMs` is `null` until that keeper's endpoint (`/api/v1/keepers/accrue` or `/rebalance`) has completed a run with zero failures at least once. See `keeper-heartbeat.ts` for the definition. `healthy` is `false` whenever `lastSuccessMs` is `null` or more than 2x the keeper's own schedule interval old, matching `.github/workflows/keepers.yml`'s cron cadence.

### `GET /api/v1/vaults?view=state`

Public coordinator vault state used by deposit and withdraw slippage calculations and by the public status page. It returns the active adapter, total shares, total assets and the pause flag. Responses are edge-cacheable for 10 seconds.

### `GET /api/v1/vaults?view=history`

The coordinator vault's admin action history, newest first, 50 actions per page. It is public: the actions are on-chain operations that anyone can read from Horizon, and the status page shows them to depositors. Pass `vaultId` (required) and, for the next page, the `cursor` from the previous response's `nextCursor`. A repeated `cursor` parameter returns 400, and an unknown vault returns 404. Responses are edge-cacheable for 30 seconds.

### Admin sign-in

Admin sign-in is a challenge, sign and verify exchange with the wallet. No password or API key is involved.

1. `POST /api/v1/admin/challenge` accepts `{ "address": "G..." }` and returns `{ "challenge", "expiresAt" }`. The challenge is single use and expires after 5 minutes.
2. The wallet signs the challenge as a SEP-53 message (Freighter's `signMessage`). A signature over the raw challenge text is rejected.
3. `POST /api/v1/admin/verify` accepts `{ "address", "challenge", "signature" }` with the base64 signature. It checks the signature, consumes the challenge, reads the live `get_admin()` and returns `{ "token", "expiresAt" }` only when the address is the current admin. A wrong signature or an expired or reused challenge returns 401, and a wallet that is not the admin returns 403.

The token is sent as `Authorization: Bearer <token>` and lasts 15 minutes. Every protected request re-reads `get_admin()`, so rotating the admin revokes access immediately. A missing, malformed or expired token returns 401 and a token for a former admin returns 403. A scheme other than `Bearer` is treated as a missing token.

The server needs `MERIDIAN_ADMIN_SESSION_SECRET` set to at least 32 characters. Without a long enough secret, `verify` returns 503 and no session can be issued. Vercel also needs Upstash Redis so a challenge issued by one serverless invocation can be consumed by another.

### `GET /api/v1/admin/vault-state`

Coordinator vault state for the admin dashboard's Vault State card ([#615](https://github.com/drydocs/meridian/issues/615)), behind the admin session: active adapter and protocol, total shares, total assets, and the pause flag. The same state is public at `GET /api/v1/vaults?view=state`.

**Response**

```json
{
  "protocol": "blend",
  "adapterId": "CADAPTER...",
  "totalShares": 12345.67,
  "totalAssets": 12890.12,
  "paused": false
}
```

Returns 401 or 403 when the session check fails, 404 if no Meridian coordinator vault is configured for the current network, or 503 if the on-chain read fails.

### `GET /api/v1/admin/governance`

The vault's governance state for the admin dashboard's Governance panel, behind the admin session and never cached: the pending migration with its cooldown, the pending admin nominee and the deposit caps. Amounts are integer USDC stroops as strings, and a cap of `"0"` means uncapped.

**Response**

```json
{
  "migration": {
    "adapter": "C...",
    "snapshotAssets": "12500000000",
    "ledgerSeq": 1000,
    "executableLedger": 18280,
    "currentLedger": 9640,
    "status": "cooling",
    "adapterRecognised": true
  },
  "pendingAdmin": null,
  "totalDepositCap": "0",
  "depositCap": "0"
}
```

`migration` is `null` when none is pending. `status` is `cooling` until `currentLedger` reaches `executableLedger` (`begin_migration`'s ledger plus `MIN_LEDGER_GAP`, 17,280), then `ready`. `adapterRecognised` is false when the target is not one of the `MERIDIAN_ADAPTER_<PROTOCOL>_ID` adapters this deployment is configured with. Returns 401 or 403 when the session check fails, 404 if no Meridian coordinator vault is configured, or 503 if the on-chain read fails.

### `GET /api/v1/admin/treasury`

The treasury fee ledger for the admin dashboard, behind the admin session and never cached. It returns the vault's current `get_treasury` address, that address's mUSDC balance, and one page of decoded `perf_fee` events with the totals of that page. Amounts are integer stroops as strings.

| Query         | Meaning                                                                                      |
| ------------- | -------------------------------------------------------------------------------------------- |
| `startLedger` | Opens a range at this ledger. Without it or `cursor`, the last 17,280 ledgers (about a day). |
| `cursor`      | Continues a previous page. Cannot be combined with `startLedger`.                            |

**Response**

```json
{
  "treasury": "G...",
  "treasuryShareBalance": "123456789",
  "events": [
    {
      "id": "0000000005157004288000-0000000001",
      "ledger": 1200,
      "txHash": "...",
      "eventIndex": 1,
      "caller": "G...",
      "treasury": "G...",
      "fee": "10000000",
      "treasuryShares": "9900000",
      "treasuryMismatch": false
    }
  ],
  "totals": { "feeStroops": "10000000", "treasurySharesStroops": "9900000" },
  "nextCursor": "..."
}
```

`treasuryMismatch` is true when the event's treasury is not the current `get_treasury`. `nextCursor` is present only when more events remain. Returns 400 for an invalid query, 401 or 403 when the session check fails, 404 if no Meridian coordinator vault is configured, or 503 if the on-chain read fails.

### `GET /api/v1/admin/history`

The same page as `GET /api/v1/vaults?view=history` (same `vaultId` and `cursor` parameters), behind the admin session and never cached. Returns 401 or 403 when the session check fails.

## Serverless vs Fastify

Both implementations share the same handler logic and import from the same workspace packages (`@meridian/shared`, `@meridian/stellar-sdk-helpers`).

The Vercel functions (`api/v1/`) import workspace packages that are pre-built into self-contained JS bundles by `scripts/build-vercel.sh` before deployment. The build script runs esbuild on each package's entry point with `--bundle --packages=external`, inlining all relative imports while leaving npm packages external. Vercel then bundles the resulting `dist/index.js` files alongside the function handlers at deploy time.

The Fastify server (`apps/api-local/`) runs the same packages directly via `tsx`, which handles TypeScript natively in the development process.

## Vault ID to contract address mapping

The vault contract's `deposit`/`withdraw` take no protocol-selection parameter. Which protocol a deposit reaches is fixed by whichever adapter the target vault instance has set, not by anything passed in the call. Building a deposit transaction therefore resolves `vaultId` directly to the specific deployed vault contract address to call, via the mapping in `packages/stellar-sdk-helpers/src/known-pools.ts`:

This adapter-based model uses no separate on-chain router contract; see [ADR-0002](./adr/0002-no-onchain-router.md) and [ADR-0001](./adr/0001-one-vault-per-asset.md).

| Vault ID prefix | Resolves to                                                |
| --------------- | ---------------------------------------------------------- |
| `blend-`        | A vault instance with `BlendAdapter` set as its adapter    |
| `defindex-`     | A vault instance with `DefindexAdapter` set as its adapter |

Any unrecognized `vaultId` returns a 500 with a clear mapping error.
