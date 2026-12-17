import { create } from "zustand";
import type {
  TransactionQuote,
  TransactionQuoteRequest,
} from "../lib/api";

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
  /** Slippage floor as a decimal string, in the unit of the expected result. */
  minimumReceived: string;
  slippageBps: number;
  quoteRequest: TransactionQuoteRequest;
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

export type ReviewPreparation =
  | {
      status: "ready";
      quote: TransactionQuote;
      built: BuiltTransaction;
    }
  | {
      status: "blocked";
      quote: TransactionQuote;
      blockedReason: string;
    };

/** How a review ended: confirmed with an XDR, or dismissed. */
export type TransactionReviewOutcome =
  { xdr: string } | { xdr: null; error: string | null };

export type TransactionReviewStatus =
  | "preparing"
  | "ready"
  | "blocked"
  | "failed";

interface TransactionReviewStore {
  request: TransactionReviewRequest | null;
  status: TransactionReviewStatus;
  built: BuiltTransaction | null;
  quote: TransactionQuote | null;
  blockedReason: string | null;
  error: string | null;
  /**
   * Opens the review, builds the transaction through `prepare`, and resolves
   * once the user confirms or dismisses it. A failed simulation stays on
   * screen with a retry, so no wallet prompt opens for a transaction that
   * would fail; if the user dismisses it then, the outcome carries the error.
   */
  review: (
    request: TransactionReviewRequest,
    prepare: (slippageBps: number) => Promise<ReviewPreparation>,
    describeError: (err: unknown) => string
  ) => Promise<TransactionReviewOutcome>;
  retry: () => void;
  setSlippageBps: (slippageBps: number) => void;
  confirm: () => void;
  cancel: () => void;
}

// The pending promise and its callbacks are imperative handles, not rendered
// state, so they live outside the store, like the toast timers.
interface Session {
  prepare: (slippageBps: number) => Promise<ReviewPreparation>;
  describeError: (err: unknown) => string;
  settle: (outcome: TransactionReviewOutcome) => void;
  attempt: number;
}

let session: Session | null = null;

const closed = {
  request: null,
  status: "preparing" as TransactionReviewStatus,
  built: null,
  quote: null,
  blockedReason: null,
  error: null,
};

export const useTransactionReviewStore = create<TransactionReviewStore>(
  (set, get) => {
    async function run(active: Session, slippageBps: number) {
      const attempt = ++active.attempt;
      set({
        status: "preparing",
        built: null,
        quote: null,
        blockedReason: null,
        error: null,
      });
      try {
        const prepared = await active.prepare(slippageBps);
        if (session !== active || active.attempt !== attempt) return;
        const request = get().request;
        if (prepared.status === "blocked") {
          set({
            status: "blocked",
            quote: prepared.quote,
            blockedReason: prepared.blockedReason,
            request: request
              ? {
                  ...request,
                  minimumReceived: prepared.quote.recommendedMinimum,
                }
              : null,
          });
        } else {
          set({
            status: "ready",
            built: prepared.built,
            quote: prepared.quote,
            request: request
              ? {
                  ...request,
                  minimumReceived: prepared.quote.recommendedMinimum,
                }
              : null,
          });
        }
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
          void run(active, request.slippageBps);
        });
      },
      retry() {
        if (session && get().status === "failed") {
          void run(session, get().request?.slippageBps ?? 50);
        }
      },
      setSlippageBps(slippageBps) {
        const request = get().request;
        if (
          !session ||
          !request ||
          ![10, 50, 100].includes(slippageBps) ||
          request.slippageBps === slippageBps
        ) {
          return;
        }
        set({ request: { ...request, slippageBps } });
        void run(session, slippageBps);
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
