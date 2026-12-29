export function horizonUrlFor(network: string) {
  return network === "mainnet"
    ? "https://horizon.stellar.org"
    : "https://horizon-testnet.stellar.org";
}

const HORIZON_TIMEOUT_MS = 15_000;

export interface HorizonAccountBalance {
  asset_type: string;
  asset_code?: string;
  asset_issuer?: string;
  balance: string;
  selling_liabilities?: string;
}

export interface HorizonAccount {
  balances: HorizonAccountBalance[];
  subentry_count?: number;
  num_sponsoring?: number;
  num_sponsored?: number;
}

/**
 * Reads an account from Horizon. A 404 means the account does not exist on
 * that network yet; it resolves to an empty balance list when
 * `missingAsEmpty` is set and to null otherwise.
 *
 * Any other non-OK answer resolves to null, unless `throwOnError` is set, in
 * which case it throws. Callers that act on the result as a requirement check
 * set it, so an outage can't be mistaken for "nothing to do".
 */
export async function fetchBalances(
  publicKey: string,
  network: string,
  {
    missingAsEmpty = false,
    throwOnError = false,
  }: { missingAsEmpty?: boolean; throwOnError?: boolean } = {}
): Promise<HorizonAccount | null> {
  const res = await fetch(`${horizonUrlFor(network)}/accounts/${publicKey}`, {
    signal: AbortSignal.timeout(HORIZON_TIMEOUT_MS),
  });
  if (res.status === 404 && missingAsEmpty) return { balances: [] };
  if (!res.ok) {
    if (throwOnError && res.status !== 404) {
      throw new Error(`Horizon returned ${res.status}`);
    }
    return null;
  }
  return (await res.json()) as HorizonAccount;
}
