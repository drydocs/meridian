import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";

export interface AdminAction {
  id: string;
  type: string;
  timestamp: string;
  transactionHash: string;
  sourceAccount: string;
  summary: string;
  details: Record<string, unknown>;
}

/**
 * The history is public on-chain data. The status page reads the public
 * route; the admin dashboard reads the one behind the admin session.
 */
export function useAdminHistory(
  vaultId: string | null,
  source: "public" | "admin" = "admin"
) {
  return useQuery({
    queryKey: ["adminHistory", source, vaultId],
    queryFn: () =>
      source === "admin"
        ? api.getAdminHistory(vaultId!)
        : api.getPublicAdminHistory(vaultId!),
    enabled: Boolean(vaultId),
    staleTime: 30_000,
    retry: 1,
  });
}
