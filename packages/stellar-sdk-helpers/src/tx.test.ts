import { describe, it, expect, vi, afterEach } from "vitest";
import {
  rpc,
  Horizon,
  Account,
  Asset,
  Contract,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  nativeToScVal,
  xdr,
} from "@stellar/stellar-sdk";
import {
  toStroops,
  waitForTransaction,
  simErrorMessage,
  prepareSorobanTx,
  prepareSorobanTxWithResult,
  ContractSimulationError,
  TransactionOutcomeUnknownError,
  VAULT_CONTRACT_ERROR_MESSAGES,
  buildAddTrustlineTx,
  assertRequiredTrustlines,
  MissingTrustlineError,
  simulateView,
  simulateContractCall,
  assertFaucetPayment,
  assertSubmittable,
  submitTx,
  classifySendFailure,
  describeResultCode,
  getInclusionFee,
  MAX_INCLUSION_FEE,
  TransactionExpiredError,
  StaleSequenceError,
  InsufficientFeeError,
  InsufficientXlmError,
  OnChainFailureError,
} from "./tx";
import type { StellarNetwork } from "./types";
import { isMigrationCooldownError } from "./keeper-tx";
import {
  CONTRACT_ADDRESSES,
  EURC_ISSUER,
  STELLAR_NETWORKS,
  USDC_ISSUER,
  VAULT_REGISTRY,
} from "@meridian/shared";

const { SUCCESS, FAILED, NOT_FOUND } = rpc.Api.GetTransactionStatus;

// A getFeeStats response whose Soroban inclusion fee p90 is `p90`.
function feeStats(p90: string): rpc.Api.GetFeeStatsResponse {
  const dist = {
    max: p90,
    min: "100",
    mode: "100",
    p10: "100",
    p20: "100",
    p30: "100",
    p40: "100",
    p50: "100",
    p60: "100",
    p70: "100",
    p80: "100",
    p90,
    p95: p90,
    p99: p90,
    transactionCount: "10",
    ledgerCount: 50,
  };
  return {
    sorobanInclusionFee: dist,
    inclusionFee: dist,
    latestLedger: 1,
  };
}

// A stand-in for a decoded transaction result: only the parts
// `describeResultCode` reads (the result code name and, for a failed contract
// call, the invoke-host-function result name).
function txResult(code: string, hostFunction?: string): xdr.TransactionResult {
  const named = (name: string) => ({ switch: () => ({ name }) });
  const operation = hostFunction
    ? {
        tr: () => ({
          ...named("invokeHostFunction"),
          invokeHostFunctionResult: () =>
            named(`invokeHostFunction${hostFunction}`),
        }),
      }
    : undefined;
  return {
    result: () => ({
      ...named(code),
      results: () => (operation ? [operation] : []),
    }),
  } as unknown as xdr.TransactionResult;
}

// A getTransaction stub that replays a fixed sequence of statuses, repeating the
// last one once exhausted, and counts how many times it was polled.
function fakeReader(statuses: rpc.Api.GetTransactionStatus[]) {
  let i = 0;
  const reader = {
    calls: 0,
    async getTransaction() {
      reader.calls += 1;
      const status = statuses[Math.min(i++, statuses.length - 1)];
      return { status, ledger: 42 } as rpc.Api.GetTransactionResponse;
    },
  };
  return reader;
}

// Sleep is a no-op in tests; `now` steps forward a fixed amount on every call so
// the timeout deadline is reached deterministically without real timers.
const noopSleep = async () => {};
function steppingClock(stepMs: number) {
  let t = 0;
  return () => (t += stepMs);
}

describe("simErrorMessage", () => {
  it("maps a known vault contract code instead of the terse first line", () => {
    const raw = "HostError: Error(Contract, #1)\n  at [0]: ...\n  at [1]: ...";
    expect(simErrorMessage(raw)).toBe(VAULT_CONTRACT_ERROR_MESSAGES[1]);
  });

  it("maps SlippageExceeded (#18) to an actionable message", () => {
    const raw = "Simulation failed: Error(Contract, #18)";
    expect(simErrorMessage(raw)).toBe(
      "Slippage tolerance exceeded. Adjust slippage and retry."
    );
  });

  it("maps MinAmountOutNotMet (#15) to actionable withdrawal guidance", () => {
    expect(simErrorMessage("HostError: Error(Contract, #15)")).toBe(
      "Withdrawal returned less USDC than your minimum. Adjust slippage and retry."
    );
  });

  it("maps a contract code split across lines", () => {
    const raw = "HostError: Error(Contract,\n #18)";
    expect(simErrorMessage(raw)).toBe(VAULT_CONTRACT_ERROR_MESSAGES[18]);
  });

  it("keeps the first line when the contract code is not in the vault catalog", () => {
    const raw = "HostError: Error(Contract, #99)\n  at [0]: ...";
    expect(simErrorMessage(raw)).toBe("HostError: Error(Contract, #99)");
  });

  it.each([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14])(
    "does not relabel ambiguous contract code #%i",
    (code) => {
      const raw = `HostError: Error(Contract, #${code})`;
      expect(simErrorMessage(raw)).toBe(raw);
    }
  );

  it("does not use a contract code buried under a different host error", () => {
    const raw =
      "HostError: Error(WasmVm, InvalidAction)\n" +
      "Event log:\n" +
      "topics:[error, Error(Contract, #18)]";
    expect(simErrorMessage(raw)).toBe(
      "HostError: Error(WasmVm, InvalidAction)"
    );
  });

  it("trims surrounding whitespace", () => {
    expect(simErrorMessage("  Error(WasmVm, InvalidAction)  ")).toBe(
      "Error(WasmVm, InvalidAction)"
    );
  });

  it("returns a fallback for empty or whitespace-only errors", () => {
    expect(simErrorMessage("")).toBe("Simulation failed (no detail)");
    expect(simErrorMessage("\n\n")).toBe("Simulation failed (no detail)");
  });

  it("surfaces a buried trustline diagnostic instead of the terse first line", () => {
    const raw =
      "HostError: Error(Contract, #13)\n\n" +
      "Event log (newest first):\n" +
      '   0: [Diagnostic Event] contract:CBQ..., topics:[error, Error(Contract, #13)], data:"escalating error to VM trap from failed host function call: call"\n' +
      '   1: [Diagnostic Event] contract:CBQ..., topics:[error, Error(Contract, #13)], data:["contract call failed", mint, [GAAA..., 100000000]]\n' +
      '   2: [Failed Diagnostic Event (not emitted)] contract:CBC..., topics:[error, Error(Contract, #13)], data:["trustline entry is missing for account", GAAA...]\n';
    expect(simErrorMessage(raw)).toBe("trustline entry is missing for account");
  });
});

// Discriminants from `ContractError` in packages/contracts/vault/src/errors.rs.
// Every variant the vault can return, so a new or renumbered error, or a change
// to what simErrorMessage surfaces for one, shows up as a snapshot diff.
const VAULT_CONTRACT_ERRORS: ReadonlyArray<readonly [string, number]> = [
  ["AlreadyInitialized", 1],
  ["NotInitialized", 2],
  ["DepositsPaused", 3],
  ["ZeroAmount", 4],
  ["DepositTooSmall", 5],
  ["NoSharesOutstanding", 6],
  ["InsufficientShares", 7],
  ["WithdrawalTooSmall", 8],
  ["Overflow", 9],
  ["AdapterSwapUnsafe", 10],
  ["SameAdapter", 11],
  ["MigrationValueDrift", 12],
  ["NoAdapterPosition", 13],
  ["InvalidSlippageBps", 14],
  ["MinAmountOutNotMet", 15],
  ["NoPendingAdmin", 16],
  ["AdapterReportedNoAssets", 17],
  ["SlippageExceeded", 18],
  ["MigrationNotInitialized", 19],
  ["MigrationCooldownNotMet", 20],
  ["MigrationStabilityDrift", 21],
  ["MigrationSnapshotAssetsInvalid", 22],
  ["AdapterCreditedNothing", 23],
  ["DivisionByZero", 24],
  ["DepositValueMismatch", 30],
  ["AdapterLiquidityInsufficient", 41],
];

// The shape of `sim.error` for a contract error: the HostError line, then the
// diagnostic event log the RPC appends. It carries no trustline diagnostic, so
// these exercise the contract-code path rather than the trustline one.
function contractSimError(code: number): string {
  return (
    `HostError: Error(Contract, #${code})\n\n` +
    "Event log (newest first):\n" +
    `   0: [Diagnostic Event] contract:CBQ..., topics:[error, Error(Contract, #${code})], data:"escalating error to VM trap from failed host function call: call"\n`
  );
}

describe("simErrorMessage snapshots", () => {
  it("surfaces the message users see for each vault ContractError", () => {
    const surfaced = Object.fromEntries(
      VAULT_CONTRACT_ERRORS.map(([name, code]) => [
        name,
        simErrorMessage(contractSimError(code)),
      ])
    );
    expect(surfaced).toMatchInlineSnapshot(`
      {
        "AdapterCreditedNothing": "The adapter did not credit any shares for this deposit.",
        "AdapterLiquidityInsufficient": "Insufficient liquidity in the underlying yield protocol for this withdrawal. Try a smaller amount or retry later.",
        "AdapterReportedNoAssets": "The adapter reported no assets while shares are still outstanding.",
        "AdapterSwapUnsafe": "HostError: Error(Contract, #10)",
        "AlreadyInitialized": "This contract is already initialized.",
        "DepositTooSmall": "HostError: Error(Contract, #5)",
        "DepositValueMismatch": "The adapter's credit for this deposit did not match the value it received.",
        "DepositsPaused": "HostError: Error(Contract, #3)",
        "DivisionByZero": "The vault hit a divide-by-zero in adapter accounting.",
        "InsufficientShares": "HostError: Error(Contract, #7)",
        "InvalidSlippageBps": "HostError: Error(Contract, #14)",
        "MigrationCooldownNotMet": "The migration cooldown has not elapsed yet.",
        "MigrationNotInitialized": "Start a migration before calling migrate.",
        "MigrationSnapshotAssetsInvalid": "The migration target reported an invalid asset balance.",
        "MigrationStabilityDrift": "The migration target's value moved outside the allowed slippage.",
        "MigrationValueDrift": "HostError: Error(Contract, #12)",
        "MinAmountOutNotMet": "Withdrawal returned less USDC than your minimum. Adjust slippage and retry.",
        "NoAdapterPosition": "HostError: Error(Contract, #13)",
        "NoPendingAdmin": "There is no pending admin transfer to accept.",
        "NoSharesOutstanding": "HostError: Error(Contract, #6)",
        "NotInitialized": "HostError: Error(Contract, #2)",
        "Overflow": "HostError: Error(Contract, #9)",
        "SameAdapter": "HostError: Error(Contract, #11)",
        "SlippageExceeded": "Slippage tolerance exceeded. Adjust slippage and retry.",
        "WithdrawalTooSmall": "HostError: Error(Contract, #8)",
        "ZeroAmount": "HostError: Error(Contract, #4)",
      }
    `);
  });

  it("surfaces non-contract host errors unchanged", () => {
    const tail =
      "\n\nEvent log (newest first):\n   0: [Diagnostic Event] ...\n";
    const surfaced = {
      budget: simErrorMessage(`HostError: Error(Budget, ExceededLimit)${tail}`),
      storage: simErrorMessage(
        `HostError: Error(Storage, MissingValue)${tail}`
      ),
      auth: simErrorMessage(`HostError: Error(Auth, InvalidAction)${tail}`),
    };
    expect(surfaced).toMatchInlineSnapshot(`
      {
        "auth": "HostError: Error(Auth, InvalidAction)",
        "budget": "HostError: Error(Budget, ExceededLimit)",
        "storage": "HostError: Error(Storage, MissingValue)",
      }
    `);
  });

  // The migration keeper treats a cooldown rejection as "retry next run" rather
  // than a failure, by matching the error it throws:
  // `Simulation failed: ${simErrorMessage(sim.error)}` (keeper-tx.ts). Since
  // simErrorMessage maps #20 to a sentence, the keeper recognises it through its
  // own copy of that sentence. The keeper's test builds the error by hand, so
  // the two copies could drift apart without it failing; this goes through the
  // real function.
  it("keeps the text the migration keeper matches for a cooldown rejection", () => {
    const cooldown = simErrorMessage(contractSimError(20));
    expect(cooldown).toBe(VAULT_CONTRACT_ERROR_MESSAGES[20]);
    expect(
      isMigrationCooldownError(new Error(`Simulation failed: ${cooldown}`))
    ).toBe(true);

    // A neighbouring migration error must not be read as a cooldown.
    const notStarted = simErrorMessage(contractSimError(19));
    expect(
      isMigrationCooldownError(new Error(`Simulation failed: ${notStarted}`))
    ).toBe(false);
  });
});

describe("prepareSorobanTx contract errors", () => {
  afterEach(() => vi.restoreAllMocks());

  it("returns the simulated contract result as stroops with the prepared fee", async () => {
    const caller = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
    vi.spyOn(rpc.Server.prototype, "getFeeStats").mockResolvedValue(
      feeStats("100")
    );
    vi.spyOn(rpc.Server.prototype, "getAccount").mockResolvedValue(
      new Account(caller, "0")
    );
    vi.spyOn(rpc.Server.prototype, "simulateTransaction").mockResolvedValue({
      id: "1",
      latestLedger: 1,
      minResourceFee: "500",
      events: [],
      transactionData: new SorobanDataBuilder().setResourceFee("500"),
      result: {
        auth: [],
        retval: nativeToScVal(12_345_678n, { type: "i128" }),
      },
      _parsed: true,
    });

    await expect(
      prepareSorobanTxWithResult(
        TESTNET,
        caller,
        new Contract(VAULT_REGISTRY.testnet.USDC!.vault).call("deposit")
      )
    ).resolves.toMatchObject({
      fee: "675",
      simulationResult: "12345678",
    });
  });

  it("returns the assembled transaction fee, including its inclusion fee", async () => {
    const caller = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
    const op = new Contract(VAULT_REGISTRY.testnet.USDC!.vault).call("deposit");
    const account = new Account(caller, "0");

    vi.spyOn(rpc.Server.prototype, "getFeeStats").mockResolvedValue(
      feeStats("100")
    );
    vi.spyOn(rpc.Server.prototype, "getAccount").mockResolvedValue(account);
    vi.spyOn(rpc.Server.prototype, "simulateTransaction").mockResolvedValue({
      id: "1",
      latestLedger: 1,
      minResourceFee: "500",
      events: [],
      transactionData: new SorobanDataBuilder().setResourceFee("500"),
      result: { auth: [], retval: xdr.ScVal.scvVoid() },
      _parsed: true,
    });

    await expect(prepareSorobanTx(TESTNET, caller, op)).resolves.toMatchObject({
      fee: "675",
    });
  });

  it.each([
    ["HostError: Error(Contract, #18)", true],
    ["HostError: Error(Contract, #15)", true],
    ["HostError: Error(Contract, #2)", false],
    ["HostError: Error(Contract, #10)", false],
    ["HostError: Error(Contract, #99)", false],
    ["HostError: Error(WasmVm, InvalidAction)\nError(Contract, #18)", false],
  ] as const)(
    "classifies %s and preserves the diagnostic",
    async (raw, known) => {
      const caller = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
      vi.spyOn(rpc.Server.prototype, "getFeeStats").mockResolvedValue(
        feeStats("100")
      );
      vi.spyOn(rpc.Server.prototype, "getAccount").mockResolvedValue(
        new Account(caller, "0")
      );
      vi.spyOn(rpc.Server.prototype, "simulateTransaction").mockResolvedValue({
        id: "1",
        latestLedger: 1,
        error: raw,
        events: [],
        _parsed: true,
      } as unknown as Awaited<
        ReturnType<typeof rpc.Server.prototype.simulateTransaction>
      >);
      const network: StellarNetwork = {
        network: "testnet",
        rpcUrl: "https://soroban-testnet.stellar.org",
        passphrase: "Test SDF Network ; September 2015",
      };
      const error = await prepareSorobanTx(
        network,
        caller,
        new Contract(VAULT_REGISTRY.testnet.USDC!.vault).call("deposit")
      ).catch((err: unknown) => err);

      expect(error).toBeInstanceOf(Error);
      expect(error instanceof ContractSimulationError).toBe(known);
      expect(error).toHaveProperty("cause", raw);
      expect(error).toHaveProperty(
        "message",
        `Simulation failed: ${simErrorMessage(raw)}`
      );
    }
  );
});

describe("simulateView RPC timeout", () => {
  afterEach(() => vi.restoreAllMocks());

  it("registers a 10 s deadline for each Soroban RPC call", async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");

    // The server mock resolves immediately so we don't need to wait for the
    // timeout — we only need to verify the deadline was registered.
    const server = {
      simulateTransaction: vi.fn(
        async () =>
          ({
            id: "1",
            events: [],
            minResourceFee: "100",
            results: [],
            transactionData: new (
              await import("@stellar/stellar-sdk")
            ).rpc.Server("https://soroban-testnet.stellar.org"),
          }) as unknown as Awaited<
            ReturnType<rpc.Server["simulateTransaction"]>
          >
      ),
    } as unknown as rpc.Server;

    try {
      await simulateView(
        server,
        "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
        "Test SDF Network ; September 2015",
        "method"
      );
    } catch {
      // The simulation result is not valid — only setTimeout registration matters.
    }

    const timeouts = setTimeoutSpy.mock.calls.map(([, ms]) => ms);
    expect(timeouts).toContain(10_000);
  });
});

describe("simulateView", () => {
  afterEach(() => vi.restoreAllMocks());

  const CONTRACT_ID =
    "CBK5RI4BCA7TLSD2S5Q5TH2LUQAT55GF34OBTWPFUKWZ5O6YXSQDAWOJ";
  const PASSPHRASE = "Test SDF Network ; September 2015";

  it("simulates a call to the given contract/method/args and decodes the result", async () => {
    const server = {
      simulateTransaction: vi.fn(async () => ({
        transactionData: {},
        result: { retval: nativeToScVal(42, { type: "i128" }) },
      })),
    } as unknown as rpc.Server;

    const arg = nativeToScVal(7, { type: "u32" });
    const result = await simulateView(
      server,
      CONTRACT_ID,
      PASSPHRASE,
      "get_total_assets",
      arg
    );

    expect(result).toBe(42n);
    expect(server.simulateTransaction).toHaveBeenCalledTimes(1);

    // Verify the operation actually built targets the right contract/method/args.
    const [builtTx] = vi.mocked(server.simulateTransaction).mock.calls[0]!;
    const invocation = builtTx
      .toEnvelope()
      .v1()
      .tx()
      .operations()[0]!
      .body()
      .invokeHostFunctionOp()
      .hostFunction()
      .invokeContract();
    const contractIdBytes = invocation
      .contractAddress()
      .contractId() as unknown as Uint8Array;
    expect(Buffer.from(contractIdBytes).toString("hex")).toBe(
      new Contract(CONTRACT_ID).address().toBuffer().toString("hex")
    );
    expect(invocation.functionName().toString()).toBe("get_total_assets");
    expect(invocation.args()).toEqual([arg]);
  });

  it("returns null when the simulation succeeds with no return value", async () => {
    const server = {
      simulateTransaction: vi.fn(async () => ({
        transactionData: {},
        result: undefined,
      })),
    } as unknown as rpc.Server;

    const result = await simulateView(
      server,
      CONTRACT_ID,
      PASSPHRASE,
      "no_return_method"
    );
    expect(result).toBeNull();
  });

  it("throws a sanitized message when simulation fails", async () => {
    const server = {
      simulateTransaction: vi.fn(async () => ({
        error: "HostError: Error(Contract, #1)\nEvent log ...",
      })),
    } as unknown as rpc.Server;

    await expect(
      simulateView(server, CONTRACT_ID, PASSPHRASE, "failing_method")
    ).rejects.toThrow(VAULT_CONTRACT_ERROR_MESSAGES[1]);
  });
});

describe("toStroops", () => {
  it("converts whole USDC amounts to 7-decimal stroops", () => {
    expect(toStroops("1")).toBe(10_000_000n);
    expect(toStroops("100")).toBe(1_000_000_000n);
    expect(toStroops("0")).toBe(0n);
  });

  it("converts fractional amounts", () => {
    expect(toStroops("1.5")).toBe(15_000_000n);
    expect(toStroops("123.45")).toBe(1_234_500_000n);
  });

  it("handles the smallest unit (1 stroop) and zero-padded fractions", () => {
    expect(toStroops("0.0000001")).toBe(1n);
    expect(toStroops("0.05")).toBe(500_000n);
  });

  it("truncates fractional precision beyond 7 decimals rather than rounding", () => {
    expect(toStroops("1.23456789")).toBe(12_345_678n);
  });

  it("treats a missing fractional part as zero", () => {
    expect(toStroops("42")).toBe(420_000_000n);
  });
});

const TESTNET: StellarNetwork = {
  network: "testnet",
  rpcUrl: "https://soroban-testnet.stellar.org",
  passphrase: "Test SDF Network ; September 2015",
};

// Pulled from the source of truth rather than hardcoded, so this fixture
// doesn't drift out of sync the next time the vault is redeployed, as
// happened with the previous hardcoded value in #514.
const USDC_ISSUER_TESTNET = USDC_ISSUER.testnet;

function makeBalance(
  code: string,
  issuer: string
): Horizon.HorizonApi.BalanceLine {
  return {
    asset_type: code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12",
    asset_code: code,
    asset_issuer: issuer,
    balance: "0.0000000",
    limit: "922337203685.4775807",
    buying_liabilities: "0.0000000",
    selling_liabilities: "0.0000000",
    is_authorized: true,
    is_authorized_to_maintain_liabilities: true,
    last_modified_ledger: 1,
    sponsor: undefined,
  } as unknown as Horizon.HorizonApi.BalanceLine;
}

describe("assertRequiredTrustlines", () => {
  afterEach(() => vi.restoreAllMocks());

  it("resolves when the USDC trustline is present", async () => {
    vi.spyOn(Horizon.Server.prototype, "loadAccount").mockResolvedValue({
      balances: [makeBalance("USDC", USDC_ISSUER_TESTNET!)],
    } as unknown as Awaited<ReturnType<Horizon.Server["loadAccount"]>>);

    await expect(
      assertRequiredTrustlines(
        "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
        TESTNET
      )
    ).resolves.toBeUndefined();
  });

  it("throws MissingTrustlineError when USDC trustline is absent", async () => {
    vi.spyOn(Horizon.Server.prototype, "loadAccount").mockResolvedValue({
      balances: [],
    } as unknown as Awaited<ReturnType<Horizon.Server["loadAccount"]>>);

    await expect(
      assertRequiredTrustlines(
        "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
        TESTNET
      )
    ).rejects.toBeInstanceOf(MissingTrustlineError);
  });

  it("treats a missing Horizon account as missing trustlines", async () => {
    const err = Object.assign(new Error("Not Found"), {
      response: { status: 404 },
    });
    vi.spyOn(Horizon.Server.prototype, "loadAccount").mockRejectedValue(err);

    await expect(
      assertRequiredTrustlines(
        "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
        TESTNET
      )
    ).rejects.toMatchObject({ missing: ["USDC"] });
  });
});

describe("buildAddTrustlineTx", () => {
  afterEach(() => vi.restoreAllMocks());

  it("throws when all required trustlines already exist", async () => {
    // mUSDC is a SEP-41 contract token post-#578 (MUSDC_ISSUER.testnet is
    // ""), so it has no classic trustline to check — only USDC is required.
    vi.spyOn(Horizon.Server.prototype, "loadAccount").mockResolvedValue({
      balances: [makeBalance("USDC", USDC_ISSUER_TESTNET!)],
    } as unknown as Awaited<ReturnType<Horizon.Server["loadAccount"]>>);

    await expect(
      buildAddTrustlineTx(
        "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
        TESTNET
      )
    ).rejects.toThrow("All required trustlines already exist");
  });
});

describe("getInclusionFee", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ["50", "100"], // below the network minimum -> floor
    ["100", "100"],
    ["2500", "2500"], // congestion -> the network's p90
    ["2500.4", "2501"],
    ["9999999", String(MAX_INCLUSION_FEE)], // spike -> ceiling
  ] as const)("prices p90 %s at %s stroops", async (p90, expected) => {
    vi.spyOn(rpc.Server.prototype, "getFeeStats").mockResolvedValue(
      feeStats(p90)
    );
    await expect(getInclusionFee(TESTNET)).resolves.toBe(expected);
  });

  it("falls back to the base fee when the statistics cannot be read", async () => {
    vi.spyOn(rpc.Server.prototype, "getFeeStats").mockRejectedValue(
      new Error("rpc down")
    );
    await expect(getInclusionFee(TESTNET)).resolves.toBe("100");
  });

  it("builds the transaction with the congested fee, not a fixed one", async () => {
    const caller = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
    vi.spyOn(rpc.Server.prototype, "getFeeStats").mockResolvedValue(
      feeStats("2500")
    );
    vi.spyOn(rpc.Server.prototype, "getAccount").mockResolvedValue(
      new Account(caller, "0")
    );
    vi.spyOn(rpc.Server.prototype, "simulateTransaction").mockResolvedValue({
      id: "1",
      latestLedger: 1,
      minResourceFee: "1000",
      events: [],
      transactionData: new SorobanDataBuilder().setResourceFee("1000"),
      result: { auth: [], retval: xdr.ScVal.scvVoid() },
      _parsed: true,
    });

    // 2500 inclusion + 1000 resource fee padded by 15%.
    await expect(
      prepareSorobanTx(
        TESTNET,
        caller,
        new Contract(VAULT_REGISTRY.testnet.USDC!.vault).call("deposit")
      )
    ).resolves.toMatchObject({ fee: "3650" });
  });
});

describe("classifySendFailure", () => {
  const rejected = (code: string, hostFunction?: string) =>
    ({
      status: "ERROR",
      hash: "h",
      latestLedger: 1,
      latestLedgerCloseTime: 1,
      errorResult: txResult(code, hostFunction),
    }) as unknown as rpc.Api.SendTransactionResponse;

  // result code -> error class -> API code
  it.each([
    ["txTooLate", TransactionExpiredError, "TX_EXPIRED"],
    ["txBadSeq", StaleSequenceError, "TX_STALE"],
    ["txInsufficientFee", InsufficientFeeError, "TX_FEE_TOO_LOW"],
    ["txInsufficientBalance", InsufficientXlmError, "TX_NO_XLM"],
    ["txBadAuth", OnChainFailureError, "TX_FAILED"],
  ] as const)("classifies %s", (code, Klass, apiCode) => {
    const err = classifySendFailure(rejected(code));
    expect(err).toBeInstanceOf(Klass);
    expect(err).toHaveProperty("code", apiCode);
    expect(err).toHaveProperty("resultCode", code);
    expect(err.message).not.toBe("Failed to submit transaction");
  });

  it("treats TRY_AGAIN_LATER as a fee problem and keeps the keeper phrase", () => {
    const err = classifySendFailure({
      status: "TRY_AGAIN_LATER",
      hash: "h",
      latestLedger: 1,
      latestLedgerCloseTime: 1,
    } as rpc.Api.SendTransactionResponse);
    expect(err).toBeInstanceOf(InsufficientFeeError);
    expect(err.message).toMatch(/try again/i);
  });

  it("keeps the phrase the keepers match for an insufficient fee", () => {
    expect(
      classifySendFailure(rejected("txInsufficientFee")).message.toLowerCase()
    ).toContain("txinsufficientfee");
  });

  it("reports the host function result for a failed contract call", () => {
    const err = classifySendFailure(rejected("txFailed", "Trapped"));
    expect(err).toBeInstanceOf(OnChainFailureError);
    expect(err).toHaveProperty("resultCode", "invokeHostFunctionTrapped");
  });

  it("falls back to unknown for a missing or malformed result", () => {
    expect(describeResultCode(undefined)).toBe("unknown");
    const err = classifySendFailure({
      status: "ERROR",
      hash: "h",
      latestLedger: 1,
      latestLedgerCloseTime: 1,
    } as rpc.Api.SendTransactionResponse);
    expect(err).toBeInstanceOf(OnChainFailureError);
    expect(err).toHaveProperty("resultCode", "unknown");
  });
});

describe("submitTx submit-time rejection", () => {
  afterEach(() => vi.restoreAllMocks());

  it("throws the typed error for a rejected submission", async () => {
    const source = new Account(
      "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
      "0"
    );
    const tx = new TransactionBuilder(source, {
      fee: "100",
      networkPassphrase: TESTNET.passphrase,
    })
      .addOperation(
        new Contract(VAULT_REGISTRY.testnet.USDC!.vault).call("deposit")
      )
      .setTimeout(30)
      .build();
    vi.spyOn(rpc.Server.prototype, "sendTransaction").mockResolvedValue({
      status: "ERROR",
      hash: "h",
      latestLedger: 1,
      latestLedgerCloseTime: 1,
      errorResult: txResult("txTooLate"),
    } as unknown as rpc.Api.SendTransactionResponse);

    await expect(submitTx(tx.toXDR(), TESTNET)).rejects.toBeInstanceOf(
      TransactionExpiredError
    );
  });
});

describe("waitForTransaction", () => {
  it("resolves once the transaction reaches SUCCESS", async () => {
    const reader = fakeReader([NOT_FOUND, NOT_FOUND, SUCCESS]);
    const res = await waitForTransaction(reader, "TXHASH", {
      sleep: noopSleep,
    });
    expect(res.status).toBe(SUCCESS);
    expect(res.ledger).toBe(42);
    expect(reader.calls).toBe(3);
  });

  it("polls only until the first final status, not beyond", async () => {
    const reader = fakeReader([SUCCESS]);
    await waitForTransaction(reader, "TXHASH", { sleep: noopSleep });
    expect(reader.calls).toBe(1);
  });

  it("throws when the transaction fails on-chain", async () => {
    const reader = fakeReader([NOT_FOUND, FAILED]);
    await expect(
      waitForTransaction(reader, "TXHASH", { sleep: noopSleep })
    ).rejects.toThrow(/failed on-chain/);
  });

  it("times out while the transaction stays NOT_FOUND", async () => {
    const reader = fakeReader([NOT_FOUND]);
    await expect(
      waitForTransaction(reader, "TXHASH", {
        sleep: noopSleep,
        now: steppingClock(5_000),
        timeoutMs: 10_000,
      })
    ).rejects.toMatchObject(new TransactionOutcomeUnknownError("TXHASH"));
  });
});

describe("assertFaucetPayment", () => {
  const USER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
  // Circle's mainnet USDC issuer: a validly-formed address that is not the
  // testnet USDC/mUSDC issuer.
  const UNKNOWN_ISSUER =
    "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

  function buildTx(op: xdr.Operation, source = USER) {
    const account = new Account(source, "0");
    return new TransactionBuilder(account, {
      fee: "100",
      networkPassphrase: TESTNET.passphrase,
    })
      .addOperation(op)
      .setTimeout(30)
      .build()
      .toXDR();
  }

  it("allows a payment crediting the caller in the known USDC asset", () => {
    const xdr = buildTx(
      Operation.payment({
        destination: USER,
        asset: new Asset("USDC", USDC_ISSUER_TESTNET),
        amount: "100",
      })
    );
    expect(() =>
      assertFaucetPayment(xdr, TESTNET.passphrase, "testnet", USER)
    ).not.toThrow();
  });

  it("allows a changeTrust to the known USDC or mUSDC issuer", () => {
    const xdr = buildTx(
      Operation.changeTrust({ asset: new Asset("USDC", USDC_ISSUER_TESTNET) })
    );
    expect(() =>
      assertFaucetPayment(xdr, TESTNET.passphrase, "testnet", USER)
    ).not.toThrow();
  });

  it("rejects a payment to an address other than the caller", () => {
    const attacker = "GDQNY3PBOJOKYZSRMK2S7LHHGWZIUISD4QORETLMXEWXBI7KFZZMKTL3";
    const xdr = buildTx(
      Operation.payment({
        destination: attacker,
        asset: new Asset("USDC", USDC_ISSUER_TESTNET),
        amount: "100",
      })
    );
    expect(() =>
      assertFaucetPayment(xdr, TESTNET.passphrase, "testnet", USER)
    ).toThrow(/unexpected address/);
  });

  it("rejects a payment in an unrecognised asset", () => {
    const xdr = buildTx(
      Operation.payment({
        destination: USER,
        asset: new Asset("USDC", UNKNOWN_ISSUER),
        amount: "100",
      })
    );
    expect(() =>
      assertFaucetPayment(xdr, TESTNET.passphrase, "testnet", USER)
    ).toThrow(/unrecognised asset/);
  });

  it("rejects a payment above the amount ceiling", () => {
    const xdr = buildTx(
      Operation.payment({
        destination: USER,
        asset: new Asset("USDC", USDC_ISSUER_TESTNET),
        amount: "1000000",
      })
    );
    expect(() =>
      assertFaucetPayment(xdr, TESTNET.passphrase, "testnet", USER)
    ).toThrow(/unexpectedly large amount/);
  });

  it("rejects a changeTrust to an unrecognised issuer", () => {
    const xdr = buildTx(
      Operation.changeTrust({ asset: new Asset("USDC", UNKNOWN_ISSUER) })
    );
    expect(() =>
      assertFaucetPayment(xdr, TESTNET.passphrase, "testnet", USER)
    ).toThrow(/unrecognised issuer/);
  });

  it("rejects a disallowed operation type", () => {
    const xdr = buildTx(Operation.setOptions({ homeDomain: "evil.example" }));
    expect(() =>
      assertFaucetPayment(xdr, TESTNET.passphrase, "testnet", USER)
    ).toThrow(/disallowed operation type/);
  });
});

describe("assertSubmittable", () => {
  const network: StellarNetwork = {
    network: "testnet",
    rpcUrl: "https://soroban-testnet.stellar.org",
    passphrase: "Test SDF Network ; September 2015",
  };

  const KNOWN_VAULT = VAULT_REGISTRY.testnet.USDC!.vault;
  // Circle's mainnet USDC SAC: a validly-formed contract ID that is not on the
  // testnet allowlist.
  const UNKNOWN_CONTRACT =
    "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";
  // Pulled from the source of truth rather than hardcoded, so this fixture
  // doesn't drift out of sync the next time the vault is redeployed, as
  // happened with the previous hardcoded value in #514.
  const USDC_ISSUER_TESTNET = USDC_ISSUER.testnet;
  // Circle's mainnet USDC issuer: a validly-formed address that is not on the
  // testnet allowlist.
  const UNKNOWN_ISSUER =
    "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
  const SOURCE = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

  function buildTx(
    op: ReturnType<typeof Operation.changeTrust> | ReturnType<Contract["call"]>
  ) {
    const account = new Account(SOURCE, "0");
    return new TransactionBuilder(account, {
      fee: "100",
      networkPassphrase: network.passphrase,
    })
      .addOperation(op)
      .setTimeout(30)
      .build();
  }

  it("allows a transaction invoking a known Meridian contract", () => {
    const contract = new Contract(KNOWN_VAULT);
    const tx = buildTx(contract.call("deposit"));
    expect(() => assertSubmittable(tx, network)).not.toThrow();
  });

  it("rejects a transaction invoking an unrecognised contract", () => {
    const contract = new Contract(UNKNOWN_CONTRACT);
    const tx = buildTx(contract.call("drain"));
    expect(() => assertSubmittable(tx, network)).toThrow(
      /unrecognised contract/
    );
  });

  it("allows a changeTrust to the known USDC issuer", () => {
    const tx = buildTx(
      Operation.changeTrust({ asset: new Asset("USDC", USDC_ISSUER_TESTNET) })
    );
    expect(() => assertSubmittable(tx, network)).not.toThrow();
  });

  it("rejects a changeTrust to mUSDC (SEP-41 contract token, no classic issuer)", () => {
    const tx = buildTx(
      Operation.changeTrust({ asset: new Asset("MUSDC", UNKNOWN_ISSUER) })
    );
    expect(() => assertSubmittable(tx, network)).toThrow(/unrecognised issuer/);
  });

  it("rejects a changeTrust to an unrecognised issuer", () => {
    const tx = buildTx(
      Operation.changeTrust({ asset: new Asset("USDC", UNKNOWN_ISSUER) })
    );
    expect(() => assertSubmittable(tx, network)).toThrow(/unrecognised issuer/);
  });

  it("rejects a transaction invoking the DeFindex factory contract", () => {
    // The factory deploys other contracts; allowlisting it would let
    // /tx/submit relay arbitrary invocations against it, no real deposit or
    // withdraw flow ever calls it (see #482).
    const contract = new Contract(CONTRACT_ADDRESSES.testnet.defindex.factory);
    const tx = buildTx(contract.call("deploy"));
    expect(() => assertSubmittable(tx, network)).toThrow(
      /unrecognised contract/
    );
  });

  it("rejects a disallowed operation type", () => {
    const tx = buildTx(
      Operation.payment({
        destination: SOURCE,
        asset: Asset.native(),
        amount: "1",
      })
    );
    expect(() => assertSubmittable(tx, network)).toThrow(
      /disallowed operation type/
    );
  });

  it("allows a fake EURC vault added to VAULT_REGISTRY", () => {
    const fakeEurcVault = UNKNOWN_CONTRACT;
    const contract = new Contract(fakeEurcVault);
    const tx = buildTx(contract.call("deposit"));

    expect(() => assertSubmittable(tx, network)).toThrow(
      /unrecognised contract/
    );

    VAULT_REGISTRY.testnet.EURC = {
      vault: fakeEurcVault,
      shareToken: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
    };
    try {
      expect(() => assertSubmittable(tx, network)).not.toThrow();
    } finally {
      delete VAULT_REGISTRY.testnet.EURC;
    }
  });
});

describe("CONTRACT_ADDRESSES.assets SAC derivation", () => {
  it.each(["testnet", "mainnet"] as const)(
    "derives USDC and EURC Stellar Asset Contracts from issuers on %s",
    (net) => {
      const passphrase = STELLAR_NETWORKS[net].passphrase;
      const derivedUsdc = new Asset("USDC", USDC_ISSUER[net]!).contractId(
        passphrase
      );
      const derivedEurc = new Asset("EURC", EURC_ISSUER[net]!).contractId(
        passphrase
      );

      expect(derivedUsdc).toBe(CONTRACT_ADDRESSES[net].assets.usdc);
      expect(derivedEurc).toBe(CONTRACT_ADDRESSES[net].assets.eurc);
    }
  );
});

describe("simulateContractCall", () => {
  afterEach(() => vi.restoreAllMocks());

  const server = new rpc.Server("https://soroban-testnet.stellar.org");
  const VAULT = VAULT_REGISTRY.testnet.USDC!.vault;
  const PASSPHRASE = "Test SDF Network ; September 2015";

  function success(events: xdr.DiagnosticEvent[]) {
    return {
      id: "1",
      latestLedger: 1,
      minResourceFee: "500",
      events,
      transactionData: new SorobanDataBuilder().setResourceFee("500"),
      result: {
        auth: [],
        retval: nativeToScVal(50_000_000n, { type: "i128" }),
      },
      _parsed: true,
    };
  }

  it("returns the decoded value together with the simulation events", async () => {
    const events = [{} as xdr.DiagnosticEvent];
    vi.spyOn(rpc.Server.prototype, "simulateTransaction").mockResolvedValue(
      success(events)
    );

    await expect(
      simulateContractCall(server, VAULT, PASSPHRASE, "withdraw_assets")
    ).resolves.toEqual({ value: 50_000_000n, events });
  });

  it("throws ContractSimulationError for a recognized vault rejection", async () => {
    vi.spyOn(rpc.Server.prototype, "simulateTransaction").mockResolvedValue({
      id: "1",
      latestLedger: 1,
      events: [],
      error: "HostError: Error(Contract, #41)\nEvent log",
      _parsed: true,
    });

    await expect(
      simulateContractCall(server, VAULT, PASSPHRASE, "withdraw_assets")
    ).rejects.toMatchObject({ name: "ContractSimulationError", code: 41 });
  });

  it("keeps an unrecognized contract code in the error message", async () => {
    vi.spyOn(rpc.Server.prototype, "simulateTransaction").mockResolvedValue({
      id: "1",
      latestLedger: 1,
      events: [],
      error: "HostError: Error(Contract, #31)\nEvent log",
      _parsed: true,
    });

    await expect(
      simulateContractCall(server, VAULT, PASSPHRASE, "withdraw_assets")
    ).rejects.toThrow(/Error\(Contract, #31\)/);
  });
});
