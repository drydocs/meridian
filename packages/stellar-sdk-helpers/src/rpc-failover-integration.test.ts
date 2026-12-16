import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { rpc } from "@stellar/stellar-sdk";
import * as internal from "./internal";
import {
  clearRpcHealthState,
  createPooledRpcServer,
  readServer,
  setRpcLogger,
  type RpcLogEntry,
} from "./rpc-pool";
import { getLatestLedgerSequence } from "./orchestration";
import { fetchVaultAdmin } from "./coordinator";
import { discoverLiveAdapters } from "./accrual-keeper";
import { checkSorobanRpcHealth } from "./health-checks";
import type { StellarNetwork } from "./types";

const PRIMARY = "https://rpc-primary.example/v1?key=secret";
const SECONDARY = "https://rpc-secondary.example/v2";

const MULTI_NETWORK: StellarNetwork = {
  network: "testnet",
  rpcUrl: PRIMARY,
  rpcUrls: [PRIMARY, SECONDARY],
  passphrase: "Test SDF Network ; September 2015",
};

describe("RPC read failover integration & guard", () => {
  const logs: RpcLogEntry[] = [];

  beforeEach(() => {
    logs.length = 0;
    clearRpcHealthState();
    internal.clearRpcServerCache();
    setRpcLogger((entry) => logs.push(entry));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setRpcLogger(undefined);
    clearRpcHealthState();
    internal.clearRpcServerCache();
  });

  it("guard: no non-test file in src/ other than rpc-pool.ts and internal.ts calls getRpcServer", () => {
    const srcDir = __dirname;
    const allowed = new Set(["rpc-pool.ts", "internal.ts"]);
    const offenders: string[] = [];

    for (const entry of readdirSync(srcDir)) {
      if (!entry.endsWith(".ts") || entry.endsWith(".test.ts")) continue;
      if (allowed.has(entry)) continue;
      const content = readFileSync(join(srcDir, entry), "utf8");
      if (/\bgetRpcServer\s*\(/.test(content)) {
        offenders.push(entry);
      }
    }

    expect(offenders).toEqual([]);
  });

  it("orchestration: getLatestLedgerSequence fails over when primary is down", async () => {
    const spy = vi.spyOn(internal, "getRpcServer").mockImplementation((url) => {
      if (url === PRIMARY) {
        return {
          getLatestLedger: vi
            .fn()
            .mockRejectedValue(new Error("503 Service Unavailable")),
        } as unknown as rpc.Server;
      }
      return {
        getLatestLedger: vi.fn().mockResolvedValue({ sequence: 42_000 }),
      } as unknown as rpc.Server;
    });

    const seq = await getLatestLedgerSequence(MULTI_NETWORK);
    expect(seq).toBe(42_000);
    expect(spy).toHaveBeenCalledWith(PRIMARY, expect.any(Number));
    expect(spy).toHaveBeenCalledWith(SECONDARY, expect.any(Number));
    expect(logs.some((l) => l.event === "rpc_read" && l.ok)).toBe(true);
  });

  it("coordinator: fetchVaultAdmin fails over when primary is down", async () => {
    const adminAddress =
      "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
    const { Address } = await import("@stellar/stellar-sdk");
    const retval = Address.fromString(adminAddress).toScVal();

    vi.spyOn(internal, "getRpcServer").mockImplementation((url) => {
      if (url === PRIMARY) {
        return {
          simulateTransaction: vi
            .fn()
            .mockRejectedValue(new Error("ECONNREFUSED")),
        } as unknown as rpc.Server;
      }
      return {
        simulateTransaction: vi.fn().mockResolvedValue({
          id: "1",
          latestLedger: 100,
          result: { retval, auth: [] },
          events: [],
          cost: { cpuInsns: "0", memBytes: "0" },
          transactionData: {} as never,
          minResourceFee: "0",
        }),
      } as unknown as rpc.Server;
    });

    const admin = await fetchVaultAdmin({
      contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
      network: MULTI_NETWORK,
    });
    expect(admin).toBe(adminAddress);
  });

  it("keeper: discoverLiveAdapters fails over when primary is down", async () => {
    const adapterId =
      "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
    const { nativeToScVal } = await import("@stellar/stellar-sdk");
    const makeSim = (val: string) => ({
      id: "1",
      latestLedger: 100,
      result: { retval: nativeToScVal(val), auth: [] },
      events: [],
      cost: { cpuInsns: "0", memBytes: "0" },
      transactionData: {} as never,
      minResourceFee: "0",
    });

    const secondarySim = vi
      .fn()
      .mockResolvedValueOnce(makeSim(adapterId))
      .mockResolvedValueOnce(makeSim("blend"));

    vi.spyOn(internal, "getRpcServer").mockImplementation((url) => {
      if (url === PRIMARY) {
        return {
          simulateTransaction: vi
            .fn()
            .mockRejectedValue(new Error("502 Bad Gateway")),
        } as unknown as rpc.Server;
      }
      return {
        simulateTransaction: secondarySim,
      } as unknown as rpc.Server;
    });

    const result = await discoverLiveAdapters({
      network: MULTI_NETWORK,
      pools: {
        "meridian-test": {
          id: "meridian-test",
          name: "Meridian Test",
          label: "Meridian Test",
          protocol: "meridian",
          asset: "USDC",
          contractId:
            "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
          assetId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
        },
      },
      maxAttempts: 1,
      baseDelayMs: 0,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    expect(result.failures).toEqual([]);
    expect(result.adapters).toHaveLength(1);
    expect(result.adapters[0]?.adapterId).toBe(adapterId);
    expect(result.adapters[0]?.protocol).toBe("blend");
  });

  it("does not retry contract/simulation errors on another endpoint", async () => {
    const secondaryCalled = vi.fn();
    vi.spyOn(internal, "getRpcServer").mockImplementation((url) => {
      if (url === PRIMARY) {
        return {
          simulateTransaction: vi
            .fn()
            .mockRejectedValue(new Error("HostError: Error(Contract, #15)")),
        } as unknown as rpc.Server;
      }
      secondaryCalled();
      return {
        simulateTransaction: vi.fn(),
      } as unknown as rpc.Server;
    });

    await expect(
      readServer(MULTI_NETWORK, (s) =>
        s.simulateTransaction({} as never)
      )
    ).rejects.toThrow(/Contract, #15/);
    expect(secondaryCalled).not.toHaveBeenCalled();
  });

  it("keeper pooled server sendTransaction never fails over to secondary", async () => {
    const secondarySend = vi.fn();
    vi.spyOn(internal, "getRpcServer").mockImplementation((url) => {
      if (url === PRIMARY) {
        return {
          sendTransaction: vi
            .fn()
            .mockRejectedValue(new Error("503 Service Unavailable")),
        } as unknown as rpc.Server;
      }
      return {
        sendTransaction: secondarySend,
      } as unknown as rpc.Server;
    });

    const pooled = createPooledRpcServer(MULTI_NETWORK, 5_000);
    await expect(pooled.sendTransaction({} as never)).rejects.toThrow(/503/);
    expect(secondarySend).not.toHaveBeenCalled();
  });

  it("checkSorobanRpcHealth succeeds when primary is down and reports host-only endpoints", async () => {
    vi.spyOn(internal, "getRpcServer").mockImplementation((url) => {
      if (url === PRIMARY) {
        return {
          getLatestLedger: vi
            .fn()
            .mockRejectedValue(new Error("503 Service Unavailable")),
        } as unknown as rpc.Server;
      }
      return {
        getLatestLedger: vi.fn().mockResolvedValue({ sequence: 55_555 }),
      } as unknown as rpc.Server;
    });

    const health = await checkSorobanRpcHealth([PRIMARY, SECONDARY], 1_000);
    expect(health.latestLedger).toBe(55_555);
    expect(health.endpoints).toHaveLength(2);
    expect(health.endpoints[0]).toMatchObject({
      host: "rpc-primary.example",
      healthy: false,
    });
    expect(health.endpoints[1]).toMatchObject({
      host: "rpc-secondary.example",
      healthy: true,
    });
    // Host only — never full URL or query string
    for (const ep of health.endpoints) {
      expect(ep.host).not.toContain("https://");
      expect(ep.host).not.toContain("?");
      expect(ep.host).not.toContain("/");
    }
  });

  it("checkSorobanRpcHealth throws when all endpoints are down", async () => {
    vi.spyOn(internal, "getRpcServer").mockImplementation(
      () =>
        ({
          getLatestLedger: vi
            .fn()
            .mockRejectedValue(new Error("503 Service Unavailable")),
        }) as unknown as rpc.Server
    );

    await expect(
      checkSorobanRpcHealth([PRIMARY, SECONDARY], 1_000)
    ).rejects.toThrow();
  });
});
