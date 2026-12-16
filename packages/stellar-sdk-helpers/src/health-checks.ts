import { withRaceTimeout } from "@meridian/shared";
import {
  readServer,
  resolveRpcUrls,
  type RpcEndpointTarget,
} from "./rpc-pool";
import type { PositionSnapshotStore } from "./position-snapshots";
import { trackedUsersKey } from "./position-snapshots";

export const HEALTH_CHECK_TIMEOUT_MS = 1_500;

export interface SorobanRpcEndpointStatus {
  host: string;
  healthy: boolean;
  latencyMs: number | null;
}

export interface SorobanRpcHealthResult {
  latestLedger: number;
  endpoints: SorobanRpcEndpointStatus[];
}

function endpointHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url.replace(/^https?:\/\//i, "").split("/")[0] || "unknown";
  }
}

/**
 * Verifies that at least one configured Soroban RPC endpoint can return its
 * latest ledger within the readiness timeout. Reports `latestLedger` from the
 * first healthy endpoint along with per-endpoint status (host only).
 */
export async function checkSorobanRpcHealth(
  rpcTarget: RpcEndpointTarget,
  timeoutMs = HEALTH_CHECK_TIMEOUT_MS
): Promise<SorobanRpcHealthResult> {
  const urls = resolveRpcUrls(rpcTarget);

  const probes = await Promise.all(
    urls.map(async (url) => {
      const startedAt = Date.now();
      try {
        const latest = await readServer(
          [url],
          (server) =>
            withRaceTimeout(
              () => server.getLatestLedger(),
              timeoutMs,
              "Soroban RPC readiness check"
            ),
          { timeoutMs }
        );
        const latencyMs = Math.max(0, Date.now() - startedAt);
        if (
          !latest ||
          typeof latest.sequence !== "number" ||
          !Number.isFinite(latest.sequence)
        ) {
          throw new Error("Soroban RPC returned an invalid latest ledger");
        }
        return {
          host: endpointHost(url),
          healthy: true as const,
          latencyMs,
          latestLedger: latest.sequence,
        };
      } catch (err) {
        const latencyMs = Math.max(0, Date.now() - startedAt);
        return {
          host: endpointHost(url),
          healthy: false as const,
          latencyMs,
          error: err,
        };
      }
    })
  );

  const endpoints: SorobanRpcEndpointStatus[] = probes.map((p) => ({
    host: p.host,
    healthy: p.healthy,
    latencyMs: p.latencyMs,
  }));

  const firstHealthy = probes.find((p) => p.healthy);
  if (!firstHealthy || !firstHealthy.healthy) {
    const firstError = probes[0]?.healthy === false ? probes[0].error : null;
    if (firstError instanceof Error) {
      throw firstError;
    }
    throw new Error("All Soroban RPC endpoints failed readiness check");
  }

  return { latestLedger: firstHealthy.latestLedger, endpoints };
}

/**
 * Verifies Upstash Redis connectivity using a read-only PING command.
 * No application data is written or modified.
 */
export async function checkUpstashRedisHealth(options: {
  url: string;
  token: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<void> {
  const timeoutMs = options.timeoutMs ?? HEALTH_CHECK_TIMEOUT_MS;
  const url = options.url.trim().replace(/\/+$/, "");
  const token = options.token.trim();
  const fetchImpl = options.fetchImpl ?? fetch;

  if (!url || !token) {
    throw new Error("Upstash Redis credentials are not configured");
  }

  await withRaceTimeout(
    async () => {
      const response = await fetchImpl(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(["PING"]),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!response.ok) {
        throw new Error(`Upstash Redis returned HTTP ${response.status}`);
      }

      const body = (await response.json()) as {
        result?: unknown;
        error?: string;
      };

      if (body.error) {
        throw new Error(`Upstash Redis error: ${body.error}`);
      }

      if (body.result !== "PONG") {
        throw new Error("Upstash Redis returned an invalid PING response");
      }
    },
    timeoutMs,
    "Upstash Redis readiness check"
  );
}

/**
 * Reads the tracked-user registry used by the position snapshot keeper.
 * A count of zero is a healthy empty registry; this check never writes data.
 */
export async function checkPositionSnapshotStoreHealth(
  store: Pick<PositionSnapshotStore, "countTracked">,
  network: string,
  timeoutMs = HEALTH_CHECK_TIMEOUT_MS
): Promise<{ trackedUsers: number }> {
  const trackedUsers = await withRaceTimeout(
    () => store.countTracked(trackedUsersKey(network)),
    timeoutMs,
    "Position snapshot store readiness check"
  );
  if (!Number.isSafeInteger(trackedUsers) || trackedUsers < 0) {
    throw new Error(
      "Position snapshot store returned an invalid registry count"
    );
  }
  return { trackedUsers };
}
