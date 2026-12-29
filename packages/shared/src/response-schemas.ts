import { z } from "zod";
import { isValidStellarAddress } from "./utils";

/**
 * Stellar public key validation reused from schemas.ts
 */
const stellarAddress = z
  .string()
  .refine(isValidStellarAddress, { message: "Invalid Stellar public key" });

/**
 * ISO 8601 datetime string
 */
const isoDateTime = z.string().datetime({ offset: true });

/**
 * Vault schema matching docs/openapi.yaml Vault component
 */
export const VaultSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    protocol: z.enum(["blend", "defindex", "meridian"]),
    label: z.string(),
    apy: z.number(),
    tvl: z.number(),
    userBalance: z.number(),
    riskLevel: z.enum(["safe", "caution", "risky"]),
    contractId: z.string().optional(),
    assetId: z.string().optional(),
    asset: z.string(),
  })
  .passthrough(); // Allow additional properties as per openapi.yaml

/**
 * Vault List Response (GET /api/v1/vaults)
 * Matches VaultListResponse in openapi.yaml
 */
export const VaultListResponseSchema = z.object({
  vaults: z.array(VaultSchema),
  recommendedVaultId: z.string().nullable(),
  recommendedVaultIds: z.record(z.string(), z.string().nullable()),
  updatedAt: isoDateTime,
  cached: z.boolean(),
  stale: z.boolean().optional(),
  cacheAgeSeconds: z.number().optional(),
});

export type VaultListResponse = z.infer<typeof VaultListResponseSchema>;

/**
 * Vault Detail Response (GET /api/v1/vaults/{vaultId})
 * Matches Vault component in openapi.yaml
 */
export const VaultDetailResponseSchema = VaultSchema;

export type VaultDetailResponse = z.infer<typeof VaultDetailResponseSchema>;

/**
 * Position Info (used in positions and position history responses)
 * Matches the PositionInfo type from stellar-sdk-helpers
 */
export const PositionInfoSchema = z.object({
  vaultId: z.string(),
  shares: z.number(),
  deposited: z.number(),
  earned: z.number(),
  entryTime: z.number(),
  principal: z.number().optional(),
});

export type PositionInfo = z.infer<typeof PositionInfoSchema>;

export const PositionsResponseSchema = z.object({
  positions: z.array(PositionInfoSchema),
  incomplete: z.boolean().optional(),
});

export type PositionsResponse = z.infer<typeof PositionsResponseSchema>;

/**
 * Position History Response (GET /api/v1/positions/{publicKey}/history)
 * Matches PositionHistoryResponse in openapi.yaml
 */
export const VaultSnapshotSchema = z.object({
  vaultId: z.string(),
  protocol: z.string(),
  value: z.number(),
  earned: z.number(),
});

export type VaultSnapshot = z.infer<typeof VaultSnapshotSchema>;

export const PositionSnapshotSchema = z.object({
  timestamp: z.number(), // Epoch milliseconds
  totalValue: z.number(),
  totalEarned: z.number(),
  vaults: z.array(VaultSnapshotSchema),
  // Pagination fields (when resolution/limit/cursor are provided)
  min: z
    .object({
      totalValue: z.number(),
      totalEarned: z.number(),
    })
    .optional(),
  max: z
    .object({
      totalValue: z.number(),
      totalEarned: z.number(),
    })
    .optional(),
  resolution: z.enum(["hour", "day"]).optional(),
  nextCursor: z.string().nullable().optional(),
  truncated: z.boolean().optional(),
});

export type PositionSnapshot = z.infer<typeof PositionSnapshotSchema>;

export const PositionHistoryResponseSchema = z.object({
  publicKey: stellarAddress,
  days: z.number().int().positive(),
  snapshots: z.array(PositionSnapshotSchema),
});

export type PositionHistoryResponse = z.infer<
  typeof PositionHistoryResponseSchema
>;

/**
 * Keeper Health Response (GET /api/v1/keepers/health)
 * Matches KeeperHealthResponse in openapi.yaml
 */
export const KeeperHealthEntrySchema = z.object({
  id: z.enum(["accrual", "migration", "alert", "snapshot", "ttl"]),
  intervalMs: z.number().int().positive(),
  lastSuccessMs: z.number().int().nonnegative().nullable(),
  healthy: z.boolean(),
});

export const KeeperHealthResponseSchema = z.object({
  keepers: z.array(KeeperHealthEntrySchema),
  checkedAt: isoDateTime,
});

export type KeeperHealthResponse = z.infer<typeof KeeperHealthResponseSchema>;

/**
 * Vault State Response (GET /api/v1/vaults?view=state and GET /api/v1/admin/vault-state)
 * Matches VaultStateResponse in openapi.yaml
 */
export const VaultStateResponseSchema = z.object({
  protocol: z.string(),
  adapterId: z.string(),
  totalShares: z.number(),
  totalAssets: z.number(),
  paused: z.boolean(),
});

export type VaultStateResponse = z.infer<typeof VaultStateResponseSchema>;

/**
 * Admin History Response (GET /api/v1/admin/history and GET /api/v1/vaults?view=history)
 * Matches AdminHistoryResponse in openapi.yaml
 */
export const AdminActionSchema = z.object({
  id: z.string(),
  type: z.string(),
  timestamp: z.string(),
  transactionHash: z.string(),
  sourceAccount: z.string(),
  summary: z.string(),
  details: z.record(z.string(), z.unknown()),
});

export const AdminHistoryResponseSchema = z.object({
  vaultId: z.string(),
  contractId: z.string(),
  actions: z.array(AdminActionSchema),
  nextCursor: z.string().nullable().optional(),
  updatedAt: isoDateTime.optional(),
});

export type AdminHistoryResponse = z.infer<typeof AdminHistoryResponseSchema>;

/**
 * Simulated Transaction Response (Deposit, Withdraw, Withdraw Assets build)
 * Matches SimulatedTransactionResponse in openapi.yaml
 */
export const SimulatedTransactionResponseSchema = z.object({
  xdr: z.string().min(1),
  fee: z.string().regex(/^\d+$/), // stroops as string
  simulationResult: z.string().regex(/^\d+$/), // stroops as string
});

export type SimulatedTransactionResponse = z.infer<
  typeof SimulatedTransactionResponseSchema
>;

/**
 * Trustline Transaction Response (POST /api/v1/tx/add-trustline)
 * Matches TrustlineTransactionResponse in openapi.yaml
 */
export const TrustlineTransactionResponseSchema = z.object({
  xdr: z.string().min(1),
});

export type TrustlineTransactionResponse = z.infer<
  typeof TrustlineTransactionResponseSchema
>;

/**
 * Unsigned Transaction Response (POST /api/v1/tx/set-paused)
 * Matches UnsignedTransactionResponse in openapi.yaml
 */
export const UnsignedTransactionResponseSchema = z.object({
  xdr: z.string().min(1),
  fee: z.string().regex(/^\d+$/),
});

export type UnsignedTransactionResponse = z.infer<
  typeof UnsignedTransactionResponseSchema
>;

/**
 * Quote Response (POST /api/v1/tx/quote)
 * Matches QuoteResponse in openapi.yaml
 */
export const QuoteResponseSchema = z.object({
  action: z.enum(["deposit", "withdraw", "withdraw_assets"]),
  expectedShares: z
    .string()
    .regex(/^\d+(\.\d{1,7})?$/)
    .optional(),
  expectedAssets: z
    .string()
    .regex(/^\d+(\.\d{1,7})?$/)
    .optional(),
  fee: z.string().regex(/^\d+$/),
  ledger: z.number().int().nonnegative(),
  recommendedMinimum: z.string().regex(/^\d+(\.\d{1,7})?$/),
  recommendedMaximum: z
    .string()
    .regex(/^\d+(\.\d{1,7})?$/)
    .optional(),
  slippageBps: z.number().int().min(0).max(10000),
});

export type QuoteResponse = z.infer<typeof QuoteResponseSchema>;

/**
 * Submit Response (POST /api/v1/tx/submit)
 * Matches SubmitResponse in openapi.yaml
 */
export const SubmitResponseSchema = z.object({
  hash: z.string().length(64), // 32 bytes hex
  status: z.enum(["SUCCESS", "PENDING", "OUTCOME_UNKNOWN"]),
  ledger: z.number().int().positive().optional(),
  code: z.string().optional(),
});

export type SubmitResponse = z.infer<typeof SubmitResponseSchema>;

/**
 * Public Config Response (GET /api/v1/config)
 * Matches PublicConfigResponse in openapi.yaml
 */
export const PublicConfigContractsSchema = z.object({
  vault: z.string(),
  usdc: z.string(),
  musdc: z.string(),
  eurc: z.string(),
  blendPool: z.string(),
  defindexVault: z.string().nullable(),
  defindexFactory: z.string().nullable(),
});

export const ActiveAdapterInfoSchema = z
  .object({
    address: z.string(),
    protocol: z.string(),
  })
  .nullable();

export const PublicConfigFeaturesSchema = z.object({
  defindexEnabled: z.boolean(),
  musdcTrustlineRequired: z.boolean(),
  riskAcknowledgementRequired: z.boolean(),
});

export const PublicConfigResponseSchema = z.object({
  network: z.enum(["testnet", "mainnet"]),
  passphrase: z.string(),
  contracts: PublicConfigContractsSchema,
  activeAdapter: ActiveAdapterInfoSchema,
  degraded: z.boolean(),
  supportedAssets: z.array(z.enum(["USDC", "EURC"])),
  features: PublicConfigFeaturesSchema,
});

export type PublicConfigResponse = z.infer<typeof PublicConfigResponseSchema>;

/**
 * Health Response (GET /api/v1/health/live and GET /api/v1/health/ready)
 * Matches HealthResponse in openapi.yaml
 */
export const HealthBuildMetadataSchema = z.object({
  version: z.string(),
  commit: z.string().nullable(),
  deployment: z.string().nullable(),
});

export const HealthDependencyCheckSchema = z.object({
  status: z.enum(["healthy", "unhealthy"]),
  error: z.enum(["timeout", "unavailable", "not_configured"]).optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});

export const HealthResponseSchema = z.object({
  status: z.enum(["healthy", "ready", "not_ready"]),
  network: z.string(),
  version: z.string(),
  build: HealthBuildMetadataSchema,
  dependencies: z.record(z.string(), HealthDependencyCheckSchema).optional(),
  checkedAt: isoDateTime,
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;

/**
 * Error Response (used for all error cases)
 * Matches ErrorResponse in openapi.yaml
 */
export const ErrorResponseSchema = z.object({
  error: z.string(),
  code: z.string().optional(),
  retryAfterSeconds: z.number().optional(),
  requestId: z.string().optional(),
});

export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;

/**
 * Keeper Run Response (various keeper endpoints)
 * Matches KeeperRunResponse in openapi.yaml (generic)
 */
export const KeeperRunResponseSchema = z.record(z.string(), z.unknown());

export type KeeperRunResponse = z.infer<typeof KeeperRunResponseSchema>;

/**
 * Admin Challenge Response (POST /api/v1/admin/challenge)
 * Matches AdminChallengeResponse in openapi.yaml
 */
export const AdminChallengeResponseSchema = z.object({
  challenge: z.string(),
  expiresAt: z.number().int().positive(),
});

export type AdminChallengeResponse = z.infer<
  typeof AdminChallengeResponseSchema
>;

/**
 * Admin Verify Response (POST /api/v1/admin/verify)
 * Matches AdminVerifyResponse in openapi.yaml
 */
export const AdminVerifyResponseSchema = z.object({
  token: z.string(),
  expiresAt: z.number().int().positive(),
});

export type AdminVerifyResponse = z.infer<typeof AdminVerifyResponseSchema>;
