import { APP_NETWORK } from "@meridian/shared";
import {
  consoleLogger,
  evaluateEventIndexHealth,
  EVENT_INDEX_MAX_HEALTHY_LAG_LEDGERS,
  fetchCoordinatorState,
  fetchGovernanceState,
  fetchRpcLedgerWindow,
  fetchTreasurySummary,
  getKeeperHeartbeat,
  isAlertKeeperConfigured,
  isKeeperHealthy,
  KEEPER_SCHEDULE_MS,
  KNOWN_POOLS,
  listConfiguredAdapterIds,
  loadEventIndexStore,
  loadKeeperHeartbeatStore,
  type EventIndexHealthEntry,
  type EventIndexStore,
  type KeeperHeartbeatStore,
  type KeeperId,
  type RpcLedgerWindow,
} from "@meridian/stellar-sdk-helpers";
import { verifyAdmin } from "./admin-auth";
import { resolveCoordinatorVault } from "./coordinator-vault";
export { resolveCoordinatorVault } from "./coordinator-vault";
import type { RouteResult } from "./types";
import { deadlineResult, withUpstreamDeadline } from "./deadline";

export interface KeeperHealthEntry {
  id: KeeperId;
  intervalMs: number;
  lastSuccessMs: number | null;
  healthy: boolean;
}

export interface KeeperHealthOptions {
  env?: Record<string, string | undefined>;
  store?: KeeperHeartbeatStore;
  now?: () => number;
  eventIndexStore?: EventIndexStore;
  getLedgerWindow?: () => Promise<RpcLedgerWindow>;
}

/**
 * Reads each active keeper's last-recorded success time (see keeper-heartbeat.ts)
 * and reports whether each is within its own schedule's overdue window, along
 * with the vault event index cursor ledger and lag behind the latest ledger.
 * Read-only and side-effect free: this never runs a keeper, only reports on
 * past runs recorded by api/v1/keepers/[action].ts.
 *
 * Always includes `accrual`, `migration`, `snapshot`, and `ttl`. Includes `alert`
 * only when `isAlertKeeperConfigured(env)` is true so a deployment without an
 * alert webhook does not report a stalled alert keeper.
 */
export async function handleGetKeeperHealth(
  options: KeeperHealthOptions = {}
): Promise<RouteResult> {
  try {
    const env = options.env ?? process.env;
    const store =
      options.store ??
      loadKeeperHeartbeatStore(env, {
        logger: consoleLogger,
      });
    const now = (options.now ?? Date.now)();
    const ids: KeeperId[] = isAlertKeeperConfigured(env)
      ? ["accrual", "migration", "alert", "snapshot", "ttl"]
      : ["accrual", "migration", "snapshot", "ttl"];
    const keepers: KeeperHealthEntry[] = await Promise.all(
      ids.map(async (id) => {
        const lastSuccessMs = await getKeeperHeartbeat(
          store,
          id,
          APP_NETWORK.network,
          consoleLogger
        );
        return {
          id,
          intervalMs: KEEPER_SCHEDULE_MS[id],
          lastSuccessMs,
          healthy: isKeeperHealthy(id, lastSuccessMs, now),
        };
      })
    );

    const vault = resolveCoordinatorVault();
    let eventIndex: (EventIndexHealthEntry & { maxLagLedgers: number }) | null =
      null;
    if (vault) {
      const indexStore =
        options.eventIndexStore ??
        loadEventIndexStore(process.env, { logger: consoleLogger });
      const getLedgerWindow =
        options.getLedgerWindow ??
        (() => fetchRpcLedgerWindow(APP_NETWORK.rpcUrl));

      let cursorLedger: number | null = null;
      let latestLedger: number | null = null;
      try {
        const cursor = await indexStore.getCursor(
          APP_NETWORK.network,
          vault.contractId
        );
        cursorLedger = cursor?.ledger ?? null;
      } catch {
        cursorLedger = null;
      }
      try {
        const window = await getLedgerWindow();
        latestLedger = window.latestLedger;
      } catch {
        latestLedger = null;
      }

      const { lagLedgers, healthy } = evaluateEventIndexHealth(
        cursorLedger,
        latestLedger
      );
      eventIndex = {
        vault: vault.contractId,
        cursorLedger,
        latestLedger,
        lagLedgers,
        maxLagLedgers: EVENT_INDEX_MAX_HEALTHY_LAG_LEDGERS,
        healthy,
      };
    }

    return {
      status: 200,
      body: { keepers, eventIndex, checkedAt: new Date(now).toISOString() },
    };
  } catch (err) {
    return {
      status: 500,
      body: { error: "Failed to read keeper health" },
      error: err,
    };
  }
}

export async function handleGetPublicVaultState(): Promise<RouteResult> {
  const vault = resolveCoordinatorVault();
  if (!vault) {
    return {
      status: 404,
      body: {
        error: "No Meridian coordinator vault configured for this network",
      },
    };
  }
  try {
    const state = await withUpstreamDeadline(
      () =>
        fetchCoordinatorState({
          contractId: vault.contractId,
          network: APP_NETWORK,
        }),
      "vault state"
    );
    return { status: 200, body: state };
  } catch (err) {
    return { ...deadlineResult(err, "Failed to read vault state", 503) };
  }
}

/**
 * Reads the Meridian coordinator vault's current operational state for the
 * admin dashboard's Vault State card. There is exactly one coordinator vault
 * per network in KNOWN_POOLS today (see known-pools.ts); if that ever
 * changes, this picks the first one rather than guessing which is "the"
 * vault the dashboard should show.
 *
 * `authorization` must be a valid `Authorization: Bearer <token>` value from
 * a completed challenge/verify flow. verifyAdmin re-reads `get_admin()` on
 * every call so an admin key rotation immediately revokes access without
 * waiting for the session to expire.
 */
export async function handleGetVaultState(
  authorization: string | undefined
): Promise<RouteResult> {
  const pools =
    APP_NETWORK.network === "testnet"
      ? KNOWN_POOLS.testnet
      : KNOWN_POOLS.mainnet;
  const entry = Object.values(pools).find(
    (p): p is typeof p & { contractId: string } =>
      p.protocol === "meridian" && Boolean(p.contractId)
  );
  if (!entry) {
    return {
      status: 404,
      body: {
        error: "No Meridian coordinator vault configured for this network",
      },
    };
  }

  const authError = await verifyAdmin(entry.contractId, authorization);
  if (authError) return authError;

  try {
    const state = await withUpstreamDeadline(
      () =>
        fetchCoordinatorState({
          contractId: entry.contractId,
          network: APP_NETWORK,
        }),
      "vault state"
    );
    return { status: 200, body: state };
  } catch (err) {
    return {
      ...deadlineResult(err, "Failed to read vault state", 503),
    };
  }
}

function configuredAdapterIds(): string[] {
  try {
    return listConfiguredAdapterIds(process.env);
  } catch {
    // Conflicting MERIDIAN_ADAPTER_* names: nothing can be vouched for, so
    // the pending target is reported as unrecognised.
    return [];
  }
}

/**
 * The vault's governance state for the admin dashboard's Governance panel:
 * the pending migration with its cooldown, the pending admin nominee and the
 * deposit caps. Behind the same admin session check as `handleGetVaultState`.
 * A pending migration target is marked `adapterRecognised: false` when it is
 * not one of the configured MERIDIAN_ADAPTER_* adapters.
 */
export async function handleGetGovernanceState(
  authorization: string | undefined
): Promise<RouteResult> {
  const vault = resolveCoordinatorVault();
  if (!vault) {
    return {
      status: 404,
      body: {
        error: "No Meridian coordinator vault configured for this network",
      },
    };
  }

  const authError = await verifyAdmin(vault.contractId, authorization);
  if (authError) return authError;

  try {
    const state = await withUpstreamDeadline(
      () =>
        fetchGovernanceState({
          contractId: vault.contractId,
          network: APP_NETWORK,
        }),
      "governance state"
    );
    const known = new Set(configuredAdapterIds());
    return {
      status: 200,
      body: {
        ...state,
        migration: state.migration && {
          ...state.migration,
          adapterRecognised: known.has(state.migration.adapter),
        },
      },
    };
  } catch (err) {
    return { ...deadlineResult(err, "Failed to read governance state", 503) };
  }
}

export type TreasuryQuery = Record<string, string | string[] | undefined>;

/**
 * One page of the treasury fee ledger for the admin dashboard, behind the
 * same admin session check as `handleGetVaultState`. `startLedger` opens a
 * range and `cursor` continues one; with neither, the last day is read.
 */
export async function handleGetTreasurySummary(
  authorization: string | undefined,
  query: TreasuryQuery = {}
): Promise<RouteResult> {
  const vault = resolveCoordinatorVault();
  if (!vault) {
    return {
      status: 404,
      body: {
        error: "No Meridian coordinator vault configured for this network",
      },
    };
  }

  const authError = await verifyAdmin(vault.contractId, authorization);
  if (authError) return authError;

  const { startLedger: rawStart, cursor } = query;
  if (Array.isArray(rawStart) || Array.isArray(cursor)) {
    return { status: 400, body: { error: "Invalid query" } };
  }
  if (cursor !== undefined && (cursor === "" || rawStart !== undefined)) {
    return {
      status: 400,
      body: { error: "cursor cannot be empty or combined with startLedger" },
    };
  }
  let startLedger: number | undefined;
  if (rawStart !== undefined) {
    startLedger = /^\d+$/.test(rawStart) ? Number(rawStart) : NaN;
    if (!Number.isSafeInteger(startLedger) || startLedger < 1) {
      return {
        status: 400,
        body: { error: "startLedger must be a positive integer" },
      };
    }
  }

  try {
    const summary = await withUpstreamDeadline(
      () =>
        fetchTreasurySummary({
          contractId: vault.contractId,
          network: APP_NETWORK,
          ...(startLedger !== undefined && { startLedger }),
          ...(cursor !== undefined && { cursor }),
        }),
      "treasury summary"
    );
    return { status: 200, body: summary };
  } catch (err) {
    return { ...deadlineResult(err, "Failed to read treasury summary", 503) };
  }
}
