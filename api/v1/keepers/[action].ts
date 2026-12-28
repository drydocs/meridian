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
import { defineHandler, sendResponse } from "../../_lib/handler.js";
import {
  applyCors,
  checkRateLimit,
  isCronAuthorized,
  isCronSecretConfigured,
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

async function handleKeeperHealth(
  req: VercelRequest,
  res: VercelResponse
): Promise<void> {
  const result = await handleGetKeeperHealth();
  if (result.error) logError("keepers.health.failed", req, result.error);
  res.setHeader("Cache-Control", "no-store");
  sendResponse(req, res, result.status, result.body);
}

async function handleKeeperPlan(
  req: VercelRequest,
  res: VercelResponse
): Promise<void> {
  // Read-only dry run of the migration keeper: discovery, rate comparison,
  // and would-migrate decisions. Never loads the secret key, never signs,
  // never submits, and never records a heartbeat.
  try {
    const result = await planMigrationKeeper(process.env);
    const status = result.failures.length > 0 ? 500 : 200;
    sendResponse(req, res, status, result);
  } catch (err) {
    logError("keepers.plan.failed", req, err);
    sendResponse(req, res, 500, { error: redactedErrorMessage(err) });
  }
}

async function handleKeeperDoctor(
  req: VercelRequest,
  res: VercelResponse
): Promise<void> {
  const result = await handleGetKeeperDoctor({
    keeper: req.query.keeper,
    probe: req.query.probe,
    env: process.env,
  });
  if (result.error) logError("keeper_doctor.failed", req, result.error);
  res.setHeader("Cache-Control", "no-store");
  sendResponse(req, res, result.status, result.body);
}

async function handleKeeperAccrue(
  req: VercelRequest,
  res: VercelResponse
): Promise<void> {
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
    sendResponse(req, res, status, result);
  } catch (err) {
    logError("accrual_keeper.failed", req, err);
    sendResponse(req, res, 500, { error: redactedErrorMessage(err) });
  }
}

async function handleKeeperSnapshot(
  req: VercelRequest,
  res: VercelResponse
): Promise<void> {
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
    // Per-wallet failures are transient RPC hiccups. They are reported in the
    // `failures` array and do not fail the scheduled run.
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
    sendResponse(req, res, 200, result);
  } catch (err) {
    logError("snapshot_keeper.failed", req, err);
    sendResponse(req, res, 500, { error: redactedErrorMessage(err) });
  }
}

async function handleKeeperAlert(
  req: VercelRequest,
  res: VercelResponse
): Promise<void> {
  // Same reasoning as the migration keeper's isMigrationKeeperConfigured
  // guard below: ops may reasonably leave the alert webhook unset early
  // on, and every 5-minute cron tick throwing/500ing for an
  // intentionally-not-yet-configured feature is noise, not a signal.
  if (!isAlertKeeperConfigured(process.env)) {
    sendResponse(req, res, 200, {
      status: "disabled",
      message: "MERIDIAN_ALERT_WEBHOOK_URL is not configured",
    });
    return;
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
    sendResponse(req, res, status, result);
  } catch (err) {
    logError("alert_keeper.failed", req, err);
    sendResponse(req, res, 500, { error: redactedErrorMessage(err) });
  }
}

async function handleKeeperIndexEvents(
  req: VercelRequest,
  res: VercelResponse
): Promise<void> {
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
    sendResponse(req, res, status, result);
  } catch (err) {
    logError("event_indexer.failed", req, err);
    sendResponse(req, res, 500, { error: redactedErrorMessage(err) });
  }
}

async function handleKeeperTtl(
  req: VercelRequest,
  res: VercelResponse
): Promise<void> {
  if (!isTtlKeeperConfigured(process.env)) {
    sendResponse(req, res, 200, {
      status: "disabled",
      message: "MERIDIAN_KEEPER_SECRET_KEY is not configured",
    });
    return;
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
    sendResponse(req, res, status, result);
  } catch (err) {
    logError("ttl_keeper.failed", req, err);
    sendResponse(req, res, 500, { error: redactedErrorMessage(err) });
  }
}

async function handleKeeperRebalance(
  req: VercelRequest,
  res: VercelResponse
): Promise<void> {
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
    sendResponse(req, res, 200, {
      status: "disabled",
      message: "MERIDIAN_MIGRATION_KEEPER_SECRET_KEY is not configured",
    });
    return;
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
    sendResponse(req, res, status, result);
  } catch (err) {
    logError("migration_keeper.failed", req, err);
    sendResponse(req, res, 500, { error: redactedErrorMessage(err) });
  }
}

async function handleKeepers(
  req: VercelRequest,
  res: VercelResponse
): Promise<void> {
  const { action } = req.query;

  // health is the only browser-facing keeper route, so it alone gets CORS (and preflight handling)
  if (action === "health" && applyCors(req, res)) return;

  // All actions need rate limiting
  // health uses read rate limit, others use strict keeper rate limit
  const isHealth = action === "health";
  const rateLimitRoute = isHealth ? "read" : "keeper";
  const strict = !isHealth;

  // Rate limiting (before auth, as a volume-abuse backstop for all traffic)
  try {
    if (!(await checkRateLimit(req, res, { route: rateLimitRoute, strict })))
      return;
  } catch (err) {
    logError("keepers.rate_limit_failed", req, err, { action });
    sendResponse(req, res, 503, {
      error: "Rate limiter unavailable; refusing to run",
    });
    return;
  }

  // health is public, read-only, with CORS and standard read rate limit
  if (isHealth) {
    await handleKeeperHealth(req, res);
    return;
  }

  // All other actions are cron-invoked, no CORS, strict rate limit, require CRON_SECRET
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
    sendResponse(req, res, 404, { error: "Unknown action" });
    return;
  }

  // CRON_SECRET configuration check
  if (!isCronSecretConfigured()) {
    sendResponse(req, res, 503, {
      error: "CRON_SECRET is not configured",
    });
    return;
  }

  // CRON_SECRET authorization check
  if (!isCronAuthorized(req)) {
    sendResponse(req, res, 401, { error: "Unauthorized" });
    return;
  }

  // Route to specific handler
  switch (action) {
    case "plan":
      await handleKeeperPlan(req, res);
      break;
    case "doctor":
      await handleKeeperDoctor(req, res);
      break;
    case "accrue":
      await handleKeeperAccrue(req, res);
      break;
    case "snapshot":
      await handleKeeperSnapshot(req, res);
      break;
    case "index-events":
      await handleKeeperIndexEvents(req, res);
      break;
    case "ttl":
      await handleKeeperTtl(req, res);
      break;
    case "alert":
      await handleKeeperAlert(req, res);
      break;
    case "rebalance":
      await handleKeeperRebalance(req, res);
      break;
  }
}

export default defineHandler({
  route: "/api/v1/keepers/{action}",
  cors: false, // No CORS for any keeper action (health is handled separately)
  checkMethod: (req, res) => {
    const { action } = req.query;
    // health ignores the method (as on main), so preflight and other verbs reach handleKeepers
    if (action === "health") return false;
    const allowedMethods = ["GET", "POST"];
    if (!req.method || !allowedMethods.includes(req.method.toUpperCase())) {
      res.setHeader("Allow", allowedMethods.join(", "));
      sendResponse(req, res, 405, { error: "Method not allowed" });
      return true;
    }
    return false;
  },
  rateLimit: false, // Handled manually inside for action-specific limiting
  handler: handleKeepers,
});
