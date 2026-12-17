import { Contract, rpc as SorobanRpc } from "@stellar/stellar-sdk";
import {
  prepareSorobanTx,
  simulateView,
  type StellarNetwork,
} from "@meridian/stellar-sdk-helpers";
import {
  TimeoutError,
  UnsupportedError,
  ValidationError,
  classifyError,
} from "./errors.js";
import {
  redact,
  safeCall,
  sanitizeError,
  type InstrumentationHooks,
  type RequestEvent,
} from "./instrumentation.js";
import { withRetry, type RetryPolicy } from "./retry.js";
import { DEFAULT_RPC_TIMEOUT_MS } from "./vault-base.js";
import type { TimeoutOptions, Transaction } from "./types.js";

const BPS_SCALAR = 10_000;

/** Configuration for a {@link DefindexAdapterClient}. */
export interface DefindexAdapterConfig {
  /** Bech32 contract address (C-address) of the Meridian DeFindex adapter. */
  adapterId: string;
  /** Stellar network context (network id, RPC URL, passphrase). */
  network: StellarNetwork;
  /** Timeout overrides. Defaults to a 12000ms RPC timeout. */
  timeouts?: TimeoutOptions;
  /** Opt-in retry policy. No retries when omitted. */
  retry?: RetryPolicy;
  /** Optional telemetry hooks; payloads are redacted before delivery. */
  hooks?: InstrumentationHooks;
}

/**
 * Injection seams for tests. Production callers never need these: the
 * defaults read the adapter from the configured network.
 */
export interface DefindexAdapterDeps {
  /** Simulates a read-only contract call and returns its decoded value. */
  simulate?: typeof simulateView;
  /** Assembles an unsigned Soroban transaction from an operation. */
  prepare?: typeof prepareSorobanTx;
}

/** Reads a configured Meridian DeFindex adapter. */
export class DefindexAdapterClient {
  protected readonly config: DefindexAdapterConfig;
  private readonly deps: DefindexAdapterDeps;
  private server: SorobanRpc.Server | undefined;

  constructor(config: DefindexAdapterConfig, deps: DefindexAdapterDeps = {}) {
    const CONTRACT_ADDRESS = /^C[A-Z2-7]{55}$/;
    if (!CONTRACT_ADDRESS.test(config.adapterId ?? "")) {
      throw new ValidationError(
        "adapterId must be a Stellar contract address (C...)"
      );
    }
    for (const [name, value] of [
      ["timeouts.rpcMs", config.timeouts?.rpcMs],
      ["timeouts.operationMs", config.timeouts?.operationMs],
    ] as const) {
      if (value !== undefined && !(Number.isFinite(value) && value > 0)) {
        throw new ValidationError(`${name} must be a positive number`);
      }
    }
    this.config = config;
    this.deps = deps;
  }

  /** Contract address of the adapter this client reads from. */
  get adapterId(): string {
    return this.config.adapterId;
  }

  /** Protocol identifier reported by the adapter (always "defindex"). */
  async getProtocol(): Promise<string> {
    return this.run("getProtocol", {}, "read", async () => {
      const raw = await this.call("get_protocol");
      return raw ?? "defindex";
    });
  }

  /** Live USDC value of the adapter's position (stroops). */
  async getTotalAssets(): Promise<bigint> {
    return this.run("getTotalAssets", {}, "read", async () => {
      const raw = await this.call("total_assets");
      return BigInt.fromString(raw as string);
    });
  }

  /** Adapter's current dfToken share balance (stroops). */
  async getTotalShares(): Promise<bigint> {
    return this.run("getTotalShares", {}, "read", async () => {
      const raw = await this.call("total_shares");
      return BigInt.fromString(raw as string);
    });
  }

  /** Live USDC value, identical to getTotalAssets for DeFindex. */
  async liveTotalAssets(): Promise<bigint> {
    return this.run("liveTotalAssets", {}, "read", async () => {
      const raw = await this.call("live_total_assets");
      return BigInt.fromString(raw as string);
    });
  }

  /** Maximum USDC amount currently withdrawable from the adapter (stroops). */
  async getAvailableLiquidity(): Promise<bigint> {
    return this.run("getAvailableLiquidity", {}, "read", async () => {
      const raw = await this.call("available_liquidity");
      return BigInt.fromString(raw as string);
    });
  }

  /** Ledger sequence of the last accrual. */
  async lastAccrualLedger(): Promise<number> {
    return this.run("lastAccrualLedger", {}, "read", async () => {
      const raw = await this.call("last_accrual_ledger");
      return Number(raw);
    });
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private rpcServer(): SorobanRpc.Server {
    this.server ??= new SorobanRpc.Server(this.config.network.rpcUrl, {
      timeout: this.config.timeouts?.rpcMs ?? DEFAULT_RPC_TIMEOUT_MS,
    });
    return this.server;
  }

  /** Simulate one adapter read; the seam tests inject through. */
  private call(method: string): Promise<unknown> {
    const simulate = this.deps.simulate ?? simulateView;
    return simulate(
      this.rpcServer(),
      this.adapterId,
      this.config.network.passphrase,
      method
    );
  }

  /**
   * Run one public SDK operation with typed errors, the optional per-call
   * time budget, the configured retry policy and instrumentation hooks.
   * Mirrors `VaultBase`'s runner so both clients behave identically.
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
                    () => reject(new TimeoutError(`${operation} timed out after ${operationMs}ms`)),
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
}
