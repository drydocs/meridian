import {
  Account,
  Address,
  Contract,
  TransactionBuilder,
  Transaction,
  FeeBumpTransaction,
  Asset,
  Horizon,
  Operation,
  SorobanDataBuilder,
  scValToNative,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import type { StellarNetwork } from "./types";
import { BASE_FEE, passphraseFor } from "./internal";
import { readServer, withRpcWrite } from "./rpc-pool";
import {
  withRetry,
  withRaceTimeout,
  USDC_ISSUER,
  EURC_ISSUER,
  MUSDC_ISSUER,
  CONTRACT_ADDRESSES,
  VAULT_REGISTRY,
  SUPPORTED_STABLECOINS,
  type SupportedStablecoin,
} from "@meridian/shared";
import { buildHorizonServer } from "./horizon";
import { KNOWN_POOLS } from "./known-pools";

// The Soroban RPC SDK does not surface an AbortSignal option, so we race each
// call against a manual timeout rejection. 10 s is enough for testnet under
// normal load; callers get a fast, actionable error instead of hanging until
// the Vercel function-level deadline fires.
const SOROBAN_RPC_TIMEOUT_MS = 10_000;

export class SorobanTimeoutError extends Error {
  constructor(ms: number) {
    super(`Soroban RPC timed out after ${ms}ms`);
    this.name = "SorobanTimeoutError";
  }
}

/** Submission reached an uncertain point, so callers must poll this hash. */
export class TransactionOutcomeUnknownError extends Error {
  readonly code = "TRANSACTION_OUTCOME_UNKNOWN";

  constructor(readonly hash: string) {
    super(`Transaction outcome is unknown for ${hash}`);
    this.name = "TransactionOutcomeUnknownError";
  }
}

/** A recognized contract rejection, distinct from an RPC/server failure. */
export class ContractSimulationError extends Error {
  constructor(
    readonly code: number,
    readonly cause: string
  ) {
    super(`Simulation failed: ${simErrorMessage(cause)}`);
    this.name = "ContractSimulationError";
  }
}

/**
 * The signed transaction's `maxTime` passed before the network could include
 * it (`txTooLate`). It can never land, so it has to be rebuilt and re-signed.
 */
export class TransactionExpiredError extends Error {
  readonly code = "TX_EXPIRED";

  constructor(readonly resultCode = "txTooLate") {
    super(`Transaction rejected at submission: ${resultCode}`);
    this.name = "TransactionExpiredError";
  }
}

/** The account's sequence number moved after the transaction was built. */
export class StaleSequenceError extends Error {
  readonly code = "TX_STALE";

  constructor(readonly resultCode = "txBadSeq") {
    super(`Transaction rejected at submission: ${resultCode}`);
    this.name = "StaleSequenceError";
  }
}

/**
 * The inclusion fee was below what the network accepts right now
 * (`txInsufficientFee`), or the RPC asked the caller to try again later, which
 * it does when the fee is not competitive. A rebuilt transaction is priced
 * from fresh fee statistics.
 */
export class InsufficientFeeError extends Error {
  readonly code = "TX_FEE_TOO_LOW";

  constructor(
    message = "Transaction rejected at submission: txInsufficientFee",
    readonly resultCode = "txInsufficientFee"
  ) {
    super(message);
    this.name = "InsufficientFeeError";
  }
}

/** The source account cannot cover the fee or reserve (`txInsufficientBalance`). */
export class InsufficientXlmError extends Error {
  readonly code = "TX_NO_XLM";

  constructor(readonly resultCode = "txInsufficientBalance") {
    super(`Transaction rejected at submission: ${resultCode}`);
    this.name = "InsufficientXlmError";
  }
}

/**
 * The network included the transaction and it failed. `resultCode` is the
 * decoded result: the host function result for a failed contract call (for
 * example `invokeHostFunctionTrapped`), otherwise the transaction result code.
 * Also raised for a submit-time rejection that has no more specific class.
 */
export class OnChainFailureError extends Error {
  readonly code = "TX_FAILED";

  constructor(
    readonly hash: string | undefined,
    readonly resultCode: string
  ) {
    super(
      hash
        ? `Transaction ${hash} failed on-chain: ${resultCode}`
        : `Transaction rejected at submission: ${resultCode}`
    );
    this.name = "OnChainFailureError";
  }
}

/**
 * Decode a transaction result to the most specific code it carries: the
 * invoke-host-function result for a failed contract call, else the top-level
 * transaction result. Never throws on an unexpected XDR shape.
 */
export function describeResultCode(
  result: xdr.TransactionResult | undefined
): string {
  try {
    if (!result) return "unknown";
    const outcome = result.result();
    const top = outcome.switch().name;
    if (top === "txFailed") {
      const first = outcome.results()[0]?.tr();
      if (first?.switch().name === "invokeHostFunction") {
        return first.invokeHostFunctionResult().switch().name;
      }
    }
    return top;
  } catch {
    return "unknown";
  }
}

/**
 * Turn a rejected `sendTransaction` response into a typed error, so callers
 * can tell an expired transaction from a stale sequence, a low fee or an
 * empty account instead of one generic failure.
 */
export function classifySendFailure(
  res: rpc.Api.SendTransactionResponse
): Error {
  if (res.status === "TRY_AGAIN_LATER") {
    return new InsufficientFeeError(
      "Transaction could not be submitted yet (try again later)",
      "TRY_AGAIN_LATER"
    );
  }
  const resultCode = describeResultCode(res.errorResult);
  switch (resultCode) {
    case "txTooLate":
      return new TransactionExpiredError(resultCode);
    case "txBadSeq":
      return new StaleSequenceError(resultCode);
    case "txInsufficientFee":
      return new InsufficientFeeError(undefined, resultCode);
    case "txInsufficientBalance":
      return new InsufficientXlmError(resultCode);
    default:
      return new OnChainFailureError(undefined, resultCode);
  }
}

const withSorobanTimeout = <T>(
  fn: () => Promise<T>,
  ms = SOROBAN_RPC_TIMEOUT_MS
): Promise<T> =>
  withRaceTimeout(fn, ms, "Soroban RPC").catch((err: unknown): never => {
    if (err instanceof Error && err.message.includes("timed out"))
      throw new SorobanTimeoutError(ms);
    throw err;
  });

function assetIssuer(
  asset: SupportedStablecoin,
  network: StellarNetwork
): string {
  if (asset === "USDC") return USDC_ISSUER[network.network] ?? "";
  if (asset === "EURC") return EURC_ISSUER[network.network] ?? "";
  throw new Error(`Unsupported asset: ${asset}`);
}

function stablecoinAsset(
  asset: SupportedStablecoin,
  network: StellarNetwork
): Asset {
  const issuer = assetIssuer(asset, network);
  if (!issuer)
    throw new Error(`No ${asset} issuer for network: ${network.network}`);
  return new Asset(asset, issuer);
}

function musdcAsset(network: StellarNetwork): Asset {
  const issuer = MUSDC_ISSUER[network.network];
  if (!issuer)
    throw new Error(`No MUSDC issuer for network: ${network.network}`);
  return new Asset("MUSDC", issuer);
}

function horizonServer(network: StellarNetwork): Horizon.Server {
  return buildHorizonServer(network);
}

function hasAssetTrustline(
  balances: Horizon.HorizonApi.BalanceLine[],
  code: string,
  issuer: string
): boolean {
  return balances.some(
    (b) =>
      (b.asset_type === "credit_alphanum4" ||
        b.asset_type === "credit_alphanum12") &&
      (b as Horizon.HorizonApi.BalanceLine<"credit_alphanum4">).asset_code ===
        code &&
      (b as Horizon.HorizonApi.BalanceLine<"credit_alphanum4">).asset_issuer ===
        issuer
  );
}

/**
 * Raised when a caller supplies a transaction envelope that cannot be parsed.
 * Callers should map this to HTTP 400, since the request body is at fault.
 */
export class InvalidTransactionError extends Error {
  readonly cause: unknown;

  constructor(cause?: unknown) {
    super("Transaction XDR is not a valid signed transaction envelope");
    this.name = "InvalidTransactionError";
    this.cause = cause;
  }
}

/**
 * Raised when a wallet is missing a classic USDC/mUSDC trustline required
 * for deposit/withdraw. Callers should map this to HTTP 400 so direct API
 * clients get an actionable error instead of a simulation 500.
 */
export class MissingTrustlineError extends Error {
  constructor(readonly missing: string[]) {
    const list = missing.join(", ");
    super(
      missing.length === 1
        ? `Missing ${list} trustline. Add the trustline via POST /api/v1/tx/add-trustline before depositing or withdrawing.`
        : `Missing required trustlines: ${list}. Add them via POST /api/v1/tx/add-trustline before depositing or withdrawing.`
    );
    this.name = "MissingTrustlineError";
  }
}

/**
 * Query Horizon for the wallet's classic balances and throw
 * {@link MissingTrustlineError} if the required stablecoin/mUSDC trustline is
 * absent. Networks where `MUSDC_ISSUER` is empty (SEP-41 cutover) skip the
 * mUSDC check. An account that does not yet exist on Horizon is treated as
 * missing every required trustline.
 */
export async function assertRequiredTrustlines(
  walletAddress: string,
  network: StellarNetwork,
  asset: SupportedStablecoin = "USDC"
): Promise<void> {
  const horizon = horizonServer(network);
  let balances: Horizon.HorizonApi.BalanceLine[];
  try {
    const account = await horizon.loadAccount(walletAddress);
    balances = account.balances;
  } catch (err) {
    const status = (err as { response?: { status?: number } })?.response
      ?.status;
    if (status === 404) {
      const missing: string[] = [];
      const assetIssuerStr = assetIssuer(asset, network);
      if (assetIssuerStr) missing.push(asset);
      if (MUSDC_ISSUER[network.network]) missing.push("MUSDC");
      throw new MissingTrustlineError(missing.length ? missing : [asset]);
    }
    throw err;
  }

  const missing: string[] = [];
  const stablecoinIssuer = assetIssuer(asset, network);
  if (
    stablecoinIssuer &&
    !hasAssetTrustline(balances, asset, stablecoinIssuer)
  ) {
    missing.push(asset);
  }
  const musdcIssuer = MUSDC_ISSUER[network.network];
  if (musdcIssuer && !hasAssetTrustline(balances, "MUSDC", musdcIssuer)) {
    missing.push("MUSDC");
  }
  if (missing.length > 0) throw new MissingTrustlineError(missing);
}

/** Convert a decimal string (up to 7 fractional digits) to stroops as a bigint. */
export function toStroops(value: string): bigint {
  const [whole = "0", frac = ""] = value.split(".");
  const fracPadded = frac.padEnd(7, "0").slice(0, 7);
  return BigInt(whole) * 10_000_000n + BigInt(fracPadded);
}

/**
 * Execute a read-only Soroban contract call via simulation and return the
 * decoded native value. Returns `null` when the simulation succeeds but
 * produces no return value. Throws on simulation errors.
 */
export async function simulateView(
  server: rpc.Server,
  contractId: string,
  networkPassphrase: string,
  method: string,
  ...args: xdr.ScVal[]
): Promise<unknown> {
  const dummyAccount = new Account(
    "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
    "0"
  );
  const contract = new Contract(contractId);
  const tx = new TransactionBuilder(dummyAccount, {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(0)
    .build();
  const sim = await withSorobanTimeout(() => server.simulateTransaction(tx));
  if (rpc.Api.isSimulationError(sim))
    throw new Error(simErrorMessage(sim.error));
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) return null;
  return scValToNative(sim.result.retval);
}

// Bounds on the inclusion fee, in stroops. The floor is the network minimum;
// the ceiling (0.01 XLM) keeps a fee spike from making a saver transaction
// expensive, since the saver signs whatever fee is built.
const MIN_INCLUSION_FEE = Number(BASE_FEE);
export const MAX_INCLUSION_FEE = 100_000;
// How long to wait on fee statistics before falling back to the floor.
const FEE_STATS_TIMEOUT_MS = 3_000;

/**
 * The inclusion fee for a user transaction, in stroops: the p90 Soroban
 * inclusion fee from the network's recent fee statistics, held between
 * `BASE_FEE` and `MAX_INCLUSION_FEE`. Falls back to `BASE_FEE` when the
 * statistics cannot be read, so a fee lookup never blocks a build.
 */
export async function getInclusionFee(
  network: StellarNetwork
): Promise<string> {
  try {
    const stats = await readServer(
      network,
      (server) =>
        withSorobanTimeout(() => server.getFeeStats(), FEE_STATS_TIMEOUT_MS),
      { timeoutMs: 8_000 }
    );
    const p90 = Number(stats.sorobanInclusionFee.p90);
    if (!Number.isFinite(p90)) return BASE_FEE;
    return String(
      Math.min(Math.max(Math.ceil(p90), MIN_INCLUSION_FEE), MAX_INCLUSION_FEE)
    );
  } catch {
    return BASE_FEE;
  }
}

// Headroom added to the simulated resources and resource fee. A simulation is
// a snapshot, so the ledger can move before the transaction is applied.
const RESOURCE_PADDING_NUMERATOR = 115n;
const RESOURCE_PADDING_DENOMINATOR = 100n;
const MAX_UINT32 = 4_294_967_295n;

function padUp(value: bigint): bigint {
  return (
    (value * RESOURCE_PADDING_NUMERATOR + RESOURCE_PADDING_DENOMINATOR - 1n) /
    RESOURCE_PADDING_DENOMINATOR
  );
}

/**
 * Returns the simulation with its instructions, resource fee and minimum
 * resource fee raised by 15%. `assembleTransaction` takes no options for this,
 * so the padding is applied to the simulation it is given.
 */
export function padSimulation<
  T extends rpc.Api.SimulateTransactionSuccessResponse,
>(sim: T): T {
  const data = sim.transactionData.build();
  const resources = data.resources();
  const instructions = padUp(BigInt(resources.instructions()));
  const padded = new SorobanDataBuilder(data)
    .setResources(
      Number(instructions > MAX_UINT32 ? MAX_UINT32 : instructions),
      resources.diskReadBytes(),
      resources.writeBytes()
    )
    .setResourceFee(padUp(data.resourceFee().toBigInt()));
  return {
    ...sim,
    transactionData: padded,
    minResourceFee: padUp(BigInt(sim.minResourceFee)).toString(),
  };
}

/**
 * Like {@link simulateView}, but also returns the events the simulation
 * emitted, so a caller can read values the contract publishes rather than
 * returns (for example the shares a `withdraw_assets` call would burn). A
 * recognized vault contract rejection throws {@link ContractSimulationError}.
 */
export async function simulateContractCall(
  server: rpc.Server,
  contractId: string,
  networkPassphrase: string,
  method: string,
  ...args: xdr.ScVal[]
): Promise<{ value: unknown; events: xdr.DiagnosticEvent[] }> {
  const dummyAccount = new Account(
    "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
    "0"
  );
  const tx = new TransactionBuilder(dummyAccount, {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(0)
    .build();
  const sim = await withSorobanTimeout(() => server.simulateTransaction(tx));
  if (rpc.Api.isSimulationError(sim)) {
    const code = leadingContractErrorCode(sim.error);
    if (code !== undefined && VAULT_CONTRACT_ERROR_MESSAGES[code]) {
      throw new ContractSimulationError(code, sim.error);
    }
    throw new Error(`Simulation failed: ${simErrorMessage(sim.error)}`);
  }
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
    return { value: null, events: [] };
  }
  return {
    value: scValToNative(sim.result.retval),
    events: sim.events,
  };
}

export interface RestorePreambleLike {
  minResourceFee: string;
  transactionData: {
    build(): xdr.SorobanTransactionData;
  };
}

export interface PrepareSorobanTxOptions {
  /**
   * Optional callback invoked when simulation reports archived entries via
   * `restorePreamble`. Callers that can sign and submit a restore transaction
   * (such as wallets or automated clients) submit `restoreXdr` here and wait
   * for confirmation, after which the builder reloads the account, re-simulates,
   * and returns the prepared original call.
   */
  submitRestore?: (restoreXdr: string) => Promise<void>;
}

export interface PreparedSorobanTx {
  xdr: string;
  fee: string;
  restoreRequired?: boolean;
  restoreXdr?: string;
  restoreFee?: string;
}

export interface PreparedSorobanTxWithResult extends PreparedSorobanTx {
  simulationResult: string;
}

/**
 * Extracts `restorePreamble` from a Soroban simulation response when the
 * network reports archived entries that must be restored before execution.
 */
export function getRestorePreamble(
  sim: unknown
): RestorePreambleLike | undefined {
  if (!sim || typeof sim !== "object") return undefined;
  const candidate = (sim as { restorePreamble?: unknown }).restorePreamble;
  if (!candidate || typeof candidate !== "object") return undefined;
  const preamble = candidate as Partial<RestorePreambleLike>;
  if (
    typeof preamble.minResourceFee !== "string" ||
    !preamble.transactionData ||
    typeof preamble.transactionData.build !== "function"
  ) {
    return undefined;
  }
  return preamble as RestorePreambleLike;
}

/**
 * Builds an unsigned `RestoreFootprint` transaction from a simulation's
 * `restorePreamble`.
 */
export function buildRestoreFootprintTx(
  account: Account,
  passphrase: string,
  restorePreamble: RestorePreambleLike,
  baseFee: string = BASE_FEE
): Transaction {
  const totalFee = (
    BigInt(baseFee) + BigInt(restorePreamble.minResourceFee)
  ).toString();
  return new TransactionBuilder(account, {
    fee: totalFee,
    networkPassphrase: passphrase,
  })
    .addOperation(Operation.restoreFootprint({}))
    .setSorobanData(restorePreamble.transactionData.build())
    .setTimeout(300)
    .build();
}

/**
 * Fetch the caller's account, simulate the operation to obtain the resource
 * footprint and fee, assemble the transaction, and return the unsigned XDR
 * and total transaction fee, including the inclusion fee. When simulation
 * reports archived entries via `restorePreamble`, builds a `RestoreFootprint`
 * transaction first (submitting it via `options.submitRestore` when provided
 * and then re-simulating the original call). Throws if simulation fails.
 */
export async function prepareSorobanTx(
  network: StellarNetwork,
  caller: string,
  op: xdr.Operation,
  options?: PrepareSorobanTxOptions
): Promise<PreparedSorobanTx> {
  const {
    xdr: preparedXdr,
    fee,
    restoreRequired,
    restoreXdr,
    restoreFee,
  } = await prepareSorobanTxInternal(network, caller, op, false, options);
  return {
    xdr: preparedXdr,
    fee,
    ...(restoreRequired !== undefined && { restoreRequired }),
    ...(restoreXdr !== undefined && { restoreXdr }),
    ...(restoreFee !== undefined && { restoreFee }),
  };
}

/**
 * Prepare a transaction and return the contract call's simulated i128 result
 * as a stroops string. Used by vault previews to show the result of the same
 * simulation that produced the unsigned transaction and fee.
 */
export async function prepareSorobanTxWithResult(
  network: StellarNetwork,
  caller: string,
  op: xdr.Operation,
  options?: PrepareSorobanTxOptions
): Promise<PreparedSorobanTxWithResult> {
  const {
    xdr: preparedXdr,
    fee,
    simulationResult,
    restoreRequired,
    restoreXdr,
    restoreFee,
  } = await prepareSorobanTxInternal(network, caller, op, true, options);
  if (simulationResult === undefined) {
    throw new Error("Transaction simulation returned no numeric result");
  }
  return {
    xdr: preparedXdr,
    fee,
    simulationResult,
    ...(restoreRequired !== undefined && { restoreRequired }),
    ...(restoreXdr !== undefined && { restoreXdr }),
    ...(restoreFee !== undefined && { restoreFee }),
  };
}

async function prepareSorobanTxInternal(
  network: StellarNetwork,
  caller: string,
  op: xdr.Operation,
  includeSimulationResult: boolean,
  options?: PrepareSorobanTxOptions
): Promise<PreparedSorobanTx & { simulationResult?: string }> {
  const passphrase = passphraseFor(network);
  const loadAccount = () =>
    withRetry(
      () =>
        readServer(
          network,
          (server) => withSorobanTimeout(() => server.getAccount(caller)),
          { timeoutMs: 8_000 }
        ),
      3,
      200,
      (err) => !(err instanceof SorobanTimeoutError)
    );
  const simulate = (candidate: Transaction) =>
    readServer(
      network,
      (server) =>
        withSorobanTimeout(() => server.simulateTransaction(candidate)),
      { timeoutMs: 8_000 }
    );

  const [initialAccount, inclusionFee] = await Promise.all([
    loadAccount(),
    getInclusionFee(network),
  ]);
  let account = initialAccount;
  let tx = new TransactionBuilder(account, {
    fee: inclusionFee,
    networkPassphrase: passphrase,
  })
    .addOperation(op)
    .setTimeout(300)
    .build();
  let sim = await simulate(tx);
  if (rpc.Api.isSimulationError(sim)) {
    const code = leadingContractErrorCode(sim.error);
    if (code !== undefined && VAULT_CONTRACT_ERROR_MESSAGES[code]) {
      throw new ContractSimulationError(code, sim.error);
    }
    const error = new Error(
      `Simulation failed: ${simErrorMessage(sim.error)}`
    ) as Error & { cause?: unknown };
    error.cause = sim.error;
    throw error;
  }

  const restorePreamble = getRestorePreamble(sim);
  if (restorePreamble) {
    const restoreTx = buildRestoreFootprintTx(
      account,
      passphrase,
      restorePreamble
    );
    const restoreXdr = restoreTx.toEnvelope().toXDR("base64");
    const restoreFee = restoreTx.fee;

    if (options?.submitRestore) {
      await options.submitRestore(restoreXdr);
      account = await loadAccount();
      tx = new TransactionBuilder(account, {
        fee: inclusionFee,
        networkPassphrase: passphrase,
      })
        .addOperation(op)
        .setTimeout(300)
        .build();
      sim = await simulate(tx);
      if (rpc.Api.isSimulationError(sim)) {
        const code = leadingContractErrorCode(sim.error);
        if (code !== undefined && VAULT_CONTRACT_ERROR_MESSAGES[code]) {
          throw new ContractSimulationError(code, sim.error);
        }
        const error = new Error(
          `Simulation failed: ${simErrorMessage(sim.error)}`
        ) as Error & { cause?: unknown };
        error.cause = sim.error;
        throw error;
      }
    } else {
      return {
        xdr: restoreXdr,
        fee: restoreFee,
        restoreRequired: true,
        restoreXdr,
        restoreFee,
        ...(includeSimulationResult ? { simulationResult: "0" } : {}),
      };
    }
  }

  const simulatedValue = includeSimulationResult
    ? rpc.Api.isSimulationSuccess(sim) && sim.result
      ? scValToNative(sim.result.retval)
      : undefined
    : undefined;
  if (includeSimulationResult && typeof simulatedValue !== "bigint") {
    throw new Error("Transaction simulation returned an unexpected result");
  }
  const prepared = rpc.assembleTransaction(tx, padSimulation(sim)).build();
  return {
    xdr: prepared.toEnvelope().toXDR("base64"),
    fee: prepared.fee,
    ...(simulatedValue === undefined
      ? {}
      : { simulationResult: simulatedValue.toString() }),
  };
}

/**
 * Build an unsigned Stellar transaction that adds a trustline for the given
 * stablecoin (and, on a network where mUSDC still predates the #578 SEP-41
 * cutover, an mUSDC one too; mUSDC never needs a trustline post-cutover, see
 * `MUSDC_ISSUER` in constants.ts) for `walletAddress`. Skips any trustline
 * that already exists. Throws if all required trustlines are already present.
 */
export async function buildAddTrustlineTx(
  walletAddress: string,
  network: StellarNetwork,
  asset: SupportedStablecoin = "USDC"
): Promise<{ xdr: string }> {
  const passphrase = passphraseFor(network);
  const horizon = horizonServer(network);
  const account = await horizon.loadAccount(walletAddress);
  const balances = account.balances;

  const ops: ReturnType<typeof Operation.changeTrust>[] = [];

  const stablecoinIssuer = assetIssuer(asset, network);
  if (
    stablecoinIssuer &&
    !hasAssetTrustline(balances, asset, stablecoinIssuer)
  ) {
    ops.push(Operation.changeTrust({ asset: stablecoinAsset(asset, network) }));
  }
  const musdcIssuer = MUSDC_ISSUER[network.network];
  if (musdcIssuer && !hasAssetTrustline(balances, "MUSDC", musdcIssuer)) {
    ops.push(Operation.changeTrust({ asset: musdcAsset(network) }));
  }

  if (ops.length === 0)
    throw new Error("All required trustlines already exist");

  const builder = new TransactionBuilder(account, {
    fee: await getInclusionFee(network),
    networkPassphrase: passphrase,
  });
  for (const op of ops) builder.addOperation(op);
  const tx = builder.setTimeout(300).build();

  return { xdr: tx.toEnvelope().toXDR("base64") };
}

// Default polling cadence for confirmation. Soroban testnet/mainnet close
// ledgers roughly every 5s, so a 1s poll lands the result within one ledger of
// inclusion, and 60s comfortably outlasts a few ledger closes before giving up.
const CONFIRM_POLL_INTERVAL_MS = 1_000;
const CONFIRM_TIMEOUT_MS = 60_000;

export type SubmitResult =
  | { hash: string; status: "SUCCESS"; ledger: number }
  | { hash: string; status: "PENDING" };

export interface ConfirmOptions {
  pollIntervalMs?: number;
  timeoutMs?: number;
  /** Return after RPC acceptance instead of waiting for ledger confirmation. */
  waitForConfirmation?: boolean;
  // Injection seams so the polling loop is unit-testable without real timers.
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

// The slice of rpc.Server the confirmation loop needs. Narrowing it lets tests
// pass a hand-rolled fake without constructing a real Server.
interface TransactionReader {
  getTransaction(hash: string): Promise<rpc.Api.GetTransactionResponse>;
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Poll `getTransaction` until the network reports a final status. Resolves on
 * SUCCESS, throws on FAILED, and throws on timeout while the transaction is
 * still NOT_FOUND (i.e. accepted into the mempool but not yet included). Pure
 * with respect to time via the injectable `sleep`/`now` seams.
 */
export async function waitForTransaction(
  server: TransactionReader,
  hash: string,
  opts: ConfirmOptions = {}
): Promise<rpc.Api.GetSuccessfulTransactionResponse> {
  const pollIntervalMs = opts.pollIntervalMs ?? CONFIRM_POLL_INTERVAL_MS;
  const timeoutMs = opts.timeoutMs ?? CONFIRM_TIMEOUT_MS;
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? Date.now;

  const deadline = now() + timeoutMs;

  for (;;) {
    let res: rpc.Api.GetTransactionResponse;
    try {
      res = await withSorobanTimeout(() => server.getTransaction(hash));
    } catch (err) {
      if (err instanceof SorobanTimeoutError) {
        throw new TransactionOutcomeUnknownError(hash);
      }
      throw err;
    }
    if (res.status === rpc.Api.GetTransactionStatus.SUCCESS) return res;
    if (res.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new OnChainFailureError(hash, describeResultCode(res.resultXdr));
    }
    // NOT_FOUND: still propagating; keep polling until the deadline.
    if (now() >= deadline) {
      throw new TransactionOutcomeUnknownError(hash);
    }
    await sleep(pollIntervalMs);
  }
}

/**
 * User-facing copy for recognized vault ContractError discriminants.
 * Source of truth: packages/contracts/vault/src/errors.rs.
 * Codes 2 through 14 overlap adapter, mUSDC, or Stellar Asset Contract failures
 * reachable during vault operations, so leave them raw. Vault withdrawal
 * slippage uses #15 MinAmountOutNotMet; deposit slippage uses #18.
 */
export const VAULT_CONTRACT_ERROR_MESSAGES: Record<number, string> = {
  1: "This contract is already initialized.",
  15: "Withdrawal returned less USDC than your minimum. Adjust slippage and retry.",
  16: "There is no pending admin transfer to accept.",
  17: "The adapter reported no assets while shares are still outstanding.",
  18: "Slippage tolerance exceeded. Adjust slippage and retry.",
  19: "Start a migration before calling migrate.",
  20: "The migration cooldown has not elapsed yet.",
  21: "The migration target's value moved outside the allowed slippage.",
  22: "The migration target reported an invalid asset balance.",
  23: "The adapter did not credit any shares for this deposit.",
  24: "The vault hit a divide-by-zero in adapter accounting.",
  30: "The adapter's credit for this deposit did not match the value it received.",
  41: "Insufficient liquidity in the underlying yield protocol for this withdrawal. Try a smaller amount or retry later.",
};

const CONTRACT_ERROR_CODE = /Error\(\s*Contract\s*,\s*#(\d+)\s*\)/i;

/**
 * The host error is the first line. A wrapped `Error(Contract,` may spill
 * onto the next line; contract codes later in the event log are not the
 * failure.
 */
function leadingContractErrorCode(raw: string): number | undefined {
  const lines = raw.split("\n");
  const first = lines[0] ?? "";
  const header = /Error\(\s*Contract\s*,?\s*$/i.test(first.trimEnd())
    ? `${first} ${lines[1] ?? ""}`
    : first;
  const match = header.match(CONTRACT_ERROR_CODE);
  if (!match?.[1]) return undefined;
  return Number(match[1]);
}

/**
 * Extract a safe, one-line summary from a Soroban simulation error string.
 * The first line is usually just a terse error code (e.g. "Error(Contract,
 * #13)") with no actionable detail; the useful diagnostic text is buried
 * several lines down in the event log. When that log names a missing
 * trustline, surface that specific message instead so callers like
 * useVaultActions' isMissingTrustline() can detect it and prompt the user to
 * add the trustline rather than showing an opaque failure. A known vault
 * `Error(Contract, #N)` becomes the matching user-facing string (for example
 * #18 is "Slippage tolerance exceeded. Adjust slippage and retry."). Unknown
 * codes and non-contract errors fall back to the first line. Returns a
 * generic fallback when the string is empty.
 */
export function simErrorMessage(raw: string): string {
  const trustlineDetail = raw.match(/data:\["([^"]*trustline[^"]*)"/i)?.[1];
  if (trustlineDetail) return trustlineDetail;

  const code = leadingContractErrorCode(raw);
  if (code !== undefined) {
    const message = VAULT_CONTRACT_ERROR_MESSAGES[code];
    if (message) return message;
  }

  return raw.split("\n")[0]?.trim() || "Simulation failed (no detail)";
}

// Best-effort decode of the result code the RPC returns on a rejected submit
// (e.g. txInsufficientBalance), without letting an unexpected XDR shape throw.
export function describeSendError(
  res: rpc.Api.SendTransactionResponse
): string {
  try {
    return res.errorResult?.result().switch().name ?? "unknown error";
  } catch {
    return "unknown error";
  }
}

function allowedContractIds(network: StellarNetwork): Set<string> {
  const key = network.network === "mainnet" ? "mainnet" : "testnet";
  const addresses = CONTRACT_ADDRESSES[key];
  const ids = new Set<string>();
  const add = (id: string | undefined) => {
    if (id) ids.add(id);
  };
  add(addresses.blend.pool);
  add(addresses.defindex.vault);
  for (const entry of Object.values(VAULT_REGISTRY[key])) {
    add(entry?.vault);
  }
  for (const pool of Object.values(KNOWN_POOLS[key])) {
    add(pool.contractId);
  }
  return ids;
}

function allowedTrustlineIssuers(network: StellarNetwork): Set<string> {
  const issuers = new Set<string>();
  for (const asset of SUPPORTED_STABLECOINS) {
    const issuer = assetIssuer(asset, network);
    if (issuer) issuers.add(issuer);
  }
  const musdc = MUSDC_ISSUER[network.network];
  if (musdc) issuers.add(musdc);
  return issuers;
}

/**
 * Guards `/tx/submit` against being used as an open relay for arbitrary
 * Stellar transactions: submitting a signed XDR that has nothing to do with
 * Meridian would otherwise cost the caller only a rate-limit slot. Every
 * operation must either invoke a known Meridian/Blend/DeFindex contract or
 * open a trustline to a known USDC/mUSDC issuer; anything else is rejected
 * before it reaches the network.
 */
export function assertSubmittable(
  tx: Transaction | FeeBumpTransaction,
  network: StellarNetwork
): void {
  if (!(tx instanceof Transaction)) {
    throw new Error("Fee-bump transactions are not supported");
  }
  if (tx.operations.length === 0) {
    throw new Error("Transaction has no operations");
  }

  const contractIds = allowedContractIds(network);
  const trustlineIssuers = allowedTrustlineIssuers(network);

  for (const op of tx.operations) {
    if (op.type === "invokeHostFunction") {
      if (op.func.switch().name !== "hostFunctionTypeInvokeContract") {
        throw new Error("Transaction invokes a disallowed host function");
      }
      const contractId = Address.fromScAddress(
        op.func.invokeContract().contractAddress()
      ).toString();
      if (!contractIds.has(contractId)) {
        throw new Error("Transaction targets an unrecognised contract");
      }
    } else if (op.type === "changeTrust") {
      if (!(op.line instanceof Asset)) {
        throw new Error("Transaction establishes an unrecognised trustline");
      }
      if (!trustlineIssuers.has(op.line.getIssuer())) {
        throw new Error(
          "Transaction establishes a trustline to an unrecognised issuer"
        );
      }
    } else if (op.type === "restoreFootprint") {
      // Permitted so callers can restore archived contract/position entries
      // before submitting a deposit or withdraw transaction.
      continue;
    } else {
      throw new Error(
        `Transaction contains a disallowed operation type: ${op.type}`
      );
    }
  }
}

/**
 * Submit a signed transaction. By default, PENDING and DUPLICATE are polled to
 * a final on-chain status. Callers that must respond before confirmation can
 * set `waitForConfirmation: false`; that returns the accepted hash as PENDING.
 * Submission or confirmation timeouts throw `TransactionOutcomeUnknownError`
 * with the hash so callers can check the transaction without resubmitting it.
 */
export async function submitTx(
  signedXdr: string,
  network: StellarNetwork,
  opts: ConfirmOptions = {}
): Promise<SubmitResult> {
  const passphrase = passphraseFor(network);
  let tx: Transaction | FeeBumpTransaction;
  try {
    tx = TransactionBuilder.fromXDR(signedXdr, passphrase);
  } catch (err) {
    throw new InvalidTransactionError(err);
  }
  assertSubmittable(tx, network);
  const transactionHash = tx.hash().toString("hex");

  let sent: rpc.Api.SendTransactionResponse;
  try {
    sent = await withRpcWrite(
      network,
      (server) => withSorobanTimeout(() => server.sendTransaction(tx)),
      { timeoutMs: 8_000, allowFailover: false }
    );
  } catch (err) {
    if (err instanceof SorobanTimeoutError) {
      throw new TransactionOutcomeUnknownError(transactionHash);
    }
    throw err;
  }
  if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") {
    throw classifySendFailure(sent);
  }

  // PENDING or DUPLICATE means the RPC accepted the hash. API callers can
  // return now; other callers may wait for the ledger result below.
  if (opts.waitForConfirmation === false) {
    return { hash: sent.hash || transactionHash, status: "PENDING" };
  }
  const reader: TransactionReader = {
    getTransaction: (hash) =>
      readServer(network, (server) => server.getTransaction(hash), {
        timeoutMs: 8_000,
      }),
  };
  const confirmed = await waitForTransaction(reader, sent.hash, opts);
  return { hash: sent.hash, status: "SUCCESS", ledger: confirmed.ledger };
}

export type TxLookupStatus = "SUCCESS" | "FAILED" | "NOT_FOUND";

export interface TxStatusResult {
  status: TxLookupStatus;
  hash: string;
}

/**
 * Looks up a previously submitted transaction on Soroban RPC by its 64-char
 * hex hash and returns its current status (`SUCCESS`, `FAILED`, or `NOT_FOUND`).
 */
export async function getTxStatus(
  hash: string,
  network: StellarNetwork
): Promise<TxStatusResult> {
  const res = await readServer(
    network,
    (server) => withSorobanTimeout(() => server.getTransaction(hash)),
    { timeoutMs: 8_000 }
  );
  const rawStatus = res?.status;
  const status: TxLookupStatus =
    rawStatus === "SUCCESS" || rawStatus === "FAILED" ? rawStatus : "NOT_FOUND";
  return { status, hash };
}

// A faucet grant well above anything a real testnet request would need.
// Bounds the payment amount as a defence-in-depth check; the operation-type
// and destination checks below are what actually stop an unrelated transaction.
const FAUCET_MAX_AMOUNT = 100_000;

/**
 * Validates a transaction returned by a third-party testnet faucet before it
 * is handed to the wallet for signing. The faucet is an HTTP endpoint outside
 * Meridian's control; without this check, a compromised or rotated URL could
 * return an arbitrary transaction and the caller would sign it blind. Every
 * operation must either be a `payment` crediting `expectedPublicKey` in the
 * known USDC asset within a sane amount, or a `changeTrust` to the known
 * USDC/mUSDC issuer. Anything else throws before the caller ever sees it.
 */
export function assertFaucetPayment(
  faucetXdr: string,
  passphrase: string,
  networkKey: string,
  expectedPublicKey: string
): Transaction {
  const tx = TransactionBuilder.fromXDR(faucetXdr, passphrase);
  if (!(tx instanceof Transaction)) {
    throw new Error("Faucet response is not a supported transaction type");
  }
  if (tx.operations.length === 0) {
    throw new Error("Faucet response has no operations");
  }

  const usdcIssuer = USDC_ISSUER[networkKey];
  const eurcIssuer = EURC_ISSUER[networkKey];
  const musdcIssuer = MUSDC_ISSUER[networkKey];
  const allowedIssuers = [usdcIssuer, eurcIssuer, musdcIssuer].filter(Boolean);

  for (const op of tx.operations) {
    if (op.type === "payment") {
      if (op.destination !== expectedPublicKey) {
        throw new Error("Faucet response sends funds to an unexpected address");
      }
      if (
        op.asset.isNative() ||
        !allowedIssuers.includes(op.asset.getIssuer())
      ) {
        throw new Error("Faucet response funds an unrecognised asset");
      }
      if (Number(op.amount) > FAUCET_MAX_AMOUNT) {
        throw new Error(
          "Faucet response requests an unexpectedly large amount"
        );
      }
    } else if (op.type === "changeTrust") {
      if (!(op.line instanceof Asset)) {
        throw new Error(
          "Faucet response establishes an unrecognised trustline"
        );
      }
      const issuer = op.line.getIssuer();
      if (!allowedIssuers.includes(issuer)) {
        throw new Error(
          "Faucet response establishes a trustline to an unrecognised issuer"
        );
      }
    } else {
      throw new Error(
        `Faucet response contains a disallowed operation type: ${op.type}`
      );
    }
  }

  return tx;
}
