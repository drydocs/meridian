import { describe, expect, it, vi } from "vitest";
import {
  Account,
  Keypair,
  SorobanDataBuilder,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import { createInMemoryKeeperStateStore } from "./keeper-state";
import {
  createInMemoryPositionSnapshotStore,
  trackedUsersKey,
} from "./position-snapshots";
import {
  DEFAULT_TTL_NEAR_EXPIRY_LEDGERS,
  TTL_MAX_HOLDERS_PER_RUN,
  discoverTtlVaultTargets,
  isTtlKeeperConfigured,
  loadTtlKeeperConfig,
  runTtlKeeper,
  type TtlKeeperConfig,
  type TtlKeeperRpcServer,
} from "./ttl-keeper";
import { buildDepositTx, buildWithdrawTx } from "./orchestration";
import * as internalModule from "./internal";
import type { StellarNetwork } from "./types";

const TEST_NETWORK: StellarNetwork = {
  network: "testnet",
  rpcUrl: "https://soroban-testnet.stellar.org",
  passphrase: "Test SDF Network ; September 2015",
};

const SIGNER = Keypair.random();
const VAULT_CONTRACT_ID =
  "CBOE7JPROCMUKQ4NJWPKCLBBQGHLTGV4X3463DHK4D7KX6KWXGZETAJL";

function makeConfig(overrides: Partial<TtlKeeperConfig> = {}): TtlKeeperConfig {
  return {
    network: TEST_NETWORK,
    secretKey: SIGNER.secret(),
    maxAttempts: 2,
    baseDelayMs: 1,
    rpcTimeoutMs: 5_000,
    submissionTtlMs: 360_000,
    maxHoldersPerRun: TTL_MAX_HOLDERS_PER_RUN,
    nearExpiryThresholdLedgers: DEFAULT_TTL_NEAR_EXPIRY_LEDGERS,
    ...overrides,
  };
}

function makeSilentLogger() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function makeRestoreSim() {
  return {
    id: "sim-restore",
    latestLedger: 1000,
    events: [],
    minResourceFee: "500",
    transactionData: new SorobanDataBuilder().setResourceFee("500"),
    restorePreamble: {
      minResourceFee: "2500",
      transactionData: new SorobanDataBuilder().setResourceFee("2500"),
    },
    result: {
      auth: [],
      retval: nativeToScVal(100n, { type: "i128" }),
    },
    _parsed: true,
  };
}

function makeSuccessSim(retval: xdr.ScVal = xdr.ScVal.scvVoid()) {
  return {
    id: "sim-ok",
    latestLedger: 1000,
    events: [],
    minResourceFee: "500",
    transactionData: new SorobanDataBuilder().setResourceFee("500"),
    result: {
      auth: [],
      retval,
    },
    _parsed: true,
  };
}

describe("runTtlKeeper", () => {
  it("submits RestoreFootprint first and then extend_position_ttl when simulation returns restorePreamble", async () => {
    const holder = Keypair.random().publicKey();
    const snapshotStore = createInMemoryPositionSnapshotStore();
    await snapshotStore.track(trackedUsersKey("testnet"), holder, 1000);

    const submittedOps: string[] = [];
    let seq = 100;
    let holderSimCount = 0;

    const server: TtlKeeperRpcServer = {
      getAccount: vi.fn(async (pub: string) => new Account(pub, String(seq++))),
      simulateTransaction: vi.fn(async (tx: unknown) => {
        const built = tx as ReturnType<TransactionBuilder["build"]>;
        const op = built.operations[0] as {
          type: string;
          func?: { invokeContract?: () => { args: () => xdr.ScVal[] } };
        };
        if (op.type === "invokeHostFunction") {
          // Probe simulation (call 1) and submit simulation (call 2) for holder
          // both return restorePreamble until restore is sent.
          if (submittedOps.includes("restoreFootprint")) {
            return makeSuccessSim() as unknown as rpc.Api.SimulateTransactionResponse;
          }
          holderSimCount += 1;
          if (holderSimCount <= 2) {
            return makeRestoreSim() as unknown as rpc.Api.SimulateTransactionResponse;
          }
        }
        return makeSuccessSim() as unknown as rpc.Api.SimulateTransactionResponse;
      }),
      sendTransaction: vi.fn(async (tx: unknown) => {
        const built = tx as ReturnType<TransactionBuilder["build"]>;
        const opType = built.operations[0]?.type ?? "unknown";
        submittedOps.push(opType);
        return {
          status: "PENDING",
          hash: `hash-${opType}-${submittedOps.length}`,
          latestLedger: 1000,
          latestLedgerCloseTime: 1700000000,
        } as unknown as rpc.Api.SendTransactionResponse;
      }),
      getTransaction: vi.fn(async () => ({
        status: rpc.Api.GetTransactionStatus.SUCCESS,
        ledger: 1005,
      })) as unknown as TtlKeeperRpcServer["getTransaction"],
    };

    const result = await runTtlKeeper(makeConfig(), {
      server,
      snapshotStore,
      stateStore: createInMemoryKeeperStateStore(),
      logger: makeSilentLogger(),
      targets: [
        { vaultId: "meridian-usdc", vaultContractId: VAULT_CONTRACT_ID },
      ],
    });

    expect(result.failures).toEqual([]);
    // First submission must be restoreFootprint, followed by extend_position_ttl
    // for the holder, and then extend_position_ttl for the vault instance.
    expect(submittedOps[0]).toBe("restoreFootprint");
    expect(submittedOps[1]).toBe("invokeHostFunction");
    expect(submittedOps[2]).toBe("invokeHostFunction");
    const holderExt = result.extended.find((e) => e.kind === "holder");
    expect(holderExt).toMatchObject({
      address: holder,
      restored: true,
    });
    expect(result.extended.find((e) => e.kind === "instance")).toMatchObject({
      address: SIGNER.publicKey(),
    });
  });

  it("skips a holder whose entries are not near expiry while still bumping the vault instance", async () => {
    const holder = Keypair.random().publicKey();
    const snapshotStore = createInMemoryPositionSnapshotStore();
    await snapshotStore.track(trackedUsersKey("testnet"), holder, 1000);

    const submitOperation = vi.fn(async () => ({
      hash: "instance-hash",
      ledger: 2000,
    }));

    const server: TtlKeeperRpcServer = {
      getAccount: vi.fn(async (pub: string) => new Account(pub, "10")),
      simulateTransaction: vi.fn(
        async () =>
          makeSuccessSim() as unknown as rpc.Api.SimulateTransactionResponse
      ),
      sendTransaction: vi.fn(),
      getTransaction: vi.fn(),
    };

    const result = await runTtlKeeper(makeConfig(), {
      server,
      snapshotStore,
      stateStore: createInMemoryKeeperStateStore(),
      logger: makeSilentLogger(),
      targets: [
        { vaultId: "meridian-usdc", vaultContractId: VAULT_CONTRACT_ID },
      ],
      isNearExpiry: vi.fn(async () => false),
      submitOperation,
    });

    expect(result.failures).toEqual([]);
    expect(result.skipped).toEqual([
      {
        vaultId: "meridian-usdc",
        vaultContractId: VAULT_CONTRACT_ID,
        address: holder,
        kind: "holder",
        reason: "not_near_expiry",
      },
    ]);
    // Only the vault instance bump should have been submitted.
    expect(submitOperation).toHaveBeenCalledTimes(1);
    expect(result.extended).toHaveLength(1);
    expect(result.extended[0]?.kind).toBe("instance");
  });

  it("caps each run at 25 holders and rotates through the tracked set across runs", async () => {
    const snapshotStore = createInMemoryPositionSnapshotStore();
    const key = trackedUsersKey("testnet");
    const allHolders = Array.from({ length: 30 }, () =>
      Keypair.random().publicKey()
    );
    for (let i = 0; i < allHolders.length; i += 1) {
      await snapshotStore.track(key, allHolders[i]!, 1000 + i);
    }

    const server: TtlKeeperRpcServer = {
      getAccount: vi.fn(async (pub: string) => new Account(pub, "10")),
      simulateTransaction: vi.fn(
        async () =>
          makeSuccessSim() as unknown as rpc.Api.SimulateTransactionResponse
      ),
      sendTransaction: vi.fn(),
      getTransaction: vi.fn(),
    };

    let clock = 10_000;
    const submitOperation = vi.fn(async () => ({ hash: "h", ledger: 1 }));
    const run1 = await runTtlKeeper(makeConfig({ maxHoldersPerRun: 50 }), {
      server,
      snapshotStore,
      stateStore: createInMemoryKeeperStateStore(),
      logger: makeSilentLogger(),
      targets: [
        { vaultId: "meridian-usdc", vaultContractId: VAULT_CONTRACT_ID },
      ],
      isNearExpiry: vi.fn(async () => false),
      submitOperation,
      now: () => (clock += 1),
    });

    expect(run1.holdersConsidered).toBe(25);
    expect(run1.skipped.map((s) => s.address)).toEqual(allHolders.slice(0, 25));

    // Next run should start with the remaining 5 unvisited holders first.
    const run2 = await runTtlKeeper(makeConfig({ maxHoldersPerRun: 5 }), {
      server,
      snapshotStore,
      stateStore: createInMemoryKeeperStateStore(),
      logger: makeSilentLogger(),
      targets: [
        { vaultId: "meridian-usdc", vaultContractId: VAULT_CONTRACT_ID },
      ],
      isNearExpiry: vi.fn(async () => false),
      submitOperation,
      now: () => (clock += 1),
    });

    expect(run2.holdersConsidered).toBe(5);
    expect(run2.skipped.map((s) => s.address)).toEqual(
      allHolders.slice(25, 30)
    );
  });
});

describe("deposit and withdraw builders with restorePreamble", () => {
  it("submits a RestoreFootprint transaction first for both buildDepositTx and buildWithdrawTx", async () => {
    const wallet = Keypair.random().publicKey();

    for (const kind of ["deposit", "withdraw"] as const) {
      const submittedRestores: string[] = [];
      let restored = false;

      const fakeServer = {
        getAccount: vi.fn(
          async (pub: string) => new Account(pub, restored ? "2" : "1")
        ),
        simulateTransaction: vi.fn(async () => {
          if (!restored) {
            return makeRestoreSim();
          }
          return makeSuccessSim(nativeToScVal(500_000_000n, { type: "i128" }));
        }),
      };

      const spy = vi
        .spyOn(internalModule, "getRpcServer")
        .mockReturnValue(fakeServer as unknown as rpc.Server);

      try {
        const submitRestore = vi.fn(async (restoreXdr: string) => {
          const parsed = TransactionBuilder.fromXDR(
            restoreXdr,
            TEST_NETWORK.passphrase
          );
          expect(parsed.operations[0]?.type).toBe("restoreFootprint");
          submittedRestores.push(restoreXdr);
          restored = true;
        });

        const built =
          kind === "deposit"
            ? await buildDepositTx(
                "meridian-usdc",
                wallet,
                "50",
                TEST_NETWORK,
                "0",
                {
                  submitRestore,
                }
              )
            : await buildWithdrawTx(
                "meridian-usdc",
                wallet,
                "50",
                TEST_NETWORK,
                "0",
                { submitRestore }
              );

        expect(submitRestore).toHaveBeenCalledTimes(1);
        expect(submittedRestores).toHaveLength(1);
        expect(built.simulationResult).toBe("500000000");

        const finalTx = TransactionBuilder.fromXDR(
          built.xdr,
          TEST_NETWORK.passphrase
        );
        expect(finalTx.operations[0]?.type).toBe("invokeHostFunction");
      } finally {
        spy.mockRestore();
      }
    }
  });
});

describe("ttl keeper configuration", () => {
  it("is configured by either signer variable and ignores blank values", () => {
    expect(isTtlKeeperConfigured({ MERIDIAN_KEEPER_SECRET_KEY: "S1" })).toBe(
      true
    );
    expect(isTtlKeeperConfigured({ KEEPER_SECRET_KEY: "S2" })).toBe(true);
    expect(isTtlKeeperConfigured({ KEEPER_SECRET_KEY: "   " })).toBe(false);
    expect(isTtlKeeperConfigured({})).toBe(false);
  });

  it("requires a signing key", () => {
    expect(() => loadTtlKeeperConfig({})).toThrow(/KEEPER_SECRET_KEY/);
  });

  it("falls back to KEEPER_SECRET_KEY and the documented defaults", () => {
    const config = loadTtlKeeperConfig({ KEEPER_SECRET_KEY: " S2 " });
    expect(config.secretKey).toBe("S2");
    expect(config.maxHoldersPerRun).toBe(TTL_MAX_HOLDERS_PER_RUN);
    expect(config.nearExpiryThresholdLedgers).toBe(
      DEFAULT_TTL_NEAR_EXPIRY_LEDGERS
    );
  });

  it("clamps the holder cap and reads the near-expiry override", () => {
    const config = loadTtlKeeperConfig({
      MERIDIAN_KEEPER_SECRET_KEY: "S1",
      MERIDIAN_TTL_KEEPER_MAX_HOLDERS: "500",
      MERIDIAN_TTL_KEEPER_NEAR_EXPIRY_LEDGERS: "9000",
    });
    expect(config.maxHoldersPerRun).toBe(TTL_MAX_HOLDERS_PER_RUN);
    expect(config.nearExpiryThresholdLedgers).toBe(9000);
  });

  it("rejects a non-positive holder cap", () => {
    expect(() =>
      loadTtlKeeperConfig({
        MERIDIAN_KEEPER_SECRET_KEY: "S1",
        MERIDIAN_TTL_KEEPER_MAX_HOLDERS: "0",
      })
    ).toThrow(/MERIDIAN_TTL_KEEPER_MAX_HOLDERS/);
  });

  it("discovers only Meridian vaults on the requested network", () => {
    const testnet = discoverTtlVaultTargets({
      network: "testnet",
    } as StellarNetwork);
    expect(testnet.length).toBeGreaterThan(0);
    for (const target of testnet) {
      expect(target.vaultContractId).toMatch(/^C/);
    }
    const mainnet = discoverTtlVaultTargets({
      network: "mainnet",
    } as StellarNetwork);
    expect(Array.isArray(mainnet)).toBe(true);
  });
});

describe("ttl keeper holder checks", () => {
  const holderTarget = [
    { vaultId: "meridian-usdc", vaultContractId: VAULT_CONTRACT_ID },
  ];

  async function holderStore(holder: string) {
    const snapshotStore = createInMemoryPositionSnapshotStore();
    await snapshotStore.track(trackedUsersKey("testnet"), holder, 1000);
    return snapshotStore;
  }

  it("records a holder simulation error as a failure and still bumps the instance", async () => {
    const holder = Keypair.random().publicKey();
    const submitOperation = vi.fn(async () => ({
      hash: "instance-hash",
      ledger: 2000,
    }));
    const server: TtlKeeperRpcServer = {
      getAccount: vi.fn(async (pub: string) => new Account(pub, "10")),
      simulateTransaction: vi.fn(
        async () =>
          ({
            error: "HostError: boom",
            latestLedger: 1000,
          }) as unknown as rpc.Api.SimulateTransactionResponse
      ),
      sendTransaction: vi.fn(),
      getTransaction: vi.fn(),
    };

    const result = await runTtlKeeper(makeConfig(), {
      server,
      snapshotStore: await holderStore(holder),
      stateStore: createInMemoryKeeperStateStore(),
      logger: makeSilentLogger(),
      targets: holderTarget,
      submitOperation,
    });

    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]?.address).toBe(holder);
    expect(result.failures[0]?.kind).toBe("holder");
    expect(result.extended.map((entry) => entry.kind)).toEqual(["instance"]);
  });

  it("assumes a holder needs extension when no ledger lookup is available", async () => {
    const holder = Keypair.random().publicKey();
    const submitOperation = vi.fn(async () => ({
      hash: "holder-hash",
      ledger: 2000,
    }));
    const server: TtlKeeperRpcServer = {
      getAccount: vi.fn(async (pub: string) => new Account(pub, "10")),
      simulateTransaction: vi.fn(
        async () =>
          makeSuccessSim() as unknown as rpc.Api.SimulateTransactionResponse
      ),
      sendTransaction: vi.fn(),
      getTransaction: vi.fn(),
    };

    const result = await runTtlKeeper(makeConfig(), {
      server,
      snapshotStore: await holderStore(holder),
      stateStore: createInMemoryKeeperStateStore(),
      logger: makeSilentLogger(),
      targets: holderTarget,
      submitOperation,
    });

    expect(result.failures).toEqual([]);
    expect(result.extended.map((entry) => entry.kind)).toEqual([
      "holder",
      "instance",
    ]);
  });

  it("skips a holder with no footprint entries to inspect", async () => {
    const holder = Keypair.random().publicKey();
    const submitOperation = vi.fn(async () => ({
      hash: "instance-hash",
      ledger: 2000,
    }));
    const server: TtlKeeperRpcServer = {
      getAccount: vi.fn(async (pub: string) => new Account(pub, "10")),
      simulateTransaction: vi.fn(
        async () =>
          makeSuccessSim() as unknown as rpc.Api.SimulateTransactionResponse
      ),
      sendTransaction: vi.fn(),
      getTransaction: vi.fn(),
      getLedgerEntries: vi.fn(async () => ({
        entries: [],
        latestLedger: 1000,
      })),
    } as TtlKeeperRpcServer;

    const result = await runTtlKeeper(makeConfig(), {
      server,
      snapshotStore: await holderStore(holder),
      stateStore: createInMemoryKeeperStateStore(),
      logger: makeSilentLogger(),
      targets: holderTarget,
      submitOperation,
    });

    expect(result.skipped).toEqual([
      expect.objectContaining({ address: holder, reason: "not_near_expiry" }),
    ]);
  });
});

describe("ttl keeper failure bookkeeping", () => {
  it("keeps the run result when rotating a visited holder fails", async () => {
    const holder = Keypair.random().publicKey();
    const snapshotStore = createInMemoryPositionSnapshotStore();
    await snapshotStore.track(trackedUsersKey("testnet"), holder, 1000);
    snapshotStore.track = async () => {
      throw new Error("store unavailable");
    };
    const logger = makeSilentLogger();
    const server: TtlKeeperRpcServer = {
      getAccount: vi.fn(async (pub: string) => new Account(pub, "10")),
      simulateTransaction: vi.fn(
        async () =>
          makeSuccessSim() as unknown as rpc.Api.SimulateTransactionResponse
      ),
      sendTransaction: vi.fn(),
      getTransaction: vi.fn(),
    };

    const result = await runTtlKeeper(makeConfig(), {
      server,
      snapshotStore,
      stateStore: createInMemoryKeeperStateStore(),
      logger,
      targets: [
        { vaultId: "meridian-usdc", vaultContractId: VAULT_CONTRACT_ID },
      ],
      isNearExpiry: vi.fn(async () => true),
      submitOperation: vi.fn(async () => ({ hash: "h", ledger: 2000 })),
    });

    expect(result.failures).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(
      "[ttl-keeper] could not rotate tracked holder",
      expect.objectContaining({ holder, error: "store unavailable" })
    );
  });

  it("reports the attempt count carried by a failed submission", async () => {
    const holder = Keypair.random().publicKey();
    const snapshotStore = createInMemoryPositionSnapshotStore();
    await snapshotStore.track(trackedUsersKey("testnet"), holder, 1000);
    const server: TtlKeeperRpcServer = {
      getAccount: vi.fn(async (pub: string) => new Account(pub, "10")),
      simulateTransaction: vi.fn(
        async () =>
          makeSuccessSim() as unknown as rpc.Api.SimulateTransactionResponse
      ),
      sendTransaction: vi.fn(),
      getTransaction: vi.fn(),
    };
    const submitOperation = vi.fn(async () => {
      throw new Error("try again later");
    });

    const result = await runTtlKeeper(makeConfig(), {
      server,
      snapshotStore,
      stateStore: createInMemoryKeeperStateStore(),
      logger: makeSilentLogger(),
      targets: [
        { vaultId: "meridian-usdc", vaultContractId: VAULT_CONTRACT_ID },
      ],
      isNearExpiry: vi.fn(async () => true),
      submitOperation: submitOperation as never,
    });

    expect(result.failures.length).toBeGreaterThan(0);
    expect(result.failures[0]).toEqual(
      expect.objectContaining({ stage: "submit", attempts: 2 })
    );
  });
});

describe("restore preamble without an inline restore", () => {
  it("returns the RestoreFootprint transaction for the caller to submit", async () => {
    const wallet = Keypair.random().publicKey();
    const fakeServer = {
      getAccount: vi.fn(async (pub: string) => new Account(pub, "1")),
      simulateTransaction: vi.fn(async () => makeRestoreSim()),
    };
    const spy = vi
      .spyOn(internalModule, "getRpcServer")
      .mockReturnValue(fakeServer as unknown as rpc.Server);
    try {
      const built = await buildDepositTx(
        "meridian-usdc",
        wallet,
        "50",
        TEST_NETWORK,
        "0"
      );
      expect(built.restoreRequired).toBe(true);
      expect(built.restoreXdr).toBe(built.xdr);
      const restoreTx = TransactionBuilder.fromXDR(
        built.xdr,
        TEST_NETWORK.passphrase
      );
      expect(restoreTx.operations[0]?.type).toBe("restoreFootprint");
    } finally {
      spy.mockRestore();
    }
  });

  it("rejects when the re-simulation after the restore fails", async () => {
    const wallet = Keypair.random().publicKey();
    let simulations = 0;
    const fakeServer = {
      getAccount: vi.fn(async (pub: string) => new Account(pub, "1")),
      simulateTransaction: vi.fn(async () => {
        simulations += 1;
        if (simulations === 1) return makeRestoreSim();
        return { error: "HostError: contract trapped", latestLedger: 1000 };
      }),
    };
    const spy = vi
      .spyOn(internalModule, "getRpcServer")
      .mockReturnValue(fakeServer as unknown as rpc.Server);
    try {
      await expect(
        buildDepositTx("meridian-usdc", wallet, "50", TEST_NETWORK, "0", {
          submitRestore: vi.fn(async () => undefined),
        })
      ).rejects.toThrow(/contract trapped/);
    } finally {
      spy.mockRestore();
    }
  });
});
