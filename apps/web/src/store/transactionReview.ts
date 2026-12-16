import { create } from "zustand";

/** What the user is about to sign, shown while the transaction is simulated. */
export interface TransactionReviewRequest {
  operation: "deposit" | "withdraw" | "withdraw_assets";
  /**
   * Amount as the user typed it: assets for a deposit or an exact-USDC
   * withdrawal, shares for a share-count withdrawal.
   */
  amount: string;
  /** Underlying asset symbol. */
  asset: string;
  /**
   * Slippage floor as a decimal string, in the unit of the expected result.
   * Undefined when no floor could be priced.
   */
  minimumReceived: string | undefined;
}

/** The built and simulated transaction the review is for. */
export interface BuiltTransaction {
  xdr: string;
  /** Network fee in stroops. */
  fee: string;
  /** Simulated i128 result in stroops: shares minted or assets paid out. */
  simulationResult: string;
  /** Exact-USDC withdrawals only: mUSDC shares the vault will burn, decimal. */
  sharesToBurn?: string;
  /** Exact-USDC withdrawals only: most mUSDC shares the transaction may burn. */
  maxSharesIn?: string;
}

/** How a review ended: confirmed with an XDR, or dismissed. */
export type TransactionReviewOutcome =
  { xdr: string } | { xdr: null; error: string | null };

export type TransactionReviewStatus = "preparing" | "ready" | "failed";

interface TransactionReviewStore {
  request: TransactionReviewRequest | null;
  status: TransactionReviewStatus;
  built: BuiltTransaction | null;
  error: string | null;
  /**
   * Opens the review, builds the transaction through `prepare`, and resolves
   * once the user confirms or dismisses it. A failed simulation stays on
   * screen with a retry, so no wallet prompt opens for a transaction that
   * would fail; if the user dismisses it then, the outcome carries the error.
   */
  review: (
    request: TransactionReviewRequest,
    prepare: () => Promise<BuiltTransaction>,
    describeError: (err: unknown) => string
  ) => Promise<TransactionReviewOutcome>;
  retry: () => void;
  confirm: () => void;
  cancel: () => void;
}

// The pending promise and its callbacks are imperative handles, not rendered
// state, so they live outside the store, like the toast timers.
interface Session {
  prepare: () => Promise<BuiltTransaction>;
  describeError: (err: unknown) => string;
  settle: (outcome: TransactionReviewOutcome) => void;
  attempt: number;
}

let session: Session | null = null;

const closed = {
  request: null,
  status: "preparing" as TransactionReviewStatus,
  built: null,
  error: null,
};

export const useTransactionReviewStore = create<TransactionReviewStore>(
  (set, get) => {
    async function run(active: Session) {
      const attempt = ++active.attempt;
      set({ status: "preparing", built: null, error: null });
      try {
        const built = await active.prepare();
        if (session !== active || active.attempt !== attempt) return;
        set({ status: "ready", built });
      } catch (err) {
        if (session !== active || active.attempt !== attempt) return;
        set({ status: "failed", error: active.describeError(err) });
      }
    }

    return {
      ...closed,
      review(request, prepare, describeError) {
        // A second review replaces the first, which is treated as cancelled.
        session?.settle({ xdr: null, error: null });
        return new Promise<TransactionReviewOutcome>((resolve) => {
          const active: Session = {
            prepare,
            describeError,
            attempt: 0,
            settle: (outcome) => {
              if (session !== active) return;
              session = null;
              set({ ...closed });
              resolve(outcome);
            },
          };
          session = active;
          set({ ...closed, request });
          void run(active);
        });
      },
      retry() {
        if (session && get().status === "failed") void run(session);
      },
      confirm() {
        const { built, status } = get();
        if (session && status === "ready" && built) {
          session.settle({ xdr: built.xdr });
        }
      },
      cancel() {
        session?.settle({ xdr: null, error: get().error });
      },
    };
  }
);
