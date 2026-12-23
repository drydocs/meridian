/**
 * @meridian/sdk: TypeScript client for Meridian vaults, keepers and the
 * Blend adapter. This entry point re-exports the public SDK APIs.
 */

/** Semver version of this package. Kept in sync with package.json by a test. */
export const SDK_VERSION = "0.1.0";

export type {
  TimeoutOptions,
  VaultConfig,
  Position,
  Transaction,
  AdapterInfo,
  WithdrawPreview,
  SimulationResult,
  TransactionResult,
  TransactionSigner,
  WaitForConfirmationOptions,
} from "./types.js";
export type { Rounding } from "./vault-base.js";
export {
  VaultBase,
  VIRTUAL_OFFSET,
  SHARE_PRICE_SCALE,
  DEFAULT_RPC_TIMEOUT_MS,
  convertAssetsToShares,
  convertSharesToAssets,
  calculatePerformanceFee,
} from "./vault-base.js";
export { VaultClient } from "./vault-client.js";
export type { VaultClientConfig, VaultClientDeps } from "./vault-client.js";
export {
  ErrorCode,
  MeridianError,
  ValidationError,
  SimulationError,
  SlippageError,
  NetworkError,
  TimeoutError,
  UnsupportedError,
  SigningError,
  SubmissionError,
  ConfirmationTimeoutError,
  MalformedPoolResponseError,
  classifyError,
  isMeridianError,
} from "./errors.js";
export type { ErrorCodeValue, MeridianErrorOptions } from "./errors.js";
export { withRetry, retryDelayMs } from "./retry.js";
export type { RetryPolicy } from "./retry.js";
export {
  RISK_METRICS,
  createThresholdRule,
  createThresholdRuleSet,
  validateThresholdRules,
  evaluateThresholdRules,
} from "./risk-rules.js";
export type {
  RiskMetric,
  RiskMetricValues,
  ThresholdComparison,
  AlertSeverity,
  ThresholdRule,
  ThresholdBreach,
} from "./risk-rules.js";
export { BlendAdapterClient } from "./blend-adapter.js";
export type {
  BlendAdapterConfig,
  BlendAdapterDeps,
  BlendAdapterInfo,
  BlendReserveInfo,
  BlendPosition,
} from "./blend-adapter.js";
export { KeeperTransactionClient } from "@meridian/stellar-sdk-helpers";
export type {
  KeeperRpcServer,
  KeeperSubmissionHooks,
  KeeperTransactionClientConfig,
  KeeperTransactionFeePolicy,
  KeeperTransactionResult,
  KeeperTransactionRetryPolicy,
  KeeperTransactionSubmitOptions,
} from "@meridian/stellar-sdk-helpers";
export { redact, redactString, REDACTED } from "./instrumentation.js";
export type {
  InstrumentationHooks,
  RequestEvent,
  RequestSuccessEvent,
  RequestErrorEvent,
  RetryEvent,
  SanitizedError,
} from "./instrumentation.js";
export * as vaultBindings from "./generated/vault.js";
export * as musdcBindings from "./generated/musdc.js";
export * as blendAdapterBindings from "./generated/blend-adapter.js";
export * as defindexAdapterBindings from "./generated/defindex-adapter.js";
