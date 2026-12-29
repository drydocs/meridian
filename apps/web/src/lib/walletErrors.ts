/**
 * Deadline for checking that a stored WalletConnect session is still live
 * before a signing request is sent.
 */
export const PING_TIMEOUT_MS = 5_000;

/** The wallet interactions that can hang and therefore need a deadline. */
export type WalletOperation = "install" | "authorize" | "connect" | "sign";

/**
 * Default deadline per operation. A wallet popup that is blocked or hidden
 * behind the browser never resolves its promise, so these bounds are what
 * guarantee the UI leaves its pending state. `sign` is longer than `connect`
 * because the user may need time to review the transaction in their wallet.
 */
export const WALLET_TIMEOUTS: Record<WalletOperation, number> = {
  install: 5_000,
  authorize: 10_000,
  connect: 90_000,
  sign: 120_000,
};

export interface WalletCallOptions {
  /** Aborts the call, rejecting with {@link WalletCancelledError}. */
  signal?: AbortSignal;
  /** Overrides {@link WALLET_TIMEOUTS} for this call. */
  timeoutMs?: number;
  /** Receives the WalletConnect pairing URI while awaiting mobile approval. */
  onPairingUri?: (uri: string) => void;
}

/** Typed timeout so callers can distinguish "slow wallet" from a real error. */
export class WalletTimeoutError extends Error {
  readonly code = "WALLET_TIMEOUT";
  constructor(
    readonly operation: WalletOperation,
    readonly timeoutMs: number
  ) {
    super(`Wallet ${operation} timed out after ${timeoutMs}ms`);
    this.name = "WalletTimeoutError";
  }
}

/** Thrown when the caller aborts an in-flight wallet call. */
export class WalletCancelledError extends Error {
  readonly code = "WALLET_CANCELLED";
  constructor(readonly operation: WalletOperation) {
    super(`Wallet ${operation} cancelled`);
    this.name = "WalletCancelledError";
  }
}

/**
 * Races `task` against a timeout and an optional AbortSignal. Whichever
 * settles first wins; the underlying wallet promise may keep running (the
 * SDKs expose no cancellation API), but its eventual result is ignored.
 */
export function withWalletDeadline<T>(
  operation: WalletOperation,
  task: () => T | Promise<T>,
  options: WalletCallOptions = {}
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? WALLET_TIMEOUTS[operation];
  const { signal } = options;

  if (signal?.aborted) {
    return Promise.reject(new WalletCancelledError(operation));
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    function settle(action: () => void) {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      action();
    }

    function onAbort() {
      settle(() => reject(new WalletCancelledError(operation)));
    }

    timer = setTimeout(() => {
      settle(() => reject(new WalletTimeoutError(operation, timeoutMs)));
    }, timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });

    // Promise.resolve().then(task) catches a synchronous throw from `task`
    // as well as an async rejection, so the promise always settles.
    Promise.resolve()
      .then(task)
      .then(
        (value) => settle(() => resolve(value)),
        (err) => settle(() => reject(err))
      );
  });
}

/**
 * Common interface every supported wallet implements. Call sites depend on
 * this, not on any wallet-specific API, so adding a wallet means adding an
 * implementation and selecting it below, not touching callers.
 */
export interface WalletAdapter {
  isInstalled(options?: WalletCallOptions): Promise<boolean>;
  // Whether the user has granted this site access. False if the wallet is
  // absent or the site permission was revoked.
  isAuthorized(options?: WalletCallOptions): Promise<boolean>;
  connect(options?: WalletCallOptions): Promise<string>;
  sign(
    xdr: string,
    networkPassphrase: string,
    options?: WalletCallOptions
  ): Promise<string>;
  getAddress?(): Promise<string | null>;
  getNetwork?(): Promise<string | null>;
  signMessage?(message: string): Promise<string>;
  disconnect?(): Promise<void>;
}
