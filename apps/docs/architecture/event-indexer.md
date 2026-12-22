# Vault Event Indexer

The vault event indexer persists decoded `VaultEvent` records from Soroban RPC into Upstash Redis so vault history queries no longer depend on the RPC node's short event retention window.

## Scope

- Decodes events with `getVaultEvents` (`packages/stellar-sdk-helpers/src/vault-events.ts`).
- Covers only the decoded event types in the `VaultEvent` union (`deposit`, `withdraw`, `performance_fee`, `paused`, `admin_transfer`, `admin_accept`, `adapter_changed`, `migration_started`, `migration_completed`). Token transfer events are out of scope.
- Implemented in `packages/stellar-sdk-helpers/src/event-indexer.ts` with an `EventIndexStore` interface, an in-memory implementation for tests and local development, and an Upstash Redis implementation.

## Redis Key Layout

| Key                                                   | Redis Type    | Score / Value                                                 | Purpose                                                                        |
| ----------------------------------------------------- | ------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `meridian:events:<network>:<vault>`                   | Sorted Set    | Score: `ledgerSequence`, Member: JSON-serialized `VaultEvent` | Primary per-vault event log, queryable newest-first.                           |
| `meridian:events:<network>:<vault>:account:<address>` | Sorted Set    | Score: `ledgerSequence`, Member: `event.id`                   | Secondary index per caller address (`deposit`, `withdraw`, `performance_fee`). |
| `meridian:events:cursor:<network>:<vault>`            | String (JSON) | `{ "ledger": <number>, "rpcCursor"?: <string> }`              | Last indexed ledger (and optional in-flight RPC page cursor) per vault.        |

Writes use `ZADD ... NX` (and id-based deduplication in memory), so writing an event whose `id` already exists is a no-op. Replaying the same ledger range leaves the store byte-for-byte identical.

## Retention Rule

Stored events are **never deleted** and have **no TTL**. Every indexed record is public on-chain data emitted by the vault contract, so retaining the full history indefinitely preserves a replayable audit trail without privacy concerns.

## Configuration

| Environment Variable                | Description                                                                                                                                                                                                                                                                                     |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MERIDIAN_EVENT_INDEX_START_LEDGER` | Positive integer ledger sequence used to backfill a vault on its first indexer run (when no cursor exists yet). If the configured start ledger is older than the RPC node's retention window, the indexer fails with `StartLedgerOutOfWindowError`, naming the oldest ledger the RPC can serve. |

## Keeper, Query API, and Health

- **Keeper action**: `POST /api/v1/keepers/index-events` (protected by `CRON_SECRET`, scheduled every 5 minutes in `.github/workflows/keepers.yml`). Reads from the stored cursor up to the RPC's latest ledger in pages of `VAULT_EVENTS_DEFAULT_PAGE_SIZE`, persists the cursor after each stored page, and stops at a 45-second deadline. After indexing, it reconciles stored `deposit` and `withdraw` events against `get_total_assets` and logs/reports any mismatch.
- **Query API**: `GET /api/v1/vaults?view=events&vault=<vault>[&account=<address>][&type=<eventType>][&limit=<n>][&cursor=<cursor>]`. Returns stored events ordered newest first with cursor pagination (`nextCursor`, `truncated`).
- **Health**: `GET /api/v1/keepers/health` includes `eventIndex` with `cursorLedger`, `latestLedger`, `lagLedgers`, and `healthy` (`false` when `lagLedgers > 720` or when cursor/latest ledger is unavailable).
