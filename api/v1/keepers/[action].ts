import type { VercelRequest, VercelResponse } from "@vercel/node";
import {
  consoleLogger,
  fetchVaultTotalAssets,
  isAlertKeeperConfigured,
  KNOWN_POOLS,
  loadAlertStateStore,
  isMigrationKeeperConfigured,
  isTtlKeeperConfigured,
  loadAlertKeeperConfig,
  loadBlendAccrualKeeperConfig,
  loadEventIndexStore,
  loadKeeperHeartbeatStore,
  loadKeeperStateStore,
  loadMigrationKeeperConfig,
  loadPositionSnapshotStore,
  loadTtlKeeperConfig,
  parseEventIndexStartLedger,
  recordKeeperHeartbeat,
  redactedErrorMessage,
  runAlertKeeper,
  runBlendAccrualKeeper,
  runEventIndexer,
  resolvePositions,
  runMigrationKeeper,
  runPositionSnapshotKeeper,
  runTtlKeeper,
  planMigrationKeeper,
} from "@meridian/stellar-sdk-helpers";
import {
  handleGetKeeperDoctor,
  handleGetKeeperHealth,
} from "@meridian/api-core";
import { APP_NETWORK } from "@meridian/shared";
import {
  applyCors,
  checkRateLimit,
  isCronAuthorized,
  isCronSecretConfigured,
  sendResponse,
} from "../../_lib/middleware.js";
import { logError } from "../../_lib/logger.js";

// Consolidated from the former per-keeper files to stay under Vercel's
// per-deployment Serverless Functions cap. URL paths are unchanged:
// /api/v1/keepers/accrue, /api/v1/keepers/health,
// /api/v1/keepers/rebalance, /api/v1/keepers/alert,
// /api/v1/keepers/snapshot, /api/v1/keepers/plan, and /api/v1/keepers/doctor
// all route here via the [action].ts dynamic segment, with req.query.action
// set accordingly.
//
// health is read-only and public, same as before; accrue/rebalance/alert/
// snapshot/plan/doctor still require the cron bearer token and are never
// CORS-gated. plan is read-only (never signs or submits) but still requires
// cron auth because it exposes internal discovery and rate data.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  const { action } = req.query;

  if (action === "health") {
    if (applyCors(req, res)) return;
    try {
      if (!(await checkRateLimit(req, res, { route: "read" }))) return;
    } catch (err) {
      logError("keepers.health.rate_limit_failed", req, err);
      return sendResponse(req, res, 503, {
        error: "Rate limiter unavailable; refusing to run",
      });
    }
    const result = await handleGetKeeperHealth();
    if (result.error) logError("keepers.health.failed", req, result.error);
    res.setHeader("Cache-Control", "no-store");
    return sendResponse(req, res, result.status, result.body);
  }

  if (
    action !== "accrue" &&
    action !== "rebalance" &&
    action !== "alert" &&
    action !== "snapshot" &&
    action !== "index-events" &&
    action !== "ttl" &&
    action !== "plan" &&
    action !== "doctor"
  ) {
    return sendResponse(req, res, 404, { error: "Unknown action" });
  }

  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return sendResponse(req, res, 405, { error: "Method not allowed" });
  }

  // No applyCors: cron-invoked, never browser-facing. But these actions sign
  // or submit real transactions, or read and write on their behalf, unlike
  // simple reads, so they still get a rate-limit backstop. Checked before
  // auth, deliberately, even though that costs a Redis round trip on an
  // unauthenticated probe: this is the volume-abuse backstop for *all*
  // traffic, not just correctly authenticated traffic. If it only ran after
  // a successful auth check, unauthenticated or wrong-token spam would be
  // entirely unbounded.
  try {
    if (!(await checkRateLimit(req, res, { route: "keeper" }))) return;
  } catch (err) {
    logError("keepers.rate_limit_failed", req, err, { action });
    return sendResponse(req, res, 503, {
      error: "Rate limiter unavailable; refusing to run",
    });
  }

  if (!isCronSecretConfigured()) {
    return sendResponse(req, res, 503, {
      error: "CRON_SECRET is not configured",
    });
  }
  if (!isCronAuthorized(req)) {
    return sendResponse(req, res, 401, { error: "Unauthorized" });
  }

  if (action === "plan") {
    // Read-only dry run of the migration keeper: discovery, rate comparison,
    // and would-migrate decisions. Never loads the secret key, never signs,
    // never submits, and never records a heartbeat.
    try {
      const result = await planMigrationKeeper(process.env);
      const status = result.failures.length > 0 ? 500 : 200;
      return res.status(status).json(result);
    } catch (err) {
      console.error("[migration-keeper-plan] run failed:", err);
      return res.status(500).json({ error: redactedErrorMessage(err) });
    }
  }

  if (action === "doctor") {
    const result = await handleGetKeeperDoctor({
      keeper: req.query.keeper,
      probe: req.query.probe,
      env: process.env,
    });
    if (result.error) logError("keeper_doctor.failed", req, result.error);
    res.setHeader("Cache-Control", "no-store");
    return sendResponse(req, res, result.status, result.body);
  }

  if (action === "accrue") {
    try {
      const config = loadBlendAccrualKeeperConfig(process.env);
      const result = await runBlendAccrualKeeper(config);
      const status = result.failures.length > 0 ? 500 : 200;
      if (result.failures.length === 0) {
        const store = loadKeeperHeartbeatStore(process.env, {
          logger: consoleLogger,
        });
        await recordKeeperHeartbeat(
          store,
          "accrual",
          APP_NETWORK.network,
          consoleLogger
        );
      }
      return sendResponse(req, res, status, result);
    } catch (err) {
      logError("accrual_keeper.failed", req, err);
      return sendResponse(req, res, 500, { error: redactedErrorMessage(err) });
    }
  }

  if (action === "snapshot") {
    // Records a position-value snapshot for every tracked user (#973). Reads
    // only, signs nothing; the shared throttle in position-snapshots.ts makes
    // an overlapping or repeated run a no-op for users snapshotted recently.
    try {
      const store = loadPositionSnapshotStore(process.env, {
        logger: consoleLogger,
      });
      const result = await runPositionSnapshotKeeper({
        store,
        network: APP_NETWORK.network,
        resolve: async (publicKey) => {
          // A vault that fails to read resolves to no position at all, which
          // is indistinguishable from holding nothing. Report it as a failure
          // so the keeper leaves the wallet tracked instead of closing its
          // series with an invented zero.
          let incomplete = false;
          const positions = await resolvePositions(publicKey, APP_NETWORK, {
            onVaultError: () => {
              incomplete = true;
            },
          });
          return incomplete ? null : positions;
        },
        logger: consoleLogger,
      });
      const status = result.failures.length > 0 ? 500 : 200;
      if (result.failures.length === 0) {
        const heartbeatStore = loadKeeperHeartbeatStore(process.env, {
          logger: consoleLogger,
        });
        await recordKeeperHeartbeat(
          heartbeatStore,
          "snapshot",
          APP_NETWORK.network,
          consoleLogger
        );
      }
      return sendResponse(req, res, status, result);
    } catch (err) {
      logError("snapshot_keeper.failed", req, err);
      return sendResponse(req, res, 500, { error: redactedErrorMessage(err) });
    }
  }

  if (action === "index-events") {
    try {
      const store = loadEventIndexStore(process.env, {
        logger: consoleLogger,
      });
      const startLedger = parseEventIndexStartLedger(process.env);
      const pools =
        APP_NETWORK.network === "testnet"
          ? KNOWN_POOLS.testnet
          : KNOWN_POOLS.mainnet;
      const vaults = Object.values(pools)
        .filter((p): p is typeof p & { contractId: string } =>
          Boolean(p.contractId)
        )
        .map((p) => p.contractId);

      const result = await runEventIndexer({
        store,
        network: APP_NETWORK.network,
        rpcUrl: APP_NETWORK.rpcUrl,
        vaults,
        ...(startLedger !== undefined && { startLedger }),
        logger: consoleLogger,
        getTotalAssets: (vault) => fetchVaultTotalAssets(APP_NETWORK, vault),
      });
      const status = result.failures.length > 0 ? 500 : 200;
      return sendResponse(req, res, status, result);
    } catch (err) {
      logError("event_indexer.failed", req, err);
      return sendResponse(req, res, 500, { error: redactedErrorMessage(err) });
    }
  }

  if (action === "ttl") {
    if (!isTtlKeeperConfigured(process.env)) {
      return sendResponse(req, res, 200, {
        status: "disabled",
        message: "MERIDIAN_KEEPER_SECRET_KEY is not configured",
      });
    }
    try {
      const config = loadTtlKeeperConfig(process.env);
      const snapshotStore = loadPositionSnapshotStore(process.env, {
        logger: consoleLogger,
      });
      const stateStore = loadKeeperStateStore(process.env, {
        keeper: "ttl",
        requireShared: false,
        logger: consoleLogger,
      });
      const result = await runTtlKeeper(config, {
        snapshotStore,
        stateStore,
        logger: consoleLogger,
      });
      const status = result.failures.length > 0 ? 500 : 200;
      if (result.failures.length === 0) {
        const heartbeatStore = loadKeeperHeartbeatStore(process.env, {
          logger: consoleLogger,
        });
        await recordKeeperHeartbeat(
          heartbeatStore,
          "ttl",
          APP_NETWORK.network,
          consoleLogger
        );
      }
      return sendResponse(req, res, status, result);
    } catch (err) {
      logError("ttl_keeper.failed", req, err);
      return sendResponse(req, res, 500, { error: redactedErrorMessage(err) });
    }
  }

  if (action === "alert") {
    // Same reasoning as the migration keeper's isMigrationKeeperConfigured
    // guard below: ops may reasonably leave the alert webhook unset early
    // on, and every 5-minute cron tick throwing/500ing for an
    // intentionally-not-yet-configured feature is noise, not a signal.
    if (!isAlertKeeperConfigured(process.env)) {
      return sendResponse(req, res, 200, {
        status: "disabled",
        message: "MERIDIAN_ALERT_WEBHOOK_URL is not configured",
      });
    }
    try {
      const config = loadAlertKeeperConfig(process.env);
      // Without a shared state store, a restart or a second concurrent
      // invocation has no memory of what it already alerted on,
      // reinstating exactly the replay this keeper exists to prevent.
      const stateStore = loadAlertStateStore(process.env, {
        logger: consoleLogger,
      });
      const result = await runAlertKeeper(config, { stateStore });
      const status = result.failures.length > 0 ? 500 : 200;
      if (result.failures.length === 0) {
        const heartbeatStore = loadKeeperHeartbeatStore(process.env, {
          logger: consoleLogger,
        });
        await recordKeeperHeartbeat(
          heartbeatStore,
          "alert",
          APP_NETWORK.network,
          consoleLogger
        );
      }
      return sendResponse(req, res, status, result);
    } catch (err) {
      logError("alert_keeper.failed", req, err);
      return sendResponse(req, res, 500, { error: redactedErrorMessage(err) });
    }
  }

  // The keeper itself is fully implemented (#511/#514 both resolved); what's
  // actually missing is the secret key. On mainnet that's deliberately
  // deferred: migrate_adapter checks require_auth() against whatever ADMIN
  // currently is, so this key can't act until it's granted that authority,
  // which is blocked on deciding ADMIN's custody model first (see
  // apps/docs/operations/mainnet-deployment.md). Without this check, every
  // hourly cron tick would throw inside loadMigrationKeeperConfig and report
  // a 500, a permanent, noisy false alarm for a deliberately-unset key, not
  // an actual failure.
  if (!isMigrationKeeperConfigured(process.env)) {
    return sendResponse(req, res, 200, {
      status: "disabled",
      message: "MERIDIAN_MIGRATION_KEEPER_SECRET_KEY is not configured",
    });
  }

  try {
    const config = loadMigrationKeeperConfig(process.env);
    const result = await runMigrationKeeper(config, { runPreflight: true });
    // A run the preflight blocked did nothing, so it must not look like a
    // success to the cron scheduler.
    const status =
      result.failures.length > 0 ? 500 : result.blocked ? 503 : 200;
    if (result.failures.length === 0 && !result.blocked) {
      const store = loadKeeperHeartbeatStore(process.env, {
        logger: consoleLogger,
      });
      await recordKeeperHeartbeat(
        store,
        "migration",
        APP_NETWORK.network,
        consoleLogger
      );
    }
    return sendResponse(req, res, status, result);
  } catch (err) {
    logError("migration_keeper.failed", req, err);
    return sendResponse(req, res, 500, { error: redactedErrorMessage(err) });
  }
}
