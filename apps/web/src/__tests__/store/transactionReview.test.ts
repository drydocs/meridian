import { describe, it, expect, vi, afterEach } from "vitest";
import {
  useTransactionReviewStore,
  type BuiltTransaction,
  type ReviewPreparation,
} from "../../store/transactionReview";
import type { TransactionQuote } from "../../lib/api";

const REQUEST = {
  operation: "deposit",
  amount: "10",
  asset: "USDC",
  minimumReceived: "9.5",
  slippageBps: 50,
  quoteRequest: {
    action: "deposit",
    walletAddress: "GTEST",
    vaultId: "vault",
    amount: "10",
    slippageBps: 50,
  },
} as const;

const built = (xdr: string): BuiltTransaction => ({
  xdr,
  fee: "100",
  simulationResult: "95000000",
});
const quote: TransactionQuote = {
  action: "deposit",
  grossAssets: "10",
  performanceFee: "0",
  treasuryShares: "0",
  availableLiquidity: null,
  depositCapHeadroom: null,
  maxWithdrawable: null,
  isLiquidityExceeded: false,
  networkFee: null,
  ledger: 1,
  recommendedMinimum: "9.5",
  slippageBps: 50,
};
const ready = (transaction: BuiltTransaction): ReviewPreparation => ({
  status: "ready",
  quote,
  built: transaction,
});

const state = () => useTransactionReviewStore.getState();
const describeError = (err: unknown) =>
  err instanceof Error ? err.message : "unknown";

afterEach(() => state().cancel());

describe("useTransactionReviewStore", () => {
  it("resolves with the XDR once the simulated transaction is confirmed", async () => {
    const outcome = state().review(
      REQUEST,
      async () => ready(built("XDR")),
      describeError
    );
    expect(state().status).toBe("preparing");
    await vi.waitFor(() => expect(state().status).toBe("ready"));

    state().confirm();

    await expect(outcome).resolves.toEqual({ xdr: "XDR" });
    expect(state().request).toBeNull();
  });

  it("does not confirm before the simulation is ready", async () => {
    let finish!: (result: ReviewPreparation) => void;
    const outcome = state().review(
      REQUEST,
      () => new Promise<ReviewPreparation>((resolve) => (finish = resolve)),
      describeError
    );

    state().confirm();
    expect(state().request).not.toBeNull();

    finish(ready(built("XDR")));
    await vi.waitFor(() => expect(state().status).toBe("ready"));
    state().cancel();
    await expect(outcome).resolves.toEqual({ xdr: null, error: null });
  });

  it("reports a failed simulation and the error when it is dismissed", async () => {
    const outcome = state().review(
      REQUEST,
      async () => {
        throw new Error("Simulation failed");
      },
      describeError
    );
    await vi.waitFor(() => expect(state().status).toBe("failed"));
    expect(state().error).toBe("Simulation failed");

    state().cancel();

    await expect(outcome).resolves.toEqual({
      xdr: null,
      error: "Simulation failed",
    });
  });

  it("simulates again on retry and shows the new result", async () => {
    const prepare = vi
      .fn<() => Promise<ReviewPreparation>>()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(
        ready({ ...built("XDR_2"), simulationResult: "1" })
      );
    const outcome = state().review(REQUEST, prepare, describeError);
    await vi.waitFor(() => expect(state().status).toBe("failed"));

    state().retry();
    await vi.waitFor(() => expect(state().status).toBe("ready"));

    expect(state().built?.simulationResult).toBe("1");
    expect(state().error).toBeNull();
    state().confirm();
    await expect(outcome).resolves.toEqual({ xdr: "XDR_2" });
  });

  it("ignores retry unless the simulation failed", async () => {
    const prepare = vi.fn(async () => ready(built("XDR")));
    void state().review(REQUEST, prepare, describeError);
    await vi.waitFor(() => expect(state().status).toBe("ready"));

    state().retry();

    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it("treats a review replaced by a newer one as cancelled", async () => {
    const first = state().review(
      REQUEST,
      async () => ready(built("FIRST")),
      describeError
    );
    const second = state().review(
      { ...REQUEST, amount: "20" },
      async () => ready(built("SECOND")),
      describeError
    );

    await expect(first).resolves.toEqual({ xdr: null, error: null });
    await vi.waitFor(() => expect(state().status).toBe("ready"));
    expect(state().request?.amount).toBe("20");
    state().confirm();
    await expect(second).resolves.toEqual({ xdr: "SECOND" });
  });

  it("drops the result of a simulation that was superseded by a retry", async () => {
    const resolvers: Array<(result: ReviewPreparation) => void> = [];
    const rejecters: Array<(err: Error) => void> = [];
    const prepare = vi.fn(
      () =>
        new Promise<ReviewPreparation>((resolve, reject) => {
          resolvers.push(resolve);
          rejecters.push(reject);
        })
    );
    void state().review(REQUEST, prepare, describeError);
    rejecters[0]!(new Error("first failed"));
    await vi.waitFor(() => expect(state().status).toBe("failed"));
    state().retry();
    expect(state().status).toBe("preparing");

    // A late result from the first attempt must not overwrite the second.
    resolvers[0]!(ready(built("STALE")));
    await Promise.resolve();
    expect(state().status).toBe("preparing");

    resolvers[1]!(ready(built("FRESH")));
    await vi.waitFor(() => expect(state().built?.xdr).toBe("FRESH"));
  });

  it("drops a failure from a simulation that was superseded by a retry", async () => {
    const rejecters: Array<(err: Error) => void> = [];
    const resolvers: Array<(result: ReviewPreparation) => void> = [];
    const prepare = vi.fn(
      () =>
        new Promise<ReviewPreparation>((resolve, reject) => {
          resolvers.push(resolve);
          rejecters.push(reject);
        })
    );
    void state().review(REQUEST, prepare, describeError);
    rejecters[0]!(new Error("first failed"));
    await vi.waitFor(() => expect(state().status).toBe("failed"));
    state().retry();

    rejecters[0]!(new Error("late failure"));
    await Promise.resolve();
    expect(state().status).toBe("preparing");
    resolvers[1]!(ready(built("FRESH")));
    await vi.waitFor(() => expect(state().status).toBe("ready"));
  });

  it("is a no-op to cancel when no review is open", () => {
    expect(() => state().cancel()).not.toThrow();
    expect(state().request).toBeNull();
  });
});
