import { Address, Horizon, StrKey, rpc } from "@stellar/stellar-sdk";
import { MUSDC_ISSUER, VAULT_REGISTRY } from "@meridian/shared";
import { buildHorizonServer } from "./horizon";
import { passphraseFor, toBigInt } from "./internal";
import { createPooledRpcServer } from "./rpc-pool";
import { simulateView } from "./tx";
import type { StellarNetwork } from "./types";

const DEFAULT_RPC_TIMEOUT_MS = 10_000;

export type MusdcErrorCode =
  | "INVALID_ADDRESS"
  | "UNSUPPORTED_NETWORK"
  | "RPC_ERROR"
  | "HORIZON_ERROR"
  | "INVALID_RESPONSE";

/**
 * Base typed error thrown by mUSDC token read helpers.
 * Callers can branch on `error.code` or catch a specific subclass.
 */
export class MusdcReadError extends Error {
  readonly code: MusdcErrorCode;
  readonly cause?: unknown;

  constructor(code: MusdcErrorCode, message: string, cause?: unknown) {
    super(message);
    this.name = "MusdcReadError";
    this.code = code;
    if (cause !== undefined) {
      this.cause = cause;
    }
  }
}

/**
 * Thrown when an account or contract address fails local StrKey validation
 * before any RPC or Horizon request is sent.
 */
export class InvalidAddressError extends MusdcReadError {
  readonly address: string;
  readonly field: string;

  constructor(field: string, address: string, detail?: string) {
    super(
      "INVALID_ADDRESS",
      detail
        ? `Invalid ${field} address "${address}": ${detail}`
        : `Invalid ${field} address "${address}"`
    );
    this.name = "InvalidAddressError";
    this.address = address;
    this.field = field;
  }
}

/**
 * Thrown when no mUSDC share token contract is configured for the requested
 * network and no explicit `contractId` override was provided.
 */
export class MusdcUnsupportedNetworkError extends MusdcReadError {
  readonly network: string;

  constructor(network: string) {
    super(
      "UNSUPPORTED_NETWORK",
      `No mUSDC token contract configured for network "${network}"`
    );
    this.name = "MusdcUnsupportedNetworkError";
    this.network = network;
  }
}

/**
 * Thrown when a Soroban RPC simulation for an mUSDC read fails or times out.
 */
export class MusdcRpcError extends MusdcReadError {
  constructor(operation: string, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super("RPC_ERROR", `mUSDC ${operation} RPC call failed: ${detail}`, cause);
    this.name = "MusdcRpcError";
  }
}

/**
 * Thrown when a Horizon account lookup for a classic mUSDC trustline fails
 * with a non-404 error.
 */
export class MusdcHorizonError extends MusdcReadError {
  constructor(address: string, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(
      "HORIZON_ERROR",
      `Horizon trustline lookup failed for ${address}: ${detail}`,
      cause
    );
    this.name = "MusdcHorizonError";
  }
}

export interface MusdcReadOptions {
  /** Override the mUSDC SEP-41 contract ID (defaults to `VAULT_REGISTRY[network].USDC.shareToken`). */
  contractId?: string;
  /** Override the Soroban RPC server instance (useful for tests or custom pools). */
  server?: rpc.Server;
  /** RPC timeout in milliseconds when constructing a default server. */
  timeoutMs?: number;
}

export interface MusdcTrustlineOptions {
  /** Override the Horizon server instance (useful for tests). */
  horizonServer?: Horizon.Server;
  /** Override the classic mUSDC asset issuer (defaults to `MUSDC_ISSUER[network]`). */
  issuer?: string;
}

function validateStellarAddress(address: string, field: string): void {
  if (
    typeof address !== "string" ||
    (!StrKey.isValidEd25519PublicKey(address) &&
      !StrKey.isValidContract(address))
  ) {
    throw new InvalidAddressError(
      field,
      String(address),
      "expected a valid Stellar account (G...) or contract (C...) address"
    );
  }
}

function validateAccountAddress(address: string, field: string): void {
  if (typeof address !== "string" || !StrKey.isValidEd25519PublicKey(address)) {
    throw new InvalidAddressError(
      field,
      String(address),
      "expected a valid Stellar account (G...) address"
    );
  }
}

function resolveMusdcContractId(
  network: StellarNetwork,
  override?: string
): string {
  if (override !== undefined) {
    if (typeof override !== "string" || !StrKey.isValidContract(override)) {
      throw new InvalidAddressError(
        "contractId",
        String(override),
        "expected a valid Stellar contract (C...) address"
      );
    }
    return override;
  }

  if (network.network === "testnet" || network.network === "mainnet") {
    const contractId = VAULT_REGISTRY[network.network]?.USDC?.shareToken;
    if (contractId) return contractId;
  }

  throw new MusdcUnsupportedNetworkError(network.network);
}

function isHorizonNotFound(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const response = (err as { response?: { status?: number } }).response;
  if (response?.status === 404) return true;
  const status = (err as { status?: number }).status;
  return status === 404;
}

/**
 * Read an address's raw mUSDC token balance in stroops (7 decimals) from the
 * SEP-41 mUSDC token contract.
 *
 * **Wallet balance vs. vault position:** This returns the holder's raw mUSDC
 * share count (1 mUSDC = 10^7 stroops), NOT its USDC redemption value. Because
 * vault yield accrues to the share price (`totalAssets / totalShares`), a
 * wallet's mUSDC balance stays constant while its underlying USDC value grows.
 * To compute current USDC value and accrued yield, read the vault position and
 * pass it to {@link computePosition} or {@link computePositionFromSummary}.
 *
 * @throws {InvalidAddressError} If `address` (or `options.contractId`) is invalid.
 * @throws {MusdcUnsupportedNetworkError} If the network has no configured mUSDC contract.
 * @throws {MusdcRpcError} If the Soroban RPC simulation fails or times out.
 */
export async function getBalance(
  network: StellarNetwork,
  address: string,
  options?: MusdcReadOptions
): Promise<bigint> {
  validateStellarAddress(address, "address");
  const contractId = resolveMusdcContractId(network, options?.contractId);
  const server =
    options?.server ??
    createPooledRpcServer(
      network,
      options?.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS
    );
  const passphrase = network.passphrase || passphraseFor(network);

  let raw: unknown;
  try {
    raw = await simulateView(
      server,
      contractId,
      passphrase,
      "balance",
      new Address(address).toScVal()
    );
  } catch (err) {
    throw new MusdcRpcError("balance", err);
  }

  try {
    return toBigInt(raw);
  } catch (err) {
    throw new MusdcReadError(
      "INVALID_RESPONSE",
      `Unexpected mUSDC balance response: ${String(raw)}`,
      err
    );
  }
}

/**
 * Read the mUSDC spending allowance (in stroops, 7 decimals) granted by `owner`
 * to `spender` on the SEP-41 mUSDC token contract.
 *
 * @throws {InvalidAddressError} If `owner`, `spender`, or `options.contractId` is invalid.
 * @throws {MusdcUnsupportedNetworkError} If the network has no configured mUSDC contract.
 * @throws {MusdcRpcError} If the Soroban RPC simulation fails or times out.
 */
export async function getAllowance(
  network: StellarNetwork,
  owner: string,
  spender: string,
  options?: MusdcReadOptions
): Promise<bigint> {
  validateStellarAddress(owner, "owner");
  validateStellarAddress(spender, "spender");
  const contractId = resolveMusdcContractId(network, options?.contractId);
  const server =
    options?.server ??
    createPooledRpcServer(
      network,
      options?.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS
    );
  const passphrase = network.passphrase || passphraseFor(network);

  let raw: unknown;
  try {
    raw = await simulateView(
      server,
      contractId,
      passphrase,
      "allowance",
      new Address(owner).toScVal(),
      new Address(spender).toScVal()
    );
  } catch (err) {
    throw new MusdcRpcError("allowance", err);
  }

  try {
    return toBigInt(raw);
  } catch (err) {
    throw new MusdcReadError(
      "INVALID_RESPONSE",
      `Unexpected mUSDC allowance response: ${String(raw)}`,
      err
    );
  }
}

/**
 * Check whether `address` can receive mUSDC on `network`.
 *
 * For post-cutover networks where mUSDC is a custom SEP-41 token contract
 * (`MUSDC_ISSUER[network]` is empty), no classic Stellar trustline is required
 * and this returns `true` after validating `address`. When a classic issuer is
 * configured (or passed via `options.issuer`), this queries Horizon and returns
 * `true` only if the account exists and has a `MUSDC` trustline for that issuer.
 *
 * @throws {InvalidAddressError} If `address` is not a valid Stellar account (G...) address.
 * @throws {MusdcHorizonError} If Horizon fails with a non-404 error.
 */
export async function hasTrustline(
  network: StellarNetwork,
  address: string,
  options?: MusdcTrustlineOptions
): Promise<boolean> {
  validateAccountAddress(address, "address");

  const issuer = options?.issuer ?? MUSDC_ISSUER[network.network] ?? "";
  if (!issuer) {
    return true;
  }

  const horizon = options?.horizonServer ?? buildHorizonServer(network);
  let account: Horizon.AccountResponse;
  try {
    account = await horizon.loadAccount(address);
  } catch (err) {
    if (isHorizonNotFound(err)) {
      return false;
    }
    throw new MusdcHorizonError(address, err);
  }

  return account.balances.some(
    (b) =>
      (b.asset_type === "credit_alphanum4" ||
        b.asset_type === "credit_alphanum12") &&
      (b as Horizon.HorizonApi.BalanceLine<"credit_alphanum4">).asset_code ===
        "MUSDC" &&
      (b as Horizon.HorizonApi.BalanceLine<"credit_alphanum4">).asset_issuer ===
        issuer
  );
}
