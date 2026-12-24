import { useQuery } from "@tanstack/react-query";
import { api, isClientError, type ApiVault } from "../lib/api";

export interface VaultsResult {
  vaults: ApiVault[];
  // Server-chosen best routable vault (highest APY among depositable, non-risky
  // pools), or null when nothing is routable.
  recommendedVaultId: string | null;
  // Map of asset code -> best routable Meridian vault ID for that asset.
  // Used to build the asset switcher in the dashboard.
  recommendedVaultIds: Record<string, string>;
}

export function useVaults() {
  return useQuery<VaultsResult, Error>({
    queryKey: ["vaults"],
    queryFn: async () => {
      const data = await api.getVaults();
      return {
        vaults: data.vaults,
        recommendedVaultId: data.recommendedVaultId,
        recommendedVaultIds: data.recommendedVaultIds,
      };
    },
    staleTime: 5 * 60_000,
    retry: (failureCount, error) => !isClientError(error) && failureCount < 1,
  });
}
