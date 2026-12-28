/**
 * Polls the two public health endpoints every 30 seconds and derives an
 * overall service state for the status page (#1651).
 *
 *  - GET /api/v1/health/ready  → HTTP 200 means API is ready, 503 = degraded
 *  - GET /api/v1/keepers/health → list of keeper heartbeats
 *
 * Neither endpoint requires authentication.
 */
import { useQuery } from "@tanstack/react-query";
import { api, type KeeperHealthEntry, isNetworkError } from "../lib/api";

const POLL_INTERVAL_MS = 30_000;

export type ApiReadiness = "operational" | "degraded" | "unreachable";

export interface SystemStatus {
  api: ApiReadiness;
  keepers: KeeperHealthEntry[];
  checkedAt: string | null;
}

/**
 * Derives the overall state label from individual API + keeper health.
 *
 * Rules:
 *  - "Outage"   → API is unreachable
 *  - "Degraded" → API is degraded (503) OR any keeper is unhealthy
 *  - "Operational" → everything healthy
 */
export type OverallState = "operational" | "degraded" | "outage";

export function deriveOverallState(status: SystemStatus): OverallState {
  if (status.api === "unreachable") return "outage";
  if (status.api === "degraded" || status.keepers.some((k) => !k.healthy)) {
    return "degraded";
  }
  return "operational";
}

/**
 * Returns true when the keeper's last success is older than twice its
 * interval — a "stale accrual" signal.
 */
export function isAccrualStale(
  keeper: KeeperHealthEntry,
  now: number
): boolean {
  if (keeper.lastSuccessMs === null) return false;
  return now - keeper.lastSuccessMs > 2 * keeper.intervalMs;
}

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

export function useApiReadiness() {
  return useQuery<ApiReadiness>({
    queryKey: ["system-status", "api-ready"],
    queryFn: async () => {
      try {
        await api.getReadiness();
        return "operational";
      } catch (err: unknown) {
        if (isNetworkError(err)) return "unreachable";
        // A 503 from the rate-limiter or the readiness check itself counts as
        // degraded rather than unreachable.
        return "degraded";
      }
    },
    staleTime: POLL_INTERVAL_MS,
    refetchInterval: POLL_INTERVAL_MS,
    retry: false,
  });
}

export function useSystemStatus() {
  const apiQuery = useApiReadiness();
  const keeperQuery = useQuery({
    queryKey: ["system-status", "keepers"],
    queryFn: () => api.getKeeperHealth(),
    staleTime: POLL_INTERVAL_MS,
    refetchInterval: POLL_INTERVAL_MS,
    retry: false,
  });

  const status: SystemStatus = {
    api: apiQuery.data ?? "operational",
    keepers: keeperQuery.data?.keepers ?? [],
    checkedAt: keeperQuery.data?.checkedAt ?? null,
  };

  return {
    status,
    overall: deriveOverallState(status),
    isLoading: apiQuery.isLoading || keeperQuery.isLoading,
    isError: apiQuery.isError && keeperQuery.isError,
    apiReadiness: apiQuery,
    keeperHealth: keeperQuery,
  };
}
