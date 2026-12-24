import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";

// A migration cooldown is counted in ledgers (~5s), so keep this short enough
// for the countdown to track it without hammering the RPC.
const STALE_TIME_MS = 15_000;

export function useGovernanceState() {
  return useQuery({
    queryKey: ["admin", "governance"],
    queryFn: () => api.getGovernanceState(),
    staleTime: STALE_TIME_MS,
    refetchInterval: STALE_TIME_MS,
    retry: 1,
  });
}
