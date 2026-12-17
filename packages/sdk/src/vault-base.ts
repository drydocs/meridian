import { Contract, rpc as SorobanRpc, xdr } from "@stellar/stellar-sdk";
import { MAX_ADMIN_SLIPPAGE_BPS } from "@meridian/shared";
import { prepareSorobanTx, simulateView } from "@meridian/stellar-sdk-helpers";
import {
  TimeoutError,
  UnsupportedError,
  ValidationError,
  SimulationError,
  classifyError,
} from "./errors.js";
import {
  Client as VaultContractClient,
  type WithdrawPreview as GeneratedWithdrawPreview,
  type MigrationSnapshot,
} from "./generated/vault.js";
import type { Client as BlendAdapterClient } from "./generated/blend-adapter.js";
import type { Client as DefindexAdapterClient } from "./generated/defindex-adapter.js";
import {
  redact,
  safeCall,
  sanitizeError,
  type RequestEvent,
} from "./instrumentation.js";
import { withRetry } from "./retry.js";
import type {
  VaultConfig,
  Position,
  Transaction,
  AdapterInfo,
  WithdrawPreview,
  PositionSummary,
  vaultConfigOnChain,
} from "./types.js";

/** Default RPC timeout, unchanged from before timeouts were configurable. */
export const DEFAULT_RPC_TIMEOUT_MS = 12_000;

/** Scale of `get_share_price`: this value means one asset stroop per share. */
export const SHARE_PRICE_SCALE = 10_000_000n;

// Soroban reports a call to an unexported function as a "non-existent contract
// function" / MissingValue host error.
const MISSING_FUNCTION_PATTERN = /non-existent contract function|MissingValue/i;

// ---------------------------------------------------------------------------
// Internal helpers (private to this module)
// ---------------------------------------------------------------------------

type ContractMethodNames<C> = {
  [K in keyof C]: C[K] extends (...args: never[]) => Promise<unknown>
    ? K
    : never;
}[keyof C] &
  string;

type VaultMethod = ContractMethodNames<VaultContractClient>;
type AdapterMethod = ContractMethodNames<
  BlendAdapterClient & DefindexAdapterClient
>;

type MethodArgs<C, M extends keyof C> = C[M] extends (
  ...args: infer P
) => Promise<unknown>
  ? 2 extends P["length"]
    ? P[0]
    : Record<string, never>
  : Record<string, never>;

let cachedVaultSpec: VaultContractClient["spec"] | undefined;

function getVaultSpec(): VaultContractClient["spec"] {
  if (!cachedVaultSpec) {
    cachedVaultSpec = new VaultContractClient({
      contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
      networkPassphrase: "Test SDF Network ; September 2015",
      rpcUrl: "https://soroban-testnet.stellar.org",
    }).spec;
  }
  return cachedVaultSpec;
}

function encodeVaultArgs<M extends VaultMethod>(
  method: M,
  args?: MethodArgs<VaultContractClient, M>
): xdr.ScVal[] {
  return getVaultSpec().funcArgsToScVals(
    method,
    (args ?? {}) as Record<string, unknown>
  );
}

function bigIntFrom(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") return BigInt(Math.trunc(value));
  if (value === null || value === undefined) return 0n;
  throw new TypeError(
    `bigIntFrom: unexpected type ${typeof value}: ${String(value)}`
  );
}

// ---------------------------------------------------------------------------
// ERC-4626 inflation-attack protection
// ---------------------------------------------------------------------------

/** Direction a share/asset conversion rounds in. */
export type Rounding = "down" | "up";

/**
 * Virtual share/asset offset that protects the first depositor against the
 * ERC-4626 inflation attack. The vault contract prices every deposit against
 * `total_assets + OFFSET` over `total_shares + OFFSET`
 * (`packages/contracts/vault/src/storage.rs`); mirroring the same value here
 * keeps the SDK's pure conversion math in sync with what the contract
 * actually mints.
 *
 * With an offset of 1_000 on both sides:
 *
 *   shares = assets * (totalSupply + 1_000) / (totalAssets + 1_000)
 *   assets = shares * (totalAssets + 1_000) / (totalSupply + 1_000)
 *
 * The virtual liquidity belongs to no one. An attacker who donates assets
 * directly to the adapter to inflate the share price recovers roughly
 * 1/1_000 of the donation, which makes the skim unprofitable, while an honest
 * first depositor against an empty vault still receives exactly `assets`
 * shares because the virtual denominator equals the virtual numerator. For
 * every other depositor the offset is negligible: 1_000 stroops is 0.0001
 * USDC.
 */
export const VIRTUAL_OFFSET = 1_000n;

/**
 * Convert an asset amount to shares using ERC-4626 virtual-offset math.
 * Defaults to rounding *down*, matching the contract's deposit direction: a
 * depositor is never credited more shares than their assets bought.
 *
 * The virtual offset mirrors the contract's *deposit* pricing only. The
 * contract's `withdraw` burns adapter shares with the raw ratio
 * (`shares * total_adapter_shares / total_shares`, no offset), so this
 * function is not the inverse of `convertSharesToAssets` and does not
 * reproduce the on-chain withdrawal payout.
 *
 *   virtualSupply = totalSupply + VIRTUAL_OFFSET
 *   virtualAssets = totalAssets + VIRTUAL_OFFSET
 *   shares        = assets * virtualSupply / virtualAssets
 */
export function convertAssetsToShares(
  assets: bigint,
  totalAssets: bigint,
  totalSupply: bigint,
  rounding: Rounding = "down"
): bigint {
  const virtualAssets = totalAssets + VIRTUAL_OFFSET;
  const virtualSupply = totalSupply + VIRTUAL_OFFSET;
  const numerator = assets * virtualSupply;
  if (rounding === "up") {
    return (numerator + virtualAssets - 1n) / virtualAssets;
  }
  return numerator / virtualAssets;
}

/**
 * Convert shares to gross position value using the raw assets-to-supply ratio.
 * Rounds down in stroops, consistently with `computePosition` in
 * `@meridian/stellar-sdk-helpers`. This is an estimate before performance fees;
 * the adapter's separate share-redemption rounding can also reduce the payout.
 *
 *   assets = shares * totalAssets / totalSupply
 */
export function convertSharesToAssets(
  shares: bigint,
  totalAssets: bigint,
  totalSupply: bigint
): bigint {
  if (totalSupply === 0n) return 0n;
  return (shares * totalAssets) / totalSupply;
}

/**
 * Performance fee on a withdrawal, matching the contract's `performance_fee`.
 * Only a positive gain over the retired principal is fee-bearing, so a
 * withdrawal at a loss has a gain and a fee of zero. The fee rounds down.
 *
 *   gain = max(usdcOut - principalOut, 0)
 *   fee  = gain * feeBps / bpsDenominator
 */
export function calculatePerformanceFee(
  usdcOut: bigint,
  principalOut: bigint,
  feeBps: bigint,
  bpsDenominator: bigint
): { gain: bigint; fee: bigint } {
  const gain = usdcOut > principalOut ? usdcOut - principalOut : 0n;
  return { gain, fee: (gain * feeBps) / bpsDenominator };
}

// ---------------------------------------------------------------------------
// VaultBase abstract class
// ---------------------------------------------------------------------------

/**
 * Abstract base class for MeridianVault coordinator contracts.
 *
 * Subclasses supply the `caller` property (a Stellar G-address) to identify
 * which account signs the built transaction, then inherit:
 *
 *  - State-changing methods: `deposit`, `withdraw`, `setPaused`, `setAdapter`,
 *    `beginMigration`, `migrateAdapter`. Each returns `Promise<Transaction>`,
 *    an unsigned Soroban XDR that must be signed and submitted by the caller.
 *
 *  - Position queries: `getPosition`, `getPrincipal`.
 *
 *  - ERC-4626 view methods: `totalAssets`, `totalSupply`, `convertToShares`,
 *    `convertToAssets`, `maxDeposit`, `maxMint`, `maxWithdraw`, `maxRedeem`.
 *
 *  - Adapter and pause state: `isPaused`, `getAdapterInfo`.
 *
 * Every method builds the contract's own entry point with the same arguments,
 * so an on-chain rejection surfaces as a simulation error from
 * `prepareSorobanTx` rather than as a difference between the SDK's model and
 * the deployed contract.
 *
 * All asset/share values are in stroops (1 USDC = 10 000 000 stroops).
 *
 * The `makeRpcServer` method is overridable to support dependency injection
 * in tests without mocking the `rpc.Server` constructor directly.
 */
export abstract class VaultBase {
  protected readonly config: VaultConfig;

  constructor(config: VaultConfig) {
    for (const [name, value] of [
      ["timeouts.rpcMs", config.timeouts?.rpcMs],
      ["timeouts.operationMs", config.timeouts?.operationMs],
    ] as const) {
      if (value !== undefined && !(Number.isFinite(value) && value > 0)) {
        throw new ValidationError(`${name} must be a positive number`);
      }
    }
    this.config = config;
  }

  /**
   * The Stellar public key (G-address) that will sign the resulting XDR.
   * Subclasses must implement this property.
   */
  protected abstract get caller(): string;

  /**
   * Factory for the Soroban RPC server instance. Overridable in tests to
   * avoid constructing a real network client.
   */
  protected makeRpcServer(): SorobanRpc.Server {
    return new SorobanRpc.Server(this.config.network.rpcUrl, {
      timeout: this.config.timeouts?.rpcMs ?? DEFAULT_RPC_TIMEOUT_MS,
    });
  }

  /**
   * Run one public SDK operation with typed errors, the optional per-call
   * time budget, the configured retry policy and instrumentation hooks.
   * `kind: "build"` marks methods that assemble a transaction: they only
   * retry when the policy sets `retryTxBuilders`.
   */
  private async run<T>(
    operation: string,
    params: Record<string, unknown>,
    kind: "read" | "build",
    fn: () => Promise<T>
  ): Promise<T> {
    const { hooks, retry, timeouts } = this.config;
    const safeParams = redact(params) as Record<string, unknown>;
    const base = (attempt: number): RequestEvent => ({
      operation,
      params: safeParams,
      attempt,
    });
    const policy =
      retry && (kind === "read" || retry.retryTxBuilders) ? retry : undefined;
    const operationMs = timeouts?.operationMs;

    const attemptFn = async (attempt: number): Promise<T> => {
      const started = Date.now();
      safeCall(hooks?.onRequestStart, base(attempt));
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const work = fn();
        const result =
          operationMs === undefined
            ? await work
            : await Promise.race([
                work,
                new Promise<never>((_, reject) => {
                  timer = setTimeout(
                    () =>
                      reject(
                        new TimeoutError(
                          `${operation} timed out after ${operationMs}ms`
                        )
                      ),
                    operationMs
                  );
                }),
              ]);
        safeCall(hooks?.onRequestSuccess, {
          ...base(attempt),
          durationMs: Date.now() - started,
        });
        return result;
      } catch (raw) {
        const error = classifyError(raw);
        safeCall(hooks?.onRequestError, {
          ...base(attempt),
          durationMs: Date.now() - started,
          error: sanitizeError(error),
        });
        throw error;
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    };

    return withRetry(attemptFn, policy, {
      onRetry: ({ attempt, delayMs, error }) =>
        safeCall(hooks?.onRetry, {
          ...base(attempt),
          delayMs,
          error: sanitizeError(error),
        }),
    });
  }

  // -------------------------------------------------------------------------
  // Private helpers
  // -------------------------------------------------------------------------

  private get contractId(): string {
    return this.config.contractId;
  }

  private contract(): Contract {
    return new Contract(this.contractId);
  }

  private callVault<M extends VaultMethod>(
    method: M,
    args?: MethodArgs<VaultContractClient, M>
  ): xdr.Operation {
    return this.contract().call(method, ...encodeVaultArgs(method, args));
  }

  private async view<M extends VaultMethod>(
    method: M,
    args?: MethodArgs<VaultContractClient, M>
  ): Promise<unknown> {
    const { network } = this.config;
    return simulateView(
      this.makeRpcServer(),
      this.contractId,
      network.passphrase,
      method,
      ...encodeVaultArgs(method, args)
    );
  }

  /**
   * Like `view`, but resolves `undefined` when this vault deployment does not
   * export `method` (a vault deployed before the preview views existed). Every
   * other failure, including the contract's own typed errors, is rethrown so a
   * real rejection is never masked by a local estimate.
   */
  private async optionalView<M extends VaultMethod>(
    method: M,
    args?: MethodArgs<VaultContractClient, M>
  ): Promise<unknown> {
    try {
      return await this.view(method, args);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (MISSING_FUNCTION_PATTERN.test(message)) return undefined;
      throw err;
    }
  }

  private async prepare(op: xdr.Operation): Promise<Transaction> {
    return prepareSorobanTx(this.config.network, this.caller, op);
  }

  // -------------------------------------------------------------------------
  // State-changing operations
  // -------------------------------------------------------------------------

  /**
   * Deposit `assets` USDC into the vault for the `receiver` account.
   *
   * Builds a `deposit(receiver, assets, min_shares_out)` contract call. The
   * contract pulls USDC from `receiver` and mints the shares to `receiver` in
   * the same call, so that address is the depositor and must be the one
   * authorising the transaction.
   *
   * `minSharesOut` is the contract's `min_shares_out` slippage guard: the
   * transaction reverts with `SlippageExceeded` if the minted shares would be
   * less than this amount. It defaults to 0n, which disables the guard; pass
   * the smallest share amount you are willing to accept (e.g. from
   * `convertToShares`, discounted by your tolerated slippage) to protect
   * against share-price movement between the transaction's signing and its
   * inclusion.
   *
   * @param assets   Amount in stroops (1 USDC = 10 000 000)
   * @param receiver Stellar G-address credited with mUSDC shares
   * @param minSharesOut Minimum acceptable mUSDC shares in stroops
   *                     (default 0n, which disables slippage protection)
   */
  async deposit(
    assets: bigint,
    receiver: string,
    minSharesOut: bigint = 0n
  ): Promise<Transaction> {
    if (assets <= 0n) throw new ValidationError("assets must be positive");
    if (minSharesOut < 0n) {
      throw new ValidationError("minSharesOut must be non-negative");
    }
    return this.run(
      "deposit",
      { assets, receiver, minSharesOut },
      "build",
      () =>
        this.prepare(
          this.callVault("deposit", {
            caller: receiver,
            amount: assets,
            min_shares_out: minSharesOut,
          })
        )
    );
  }

  /**
   * Withdraw USDC equivalent to `assets` from the vault, burning the
   * corresponding shares from `owner`.
   *
   * MeridianVault has no separate payout address: `withdraw` authorises
   * `owner` and pays USDC to that same account, so `receiver` must equal
   * `owner` and a mismatch is rejected rather than silently ignored.
   *
   * Shares are rounded up against the raw gross-value ratio, without the
   * deposit pricing offset. Adapter rounding and performance fees can still
   * reduce the net payout; use `minUsdcOut` to enforce a payout minimum.
   *
   * `minUsdcOut` is the contract's `min_usdc_out` slippage guard: the
   * transaction reverts if the payout would be less than this amount. It
   * defaults to 0n, which disables the guard; pass the smallest payout you
   * are willing to accept to protect against share-price movement between
   * the totals read below and the transaction's inclusion.
   *
   * @param assets   USDC amount in stroops to redeem
   * @param receiver Stellar G-address to receive USDC (must equal owner)
   * @param owner    Stellar G-address whose mUSDC shares are burned
   * @param minUsdcOut Minimum acceptable USDC payout in stroops
   *                   (default 0n, which disables slippage protection)
   */
  async withdraw(
    assets: bigint,
    receiver: string,
    owner: string,
    minUsdcOut: bigint = 0n
  ): Promise<Transaction> {
    if (assets <= 0n) throw new ValidationError("assets must be positive");
    if (minUsdcOut < 0n) {
      throw new ValidationError("minUsdcOut must be non-negative");
    }
    if (receiver !== owner) {
      throw new ValidationError(
        "receiver must equal owner: MeridianVault pays USDC to the account that authorises the withdrawal"
      );
    }
    return this.run(
      "withdraw",
      { assets, receiver, owner, minUsdcOut },
      "build",
      async () => {
        const [totalAssets, totalSupply] = await Promise.all([
          this.readTotalAssets(),
          this.readTotalSupply(),
        ]);
        if (totalAssets <= 0n || totalSupply <= 0n) {
          throw new UnsupportedError(
            "vault has no redeemable assets or shares"
          );
        }
        const shares = (assets * totalSupply + totalAssets - 1n) / totalAssets;
        return this.prepare(
          this.callVault("withdraw", {
            caller: owner,
            shares,
            min_usdc_out: minUsdcOut,
          })
        );
      }
    );
  }

  /**
   * Withdraw exact net USDC `assets` amount from the vault, burning at most
   * `maxSharesIn` mUSDC shares from `owner`.
   *
   * Calls the contract's `withdraw_assets(owner, assets, max_shares_in)` entry
   * point, where the contract computes the authoritative required shares
   * accounting for performance fees, adapter losses, and rounding.
   *
   * @param assets      USDC amount in stroops to receive
   * @param receiver    Stellar G-address to receive USDC (must equal owner)
   * @param owner       Stellar G-address whose mUSDC shares are burned
   * @param maxSharesIn Maximum acceptable mUSDC shares to burn in stroops
   *                    (defaults to 2^127 - 1, which disables share cap enforcement)
   */
  async withdrawAssets(
    assets: bigint,
    receiver: string,
    owner: string,
    maxSharesIn: bigint = (1n << 127n) - 1n
  ): Promise<Transaction> {
    if (assets <= 0n) throw new Error("assets must be positive");
    if (maxSharesIn < 0n) throw new Error("maxSharesIn must be non-negative");
    if (receiver !== owner) {
      throw new Error(
        "receiver must equal owner: MeridianVault pays USDC to the account that authorises the withdrawal"
      );
    }
    return this.prepare(
      this.callVault("withdraw_assets", {
        caller: owner,
        assets,
        max_shares_in: maxSharesIn,
      })
    );
  }

  /**
   * Pause or resume the vault. Only callable by the vault admin.
   *
   * While paused the contract rejects new deposits. Withdrawals stay open, so
   * a pause can never trap funds already in the vault.
   *
   * @param paused `true` to pause deposits, `false` to resume them
   */
  async setPaused(paused: boolean): Promise<Transaction> {
    return this.run("setPaused", { paused }, "build", () =>
      this.prepare(this.callVault("set_paused", { paused }))
    );
  }

  /**
   * Replace the vault's active adapter with `newAdapter` immediately,
   * without moving funds. To move the funds across as well, use
   * `beginMigration` followed by `migrateAdapter`.
   * Only callable by the vault admin.
   *
   * @param newAdapter Bech32 C-address of the replacement adapter contract
   */
  async setAdapter(newAdapter: string): Promise<Transaction> {
    return this.run("setAdapter", { newAdapter }, "build", () =>
      this.prepare(this.callVault("set_adapter", { new_adapter: newAdapter }))
    );
  }

  /**
   * Record a valuation snapshot of the current adapter and start the cooldown
   * that `migrateAdapter` requires. Only callable by the vault admin.
   *
   * The contract enforces a minimum ledger gap of 17 280 ledgers (roughly one
   * day) between this call and the migration, giving depositors a window to
   * exit before the vault's funds move to a new adapter.
   *
   * @param newAdapter Bech32 C-address of the adapter being migrated to
   */
  async beginMigration(newAdapter: string): Promise<Transaction> {
    return this.run("beginMigration", { newAdapter }, "build", () =>
      this.prepare(
        this.callVault("begin_migration", { new_adapter: newAdapter })
      )
    );
  }

  /**
   * Move the vault's funds from the active adapter to `newAdapter`.
   * Only callable by the vault admin, and only after `beginMigration` has
   * recorded a snapshot for the same `newAdapter` and the cooldown has
   * elapsed. Calling it earlier fails with `MigrationNotInitialized` or
   * `MigrationCooldownNotMet`.
   *
   * @param newAdapter     Bech32 C-address of the target adapter
   * @param maxSlippageBps Maximum tolerated value loss in basis points,
   *                       capped by the contract at 500
   */
  async migrateAdapter(
    newAdapter: string,
    maxSlippageBps: number
  ): Promise<Transaction> {
    if (maxSlippageBps < 0 || maxSlippageBps > MAX_ADMIN_SLIPPAGE_BPS) {
      throw new ValidationError(
        `maxSlippageBps must be between 0 and ${MAX_ADMIN_SLIPPAGE_BPS}`
      );
    }
    return this.run(
      "migrateAdapter",
      { newAdapter, maxSlippageBps },
      "build",
      () =>
        this.prepare(
          this.callVault("migrate_adapter", {
            new_adapter: newAdapter,
            max_slippage_bps: maxSlippageBps,
          })
        )
    );
  }

  // -------------------------------------------------------------------------
  // Position queries
  // -------------------------------------------------------------------------

  /**
   * Fetch the current position for `account`.
   *
   * Issues five parallel on-chain view calls (`get_position`,
   * `get_total_assets`, `get_total_shares`, `get_principal`,
   * `get_entry_time`) and derives the display-ready position.
   * Returns `null` when the account holds no shares.
   *
   * @param account Stellar G-address to look up
   */
  async getPosition(account: string): Promise<Position | null> {
    return this.run("getPosition", { account }, "read", () =>
      this.readPosition(account)
    );
  }

  private async readPosition(account: string): Promise<Position | null> {
    const server = this.makeRpcServer();
    const { passphrase } = this.config.network;
    const contractId = this.contractId;

    const sharesRaw = bigIntFrom(
      await simulateView(
        server,
        contractId,
        passphrase,
        "get_position" satisfies VaultMethod,
        ...encodeVaultArgs("get_position", { address: account })
      )
    );
    if (sharesRaw <= 0n) return null;

    const [totalAssetsRaw, totalSharesRaw, principalRaw, entryTimeRaw] =
      await Promise.all([
        simulateView(
          server,
          contractId,
          passphrase,
          "get_total_assets" satisfies VaultMethod
        ),
        simulateView(
          server,
          contractId,
          passphrase,
          "get_total_shares" satisfies VaultMethod
        ),
        simulateView(
          server,
          contractId,
          passphrase,
          "get_principal" satisfies VaultMethod,
          ...encodeVaultArgs("get_principal", { address: account })
        ),
        simulateView(
          server,
          contractId,
          passphrase,
          "get_entry_time" satisfies VaultMethod,
          ...encodeVaultArgs("get_entry_time", { address: account })
        ),
      ]);

    const totalAssets = bigIntFrom(totalAssetsRaw);
    const totalShares = bigIntFrom(totalSharesRaw);
    const principal = bigIntFrom(principalRaw);
    const entryTime = bigIntFrom(entryTimeRaw);

    const deposited = convertSharesToAssets(
      sharesRaw,
      totalAssets,
      totalShares
    );

    const hasBasis = principal > 0n;
    const earned =
      hasBasis && deposited > principal ? deposited - principal : 0n;

    return {
      vaultId: contractId,
      shares: sharesRaw,
      deposited,
      earned,
      entryTime: Number(entryTime),
      principal,
    };
  }

  /**
   * Fetch the USDC cost basis recorded on-chain for `account` (stroops).
   * Returns 0n when no principal is stored (e.g. position arrived via an
   * mUSDC transfer rather than a direct deposit).
   *
   * @param account Stellar G-address to look up
   */
  async getPrincipal(account: string): Promise<bigint> {
    return this.run("getPrincipal", { account }, "read", async () =>
      bigIntFrom(await this.view("get_principal", { address: account }))
    );
  }

  // -------------------------------------------------------------------------
  // ERC-4626 view methods
  // -------------------------------------------------------------------------

  /**
   * Total USDC assets managed by the vault and its active adapter (stroops).
   * ERC-4626 `totalAssets()`.
   */
  async totalAssets(): Promise<bigint> {
    return this.run("totalAssets", {}, "read", () => this.readTotalAssets());
  }

  private async readTotalAssets(): Promise<bigint> {
    return bigIntFrom(await this.view("get_total_assets"));
  }

  /**
   * Total mUSDC shares currently in circulation (stroops).
   * ERC-4626 `totalSupply()`.
   */
  async totalSupply(): Promise<bigint> {
    return this.run("totalSupply", {}, "read", () => this.readTotalSupply());
  }

  private async readTotalSupply(): Promise<bigint> {
    return bigIntFrom(await this.view("get_total_shares"));
  }

  /**
   * Convert an asset amount to the equivalent shares at the current exchange
   * rate, including ERC-4626 virtual-offset inflation protection.
   * ERC-4626 `convertToShares(uint256 assets)`, so it rounds down.
   *
   * @param assets Amount in stroops to convert
   */
  async convertToShares(assets: bigint): Promise<bigint> {
    return this.run("convertToShares", { assets }, "read", () =>
      this.readConvertToShares(assets)
    );
  }

  private async readConvertToShares(assets: bigint): Promise<bigint> {
    const live = await this.optionalView("convert_to_shares", { assets });
    if (live !== undefined) return bigIntFrom(live);
    const [ta, ts] = await Promise.all([
      this.readTotalAssets(),
      this.readTotalSupply(),
    ]);
    return convertAssetsToShares(assets, ta, ts);
  }

  /**
   * Convert a share amount to its estimated gross asset value at the current
   * rate, before performance fees.
   * ERC-4626 `convertToAssets(uint256 shares)`.
   *
   * Reads the contract's `convert_to_assets` view, which shares its math with
   * `withdraw`. Vaults deployed before that view existed fall back to the
   * local raw-ratio estimate.
   *
   * @param shares Share amount in stroops to convert
   */
  async convertToAssets(shares: bigint): Promise<bigint> {
    return this.run("convertToAssets", { shares }, "read", async () => {
      const live = await this.optionalView("convert_to_assets", { shares });
      if (live !== undefined) return bigIntFrom(live);
      const [ta, ts] = await Promise.all([
        this.readTotalAssets(),
        this.readTotalSupply(),
      ]);
      return convertSharesToAssets(shares, ta, ts);
    });
  }

  /**
   * Price of one share in USDC from the contract's `get_share_price` view,
   * scaled by {@link SHARE_PRICE_SCALE} (so `SHARE_PRICE_SCALE` is 1.0).
   * Requires a vault deployment that exposes the view.
   */
  async getSharePrice(): Promise<bigint> {
    return this.run("getSharePrice", {}, "read", async () =>
      bigIntFrom(await this.view("get_share_price"))
    );
  }

  /**
   * Authoritative quote for `deposit(assets)`: the exact shares the contract
   * would mint right now, or a rejection with the contract's own error
   * (paused, too small, adapter reporting no assets). Vaults without the
   * `preview_deposit` view fall back to the local virtual-offset estimate.
   *
   * @param assets Amount in stroops (1 USDC = 10 000 000)
   */
  async previewDeposit(assets: bigint): Promise<bigint> {
    return this.run("previewDeposit", { assets }, "read", async () => {
      const live = await this.optionalView("preview_deposit", {
        amount: assets,
      });
      if (live !== undefined) return bigIntFrom(live);
      return this.readConvertToShares(assets);
    });
  }

  /**
   * Authoritative quote for `withdraw(owner, shares)`: gross redemption,
   * performance fee on the owner's own cost basis, treasury shares minted and
   * the net payout. Requires a vault deployment that exposes
   * `preview_withdraw`, since the fee cannot be reproduced client-side.
   *
   * @param owner  Stellar G-address that holds the shares
   * @param shares Share amount in stroops to redeem
   */
  async previewWithdraw(
    owner: string,
    shares: bigint
  ): Promise<WithdrawPreview> {
    return this.run("previewWithdraw", { owner, shares }, "read", async () => {
      const raw = (await this.optionalView("preview_withdraw", {
        holder: owner,
        shares,
      })) as GeneratedWithdrawPreview | null | undefined;
      if (raw === undefined) {
        throw new UnsupportedError(
          "preview_withdraw is not available on this vault deployment"
        );
      }
      if (raw === null) {
        throw new SimulationError("preview_withdraw returned no result");
      }
      return {
        grossAssets: bigIntFrom(raw.gross_assets),
        fee: bigIntFrom(raw.fee),
        treasuryShares: bigIntFrom(raw.treasury_shares),
        assetsOut: bigIntFrom(raw.assets_out),
        availableLiquidity:
          raw.available_liquidity !== undefined
            ? bigIntFrom(raw.available_liquidity)
            : bigIntFrom(raw.gross_assets),
      };
    });
  }

  /**
   * Maximum USDC that `receiver` may deposit in a single transaction.
   * Returns 0n when the vault is paused, the uncapped sentinel when the
   * vault has no deposit cap, or `max(0, cap - totalAssets)` when a cap
   * is configured. ERC-4626 `maxDeposit(address)`.
   */
  async maxDeposit(_receiver: string): Promise<bigint> {
    return this.run("maxDeposit", { receiver: _receiver }, "read", () =>
      this.readMaxDeposit()
    );
  }

  private async readMaxDeposit(): Promise<bigint> {
    const paused = await this.readIsPaused();
    if (paused) return 0n;

    const cap = await this.readDepositCap();
    if (cap === 0n) {
      // No deposit cap configured → return the uncapped sentinel.
      return BigInt("999999999999999999999999999");
    }

    const totalAssets = await this.readTotalAssets();
    return cap > totalAssets ? cap - totalAssets : 0n;
  }

  private async readDepositCap(): Promise<bigint> {
    const raw = await this.view("get_deposit_cap");
    return bigIntFrom(raw);
  }

  // -------------------------------------------------------------------------
  // Wrapped vault view methods (read-only)
  // -------------------------------------------------------------------------

  async getHealth(): Promise<bigint> {
    return this.run("getHealth", {}, "read", async () => {
      const raw = await this.view("get_health");
      return bigIntFrom(raw);
    });
  }

  async getConfig(): Promise<vaultConfigOnChain> {
    return this.run("getConfig", {}, "read", async () => {
      const raw = await this.view("get_config");
      if (raw === undefined) return {} as vaultConfigOnChain;
      return {
        adapter: raw.adapter ?? "",
        admin: raw.admin ?? "",
        paused: raw.paused ?? false,
        pending_admin: raw.pending_admin ?? undefined,
        performance_fee_bps: raw.performance_fee_bps ?? 0n,
        total_assets: raw.total_assets ?? 0n,
        total_shares: raw.total_shares ?? 0n,
        treasury: raw.treasury ?? "",
      };
    });
  }

  async getDepositCap(): Promise<bigint> {
    return this.run("getDepositCap", {}, "read", async () => {
      const raw = await this.view("get_deposit_cap");
      return bigIntFrom(raw);
    });
  }

  async getEntryTime(account: string): Promise<number> {
    return this.run("getEntryTime", { account }, "read", async () => {
      const raw = await this.view("get_entry_time", { address: account });
      return bigIntFrom(raw);
    });
  }

  async getPositionSummary(account: string): Promise<PositionSummary> {
    return this.run("getPositionSummary", { account }, "read", async () => {
      const raw = await this.view("get_position_summary", { address: account });
      if (raw === undefined) return {} as PositionSummary;
      return {
        current_value: raw.current_value ?? 0n,
        entry_time: Number(raw.entry_time ?? 0n),
        principal: raw.principal ?? 0n,
        shares: raw.shares ?? 0n,
      };
    });
  }

  async getTreasury(): Promise<string> {
    return this.run("getTreasury", {}, "read", async () => {
      const raw = await this.view("get_treasury");
      return raw ?? "";
    });
  }

  async getPerformanceFeeBps(): Promise<bigint> {
    return this.run("getPerformanceFeeBps", {}, "read", async () => {
      const raw = await this.view("get_performance_fee_bps");
      return bigIntFrom(raw);
    });
  }

  async getAvailableLiquidity(): Promise<bigint> {
    return this.run("getAvailableLiquidity", {}, "read", async () => {
      const raw = await this.view("available_liquidity");
      return bigIntFrom(raw);
    });
  }

  async getAdmin(): Promise<string> {
    return this.run("getAdmin", {}, "read", async () => {
      const raw = await this.view("get_admin");
      return raw ?? "";
    });
  }

  async getPendingAdmin(): Promise<string | undefined> {
    return this.run("getPendingAdmin", {}, "read", async () => {
      const raw = await this.view("get_pending_admin");
      return raw ?? undefined;
    });
  }

  async getMigrationSnapshot(): Promise<MigrationSnapshot | undefined> {
    return this.run("getMigrationSnapshot", {}, "read", async () => {
      const raw = await this.view("get_migration_snapshot");
      if (raw === undefined) return undefined;
      return {
        adapter: raw.adapter ?? "",
        ledger_seq: Number(raw.ledger_seq ?? 0n),
        total_assets: raw.total_assets ?? 0n,
      };
    });
  }

  // -------------------------------------------------------------------------
  // Transaction builders (state-changing, return unsigned XDR)
  // -------------------------------------------------------------------------

  async transferAdmin(newAdmin: string): Promise<Transaction> {
    return this.run("transferAdmin", { newAdmin }, "build", () =>
      this.prepare(this.callVault("transfer_admin", { new_admin: newAdmin }))
    );
  }

  async acceptAdmin(): Promise<Transaction> {
    return this.run("acceptAdmin", {}, "build", () =>
      this.prepare(this.callVault("accept_admin"))
    );
  }

  async cancelMigration(): Promise<Transaction> {
    return this.run("cancelMigration", {}, "build", () =>
      this.prepare(this.callVault("cancel_migration"))
    );
  }

  async setDepositCap(cap: bigint): Promise<Transaction> {
    return this.run("setDepositCap", { cap }, "build", () =>
      this.prepare(this.callVault("set_deposit_cap", { cap }))
    );
  }

  async rescueToken(token: string, to: string, amount: bigint): Promise<Transaction> {
    return this.run("rescueToken", { token, to, amount }, "build", () =>
      this.prepare(
        this.callVault("rescue_token", { token, to, amount })
      )
    );
  }

  async syncTotalShares(): Promise<Transaction> {
    return this.run("syncTotalShares", {}, "build", () =>
      this.prepare(this.callVault("sync_total_shares"))
    );
  }

  async extendPositionTtl(address: string): Promise<Transaction> {
    return this.run("extendPositionTtl", { address }, "build", () =>
      this.prepare(this.callVault("extend_position_ttl", { address }))
    );
  }

  /**
   * Maximum shares that `receiver` may mint in a single transaction.
   * Returns the share equivalent of `maxDeposit` at the current rate.
   * ERC-4626 `maxMint(address)`.
   */
  async maxMint(_receiver: string): Promise<bigint> {
    return this.run("maxMint", { receiver: _receiver }, "read", async () => {
      const maxDep = await this.readMaxDeposit();
      if (maxDep === 0n) return 0n;
      // Local math on purpose: `maxDep` is a sentinel far above any real
      // deposit, and the on-chain view would reject it with an i128 overflow.
      const [ta, ts] = await Promise.all([
        this.readTotalAssets(),
        this.readTotalSupply(),
      ]);
      return convertAssetsToShares(maxDep, ta, ts);
    });
  }

  /**
   * Maximum estimated gross USDC value of `owner`'s full position. Adapter
   * rounding and performance fees can reduce the amount actually received. A
   * pause does not restrict withdrawals, since the contract leaves them open.
   * ERC-4626 `maxWithdraw(address)`.
   *
   * @param owner Stellar G-address to check
   */
  async maxWithdraw(owner: string): Promise<bigint> {
    return this.run("maxWithdraw", { owner }, "read", async () => {
      const pos = await this.readPosition(owner);
      return pos?.deposited ?? 0n;
    });
  }

  /**
   * Maximum shares that `owner` may redeem in a single transaction: their full
   * share balance. A pause does not restrict this, since the contract leaves
   * withdrawals open while paused.
   * ERC-4626 `maxRedeem(address)`.
   *
   * @param owner Stellar G-address to check
   */
  async maxRedeem(owner: string): Promise<bigint> {
    return this.run("maxRedeem", { owner }, "read", async () => {
      const pos = await this.readPosition(owner);
      return pos?.shares ?? 0n;
    });
  }

  // -------------------------------------------------------------------------
  // Adapter and pause state
  // -------------------------------------------------------------------------

  /**
   * Returns `true` while the vault is paused. A paused vault rejects deposits
   * and leaves withdrawals open.
   */
  async isPaused(): Promise<boolean> {
    return this.run("isPaused", {}, "read", () => this.readIsPaused());
  }

  private async readIsPaused(): Promise<boolean> {
    return Boolean(await this.view("is_paused"));
  }

  /**
   * Returns on-chain information about the vault's active adapter.
   */
  async getAdapterInfo(): Promise<AdapterInfo> {
    return this.run("getAdapterInfo", {}, "read", () => this.readAdapterInfo());
  }

  private async readAdapterInfo(): Promise<AdapterInfo> {
    const server = this.makeRpcServer();
    const { passphrase } = this.config.network;
    const contractId = this.contractId;

    const adapterId = (await simulateView(
      server,
      contractId,
      passphrase,
      "get_adapter" satisfies VaultMethod
    )) as string;

    const [protocol, totalAssetsRaw] = await Promise.all([
      simulateView(
        server,
        adapterId,
        passphrase,
        "get_protocol" satisfies AdapterMethod
      ),
      simulateView(
        server,
        contractId,
        passphrase,
        "get_total_assets" satisfies VaultMethod
      ),
    ]);

    return {
      adapterId,
      protocol: protocol as string,
      totalAssets: bigIntFrom(totalAssetsRaw),
    };
  }
}
