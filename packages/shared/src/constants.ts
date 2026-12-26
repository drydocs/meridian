import {
  MAX_ADMIN_SLIPPAGE_BPS,
  PERFORMANCE_FEE_BPS,
} from "./generated/contract-constants";

export {
  BPS_DENOMINATOR,
  MAX_ADMIN_SLIPPAGE_BPS,
  MIN_LEDGER_GAP,
  OFFSET,
  PERFORMANCE_FEE_BPS,
} from "./generated/contract-constants";

export const DEFAULT_ALLOWED_ORIGIN = "https://usemeridian.vercel.app";

// Maximum JSON request body size accepted by both deployed and local API
// surfaces. Keep this in sync with Fastify's bodyLimit and the Vercel reader.
export const MAX_BODY_BYTES = 10 * 1024;

export const SUPPORTED_STABLECOINS = ["USDC", "EURC"] as const;
export type SupportedStablecoin = (typeof SUPPORTED_STABLECOINS)[number];

export const PROTOCOL_IDS = ["blend", "defindex", "meridian"] as const;
export type ProtocolId = (typeof PROTOCOL_IDS)[number];

// Per-network classic Stellar asset issuers. Used for trustline setup and SAC
// address derivation. Testnet USDC is issued by Blend's controlled test key
// (not Circle) because Blend's TestnetV2 pool was deployed with that issuer.
export const USDC_ISSUER: Record<string, string> = {
  testnet: "GATALTGTWIOT6BUDBCZM3Q4OQ4BO2COLOAZ7IYSKPLC2PMSOPPGF5V56",
  mainnet: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
};

// Per-network classic Stellar EURC asset issuers (Circle). Used for trustline
// setup and SAC address derivation.
export const EURC_ISSUER: Record<string, string> = {
  testnet: "GB3Q6QDZYTHWT7E5PVS3W7FUT5GVAFC5KSZFFLPU25GO7VTC3NM2ZTVO",
  mainnet: "GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2",
};

// mUSDC's classic-asset issuer, for networks where mUSDC still predates the
// #578 cutover to a custom SEP-41 token contract (see
// apps/docs/architecture/vault-contract.md#transferable-shares). An empty
// string is not "not deployed yet" here so much as it is the *permanent*
// state for any mUSDC deployed as a SEP-41 contract: that mUSDC has no
// issuer and no classic trustline at all, ever — every consumer of this
// constant (buildAddTrustlineTx, hasRequiredTrustlines,
// allowedTrustlineIssuers, assertFaucetPayment) already treats an empty
// value as "skip mUSDC entirely", which is exactly correct post-cutover.
// `mainnet` was already blank for this reason (no SAC mUSDC was ever
// deployed there); `testnet`'s current value is the OLD, still-live SAC's
// issuer and should be blanked out as part of the operational cutover to
// the new contract (deploying via the updated `scripts/deploy-testnet.sh`
// and updating `VAULT_REGISTRY.testnet.USDC` alongside it),
// not before — this file describes what's actually live, not what the code
// supports.
export const MUSDC_ISSUER: Record<string, string> = {
  testnet: "",
  mainnet: "",
};

export interface VaultRegistryEntry {
  /** Deployed Meridian coordinator vault contract address (C...). */
  vault: string;
  /** Deployed SEP-41 share token contract address (e.g. mUSDC) for the vault. */
  shareToken: string;
}

/**
 * Per-network registry of deployed Meridian coordinator vaults and their
 * share token contracts, keyed by underlying stablecoin.
 *
 * Leave an asset absent until its vault is deployed; adding a new stablecoin
 * vault (such as EURC) requires only adding its entry here.
 */
export const VAULT_REGISTRY: Record<
  "testnet" | "mainnet",
  Partial<Record<SupportedStablecoin, VaultRegistryEntry>>
> = {
  testnet: {
    USDC: {
      // Redeployed for #701: the previous vault
      // (CBOQTI3C7UHTBRHSF3AJEQYXDINJ354XRWIZKSEV6PFIEUSJF2YWZPME) predated
      // #704/#705/#711/#710 (TTL management, event emission, migration-keeper
      // fix, admin slippage cap and timelock), all landed after that vault was
      // last deployed. Built from a Linux CI job rather than locally, so its
      // bytecode is guaranteed to match what
      // .github/workflows/verify-contract-addresses.yml independently
      // rebuilds and checks (a Windows-built WASM cannot be guaranteed
      // byte-identical). See apps/docs/operations/testnet-deployment.md's
      // "Vault migration history" for the old address and its (empty)
      // pre-cutover balance.
      vault: "CAIQBVLBIUWQGE6DQUHDMZ2QWI7QP6KTCN7GP2BIZ6JZC4ES47JO4SSM",
      shareToken: "CCU7RWT246CODH2455WTSGUYKXRL3J4F5C2QXIEVCN7QHCRC4BAWGKV7",
    },
  },
  mainnet: {
    USDC: {
      // The blend-adapter wired to this vault is
      // CBNKERYAG7VZNBH2V3TF5JBXLD3MXLVQW5GG4AO445EUDCPKP4D2DDP2, discoverable
      // at runtime via vault.get_adapter() rather than tracked separately here.
      // Redeployed from the original CCJZCEF...-address deploy: that one was
      // built locally on Windows and did not reproduce on a genuine Linux
      // rebuild, so it could never be verified against source (see the
      // "Mainnet deployment record" in apps/docs/operations/mainnet-deployment.md).
      vault: "CBRAD5MD7CCXNXRLRGTRKG4NNZKR3N643VUEBNJGWB2L6KLZDLFWMXHQ",
      shareToken: "CAEJJPN73VOEWUVCXCXMIXOHMFLUXAYVFMCTCJHQFI5R2NIB2S5YTOFL",
    },
  },
};

export const CONTRACT_ADDRESSES = {
  testnet: {
    blend: {
      // Blend TestnetV2: the only active Blend lending pool on Stellar testnet.
      pool: "CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF",
    },
    defindex: {
      // DeFindex factory: defindex-io/stellar-contracts public/testnet.contracts.json
      factory: "CDSCWE4GLNBYYTES2OCYDFQA2LLY4RBIAX6ZI32VSUXD7GO6HRPO4A32",
      // Paltalabs single-asset USDC vault on DeFindex testnet.
      vault: "CBMVK2JK6NTOT2O4HNQAIQFJY232BHKGLIMXDVQVHIIZKDACXDFZDWHN",
    },
    assets: {
      // Stellar Asset Contract for Blend's testnet USDC (issuer: GATALTGTWIOT6...).
      // Distinct from Circle's testnet USDC; Blend's TestnetV2 pool was deployed
      // with this issuer. Obtain test tokens via testnet.blend.capital faucet.
      usdc: "CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU",
      // Stellar Asset Contract for Circle's testnet EURC (issuer: GB3Q6QDZYTHWT7...).
      eurc: "CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ",
    },
  },
  mainnet: {
    blend: {
      // Blend mainnet USDC pool (Fixed V2), the pool meridian's mainnet vault
      // is wired to. Other ranked pools still resolve via DeFiLlama pool
      // UUIDs in KNOWN_POOLS (packages/stellar-sdk-helpers/src/known-pools.ts)
      // rather than a hardcoded address here.
      pool: "CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD",
    },
    defindex: {
      factory: "",
      vault: "",
    },
    assets: {
      // Stellar Asset Contract for Circle's mainnet USDC (issuer: GA5ZSEJYB37J...).
      usdc: "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
      // Stellar Asset Contract for Circle's mainnet EURC (issuer: GDHU6WRG4IEQ...).
      eurc: "CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV",
    },
  },
} as const;

// Hard ceiling on migrate_adapter's max_slippage_bps, mirrored from
// packages/contracts/vault/src/storage.rs MAX_ADMIN_SLIPPAGE_BPS.
// If you change this value, change it in that file too (and vice-versa):
// the two are in different languages and build systems so they can't be
// kept in sync automatically.
export const MAX_ADMIN_SLIPPAGE_BPS = 500;

// Ledgers `migrate_adapter` must wait after `begin_migration`, mirrored from
// MIN_LEDGER_GAP in packages/contracts/vault/src/storage.rs (~1 day at 5s per
// ledger). Same caveat as MAX_ADMIN_SLIPPAGE_BPS: the two cannot be kept in
// sync automatically, so change them together.
export const MIN_LEDGER_GAP = 17_280;

// Withdrawal performance fee, mirrored from PERFORMANCE_FEE_BPS in
// packages/contracts/vault/src/lib.rs. Compiled into the vault WASM, so
// changing this value here does not change what the deployed vault charges.
export const VAULT_PERFORMANCE_FEE_BPS = 1_000;

/** Centralized slippage (bps). Single source of truth for issue #822. */
export const SLIPPAGE_BPS = {
  /** Frontend vault deposit/withdraw default (50 bps = 0.5%). */
  FRONTEND_VAULT: 50,
  /** DeFindex SDK / adapter floor. */
  DEFINDEX: 10,
  /** Migration keeper default. */
  MIGRATION_DEFAULT: 100,
  /** Migration keeper + vault admin ceiling (alias of MAX_ADMIN_SLIPPAGE_BPS). */
  MIGRATION_MAX: MAX_ADMIN_SLIPPAGE_BPS,
} as const;

export const DEFAULT_SLIPPAGE_BPS = SLIPPAGE_BPS.FRONTEND_VAULT;
export const DEFINDEX_SLIPPAGE_BPS = SLIPPAGE_BPS.DEFINDEX;
export const MIGRATION_DEFAULT_SLIPPAGE_BPS = SLIPPAGE_BPS.MIGRATION_DEFAULT;
export const MIGRATION_MAX_SLIPPAGE_BPS = MAX_ADMIN_SLIPPAGE_BPS;

export const DEFAULT_STELLAR_RPC_URLS = {
  testnet: ["https://soroban-testnet.stellar.org"],
  mainnet: ["https://mainnet.sorobanrpc.com"],
} as const;

/**
 * Parse a comma-separated list of Soroban RPC URLs, trimming whitespace and
 * deduplicating while preserving configured order (index 0 is primary).
 */
export function parseRpcUrls(
  raw: string | undefined,
  fallback: readonly string[]
): string[] {
  if (raw) {
    const seen = new Set<string>();
    const parsed: string[] = [];
    for (const part of raw.split(",")) {
      const trimmed = part.trim();
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        parsed.push(trimmed);
      }
    }
    if (parsed.length > 0) {
      return parsed;
    }
  }
  return [...fallback];
}

/**
 * Resolve the ordered list of Soroban RPC URLs for a network from environment
 * configuration (`SOROBAN_RPC_URLS_TESTNET` / `SOROBAN_RPC_URLS_MAINNET`),
 * falling back to the built-in defaults.
 */
export function getNetworkRpcUrls(
  network: "testnet" | "mainnet",
  env: Record<string, string | undefined> = process.env
): string[] {
  const raw =
    network === "testnet"
      ? env.SOROBAN_RPC_URLS_TESTNET
      : env.SOROBAN_RPC_URLS_MAINNET;
  return parseRpcUrls(raw, DEFAULT_STELLAR_RPC_URLS[network]);
}

const _testnetRpcUrls = getNetworkRpcUrls("testnet");
const _mainnetRpcUrls = getNetworkRpcUrls("mainnet");

export const STELLAR_NETWORKS = {
  testnet: {
    network: "testnet" as const,
    rpcUrl: _testnetRpcUrls[0] ?? DEFAULT_STELLAR_RPC_URLS.testnet[0],
    rpcUrls: _testnetRpcUrls,
    passphrase: "Test SDF Network ; September 2015",
  },
  mainnet: {
    network: "mainnet" as const,
    // Unlike testnet, the Stellar Development Foundation does not run a
    // public mainnet RPC. This is a third-party public endpoint (see
    // https://sorobanrpc.com for others); configure SOROBAN_RPC_URLS_MAINNET
    // with a comma-separated list to enable read failover across multiple
    // endpoints.
    rpcUrl: _mainnetRpcUrls[0] ?? DEFAULT_STELLAR_RPC_URLS.mainnet[0],
    rpcUrls: _mainnetRpcUrls,
    passphrase: "Public Global Stellar Network ; September 2015",
  },
};

// Mainnet is the default: the product is live there, and a missing or
// misconfigured STELLAR_NETWORK should fail toward the real deployment, not
// silently toward testnet. This is also why the frontend's testnet-default
// bug (an unrelated build-config issue, see apps/web/vite.config.ts) went
// unnoticed for as long as it did, a wrong default made a broken value look
// like a plausible one instead of an obviously wrong one. Testnet requires
// explicitly setting STELLAR_NETWORK=testnet.
const _networkKey = (
  process.env.STELLAR_NETWORK === "testnet" ? "testnet" : "mainnet"
) satisfies keyof typeof STELLAR_NETWORKS;

export const APP_NETWORK = STELLAR_NETWORKS[_networkKey];
export const APP_ADDRESSES = CONTRACT_ADDRESSES[_networkKey];
/** Deployed Meridian vaults for the active build network. */
export const APP_VAULTS = VAULT_REGISTRY[_networkKey];

export function isDefindexConfigured(): boolean {
  return Boolean(process.env.DEFINDEX_VAULT_ID ?? APP_ADDRESSES.defindex.vault);
}
