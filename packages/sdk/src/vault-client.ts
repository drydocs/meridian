import { TransactionBuilder, rpc } from "@stellar/stellar-sdk";
import {
  TransactionOutcomeUnknownError,
  submitTx,
  waitForTransaction,
  type StellarNetwork,
} from "@meridian/stellar-sdk-helpers";
import {
  ConfirmationTimeoutError,
  SigningError,
  SimulationError,
  SubmissionError,
  ValidationError,
  classifyError,
} from "./errors.js";
import type {
  SimulationResult,
  Transaction,
  TransactionResult,
  TransactionSigner,
  WaitForConfirmationOptions,
} from "./types.js";
import type { VaultBase } from "./vault-base.js";

const DEFAULT_RPC_TIMEOUT_MS = 12_000;

/** Seams that let tests drive the client without a network. */
export interface VaultClientDeps {
  /** Factory for the Soroban RPC server used to simulate and poll. */
  makeRpcServer?: () => rpc.Server;
  /** Submits a signed XDR. Defaults to the shared `submitTx` helper. */
  submit?: typeof submitTx;
  /** Polls for a final status. Defaults to the shared helper. */
  waitForTransaction?: typeof waitForTransaction;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface VaultClientConfig {
  network: StellarNetwork;
  /** HTTP timeout of the RPC client in milliseconds. Default 12000. */
  rpcTimeoutMs?: number;
  /** Default polling budget for `waitForConfirmation` and `execute`. */
  confirmation?: WaitForConfirmationOptions;
  deps?: VaultClientDeps;
}

/**
 * High-level facade over a `VaultBase`: take an unsigned transaction from the
 * vault, then simulate, sign, submit, and confirm it. The signer is a callback
 * the caller supplies, so the SDK never holds a key. Every failure is a typed
 * `MeridianError`: `SimulationError`, `SigningError`, `SubmissionError`, or
 * `ConfirmationTimeoutError`.
 */
export class VaultClient {
  constructor(
    /** The vault whose methods build the transactions this client runs. */
    readonly vault: VaultBase,
    private readonly config: VaultClientConfig
  ) {}

  private server(): rpc.Server {
    return (
      this.config.deps?.makeRpcServer?.() ??
      new rpc.Server(this.config.network.rpcUrl, {
        timeout: this.config.rpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS,
      })
    );
  }

  /** Dry-runs a transaction XDR against the current ledger state. */
  async simulate(xdr: string): Promise<SimulationResult> {
    let tx: ReturnType<typeof TransactionBuilder.fromXDR>;
    try {
      tx = TransactionBuilder.fromXDR(xdr, this.config.network.passphrase);
    } catch (err) {
      throw new ValidationError("The transaction XDR could not be parsed", {
        cause: err,
      });
    }

    let sim: rpc.Api.SimulateTransactionResponse;
    try {
      sim = await this.server().simulateTransaction(tx);
    } catch (err) {
      throw classifyError(err);
    }
    if (rpc.Api.isSimulationError(sim)) {
      throw new SimulationError(`Simulation failed: ${sim.error}`);
    }

    const returnValue = sim.result?.retval.toXDR("base64");
    return {
      minResourceFee: sim.minResourceFee,
      latestLedger: sim.latestLedger,
      ...(returnValue !== undefined && { returnValue }),
    };
  }

  /**
   * Signs `xdr` with the injected signer and submits it, returning once the
   * RPC has accepted the hash. Use `waitForConfirmation` to await inclusion.
   */
  async signAndSubmit(
    xdr: string,
    signer: TransactionSigner
  ): Promise<{ hash: string }> {
    let signed: string;
    try {
      signed = await signer(xdr);
    } catch (err) {
      throw new SigningError(
        err instanceof Error ? err.message : "The signer rejected the request",
        { cause: err }
      );
    }
    if (typeof signed !== "string" || signed.length === 0) {
      throw new SigningError("The signer returned no signed transaction");
    }

    const submit = this.config.deps?.submit ?? submitTx;
    try {
      const result = await submit(signed, this.config.network, {
        waitForConfirmation: false,
      });
      return { hash: result.hash };
    } catch (err) {
      if (err instanceof TransactionOutcomeUnknownError) {
        throw new ConfirmationTimeoutError(
          "Submission timed out; the transaction may still land",
          { cause: err, details: { hash: err.hash } }
        );
      }
      throw new SubmissionError(
        err instanceof Error ? err.message : "Submission failed",
        { cause: err }
      );
    }
  }

  /** Polls until the transaction is included, failed, or the budget runs out. */
  async waitForConfirmation(
    hash: string,
    options: WaitForConfirmationOptions = {}
  ): Promise<TransactionResult> {
    const { deps, confirmation } = this.config;
    const poll = deps?.waitForTransaction ?? waitForTransaction;
    const timeoutMs = options.timeoutMs ?? confirmation?.timeoutMs;
    const pollIntervalMs =
      options.pollIntervalMs ?? confirmation?.pollIntervalMs;
    try {
      const confirmed = await poll(this.server(), hash, {
        ...(timeoutMs !== undefined && { timeoutMs }),
        ...(pollIntervalMs !== undefined && { pollIntervalMs }),
        ...(deps?.sleep && { sleep: deps.sleep }),
        ...(deps?.now && { now: deps.now }),
      });
      return { hash, status: "success", ledger: confirmed.ledger };
    } catch (err) {
      if (err instanceof TransactionOutcomeUnknownError) {
        throw new ConfirmationTimeoutError(
          "Confirmation timed out; the transaction may still land",
          { cause: err, details: { hash } }
        );
      }
      if (err instanceof Error && /failed on-chain/.test(err.message)) {
        throw new SubmissionError(err.message, {
          cause: err,
          details: { hash },
        });
      }
      throw classifyError(err);
    }
  }

  /**
   * Runs the whole flow for a transaction a vault method returned: simulate,
   * sign, submit, and wait for confirmation.
   */
  async execute(
    tx: Transaction,
    signer: TransactionSigner,
    options: WaitForConfirmationOptions = {}
  ): Promise<TransactionResult> {
    await this.simulate(tx.xdr);
    const { hash } = await this.signAndSubmit(tx.xdr, signer);
    return this.waitForConfirmation(hash, options);
  }
}
