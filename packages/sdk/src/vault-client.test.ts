import { describe, it, expect, vi } from "vitest";
import {
  Account,
  Asset,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
} from "@stellar/stellar-sdk";
import { TransactionOutcomeUnknownError } from "@meridian/stellar-sdk-helpers";
import {
  ConfirmationTimeoutError,
  SigningError,
  SimulationError,
  SubmissionError,
  ValidationError,
} from "./errors.js";
import { VaultClient, type VaultClientDeps } from "./vault-client.js";
import type { VaultBase } from "./vault-base.js";

const NETWORK = {
  network: "testnet",
  rpcUrl: "https://rpc.example",
  horizonUrl: "https://horizon.example",
  passphrase: Networks.TESTNET,
} as never;

const XDR = new TransactionBuilder(
  new Account(Keypair.random().publicKey(), "1"),
  { fee: "100", networkPassphrase: Networks.TESTNET }
)
  .addOperation(
    Operation.payment({
      destination: Keypair.random().publicKey(),
      asset: Asset.native(),
      amount: "1",
    })
  )
  .setTimeout(30)
  .build()
  .toEnvelope()
  .toXDR("base64");

const HASH = "a".repeat(64);

function makeClient(
  deps: VaultClientDeps = {},
  server: Partial<rpc.Server> = {}
) {
  return new VaultClient({} as VaultBase, {
    network: NETWORK,
    deps: { makeRpcServer: () => server as rpc.Server, ...deps },
  });
}

describe("VaultClient.simulate", () => {
  it("returns the fee, ledger, and return value of a successful simulation", async () => {
    const retval = nativeToScVal(7, { type: "u32" });
    const simulateTransaction = vi.fn(async () => ({
      minResourceFee: "4200",
      latestLedger: 77,
      result: { auth: [], retval },
      _parsed: true,
    }));
    const result = await makeClient({}, {
      simulateTransaction,
    } as never).simulate(XDR);
    expect(result).toEqual({
      minResourceFee: "4200",
      latestLedger: 77,
      returnValue: retval.toXDR("base64"),
    });
  });

  it("omits the return value when the simulation has none", async () => {
    const simulateTransaction = vi.fn(async () => ({
      minResourceFee: "1",
      latestLedger: 2,
      _parsed: true,
    }));
    const result = await makeClient({}, {
      simulateTransaction,
    } as never).simulate(XDR);
    expect(result).toEqual({ minResourceFee: "1", latestLedger: 2 });
  });

  it("throws a SimulationError when the simulation fails", async () => {
    const simulateTransaction = vi.fn(async () => ({
      error: "HostError: Error(Contract, #3)",
      latestLedger: 2,
      _parsed: true,
    }));
    await expect(
      makeClient({}, { simulateTransaction } as never).simulate(XDR)
    ).rejects.toBeInstanceOf(SimulationError);
  });

  it("classifies a transport failure from the RPC", async () => {
    const simulateTransaction = vi.fn(async () => {
      throw Object.assign(new Error("boom"), { code: "ECONNRESET" });
    });
    await expect(
      makeClient({}, { simulateTransaction } as never).simulate(XDR)
    ).rejects.toMatchObject({ code: "NETWORK" });
  });

  it("rejects an XDR that does not parse", async () => {
    await expect(makeClient().simulate("not-xdr")).rejects.toBeInstanceOf(
      ValidationError
    );
  });
});

describe("VaultClient.signAndSubmit", () => {
  it("signs with the injected signer and returns the submitted hash", async () => {
    const signer = vi.fn(async () => "SIGNED");
    const submit = vi.fn(async () => ({ hash: HASH, status: "PENDING" }));
    const client = makeClient({ submit: submit as never });

    await expect(client.signAndSubmit(XDR, signer)).resolves.toEqual({
      hash: HASH,
    });
    expect(signer).toHaveBeenCalledWith(XDR);
    expect(submit).toHaveBeenCalledWith("SIGNED", NETWORK, {
      waitForConfirmation: false,
    });
  });

  it("throws a SigningError when the signer rejects, without submitting", async () => {
    const submit = vi.fn();
    const client = makeClient({ submit: submit as never });
    await expect(
      client.signAndSubmit(XDR, async () => {
        throw new Error("User declined");
      })
    ).rejects.toMatchObject({
      name: "SigningError",
      message: "User declined",
    });
    expect(submit).not.toHaveBeenCalled();
  });

  it("throws a SigningError when the signer rejects with a non-error value", async () => {
    const client = makeClient({ submit: vi.fn() as never });
    await expect(
      client.signAndSubmit(XDR, () => Promise.reject("declined"))
    ).rejects.toMatchObject({
      name: "SigningError",
      message: "The signer rejected the request",
    });
  });

  it("throws a SigningError when the signer returns nothing", async () => {
    const client = makeClient({ submit: vi.fn() as never });
    await expect(
      client.signAndSubmit(XDR, async () => "")
    ).rejects.toBeInstanceOf(SigningError);
  });

  it("throws a SubmissionError when the RPC rejects the transaction", async () => {
    const submit = vi.fn(async () => {
      throw new Error("Transaction rejected at submission: bad sequence");
    });
    const client = makeClient({ submit: submit as never });
    await expect(
      client.signAndSubmit(XDR, async () => "SIGNED")
    ).rejects.toBeInstanceOf(SubmissionError);
  });

  it("describes a submission failure that is not an Error", async () => {
    const submit = vi.fn(() => Promise.reject("nope"));
    const client = makeClient({ submit: submit as never });
    await expect(
      client.signAndSubmit(XDR, async () => "SIGNED")
    ).rejects.toMatchObject({ message: "Submission failed" });
  });

  it("reports an unknown submission outcome as a confirmation timeout with the hash", async () => {
    const submit = vi.fn(async () => {
      throw new TransactionOutcomeUnknownError(HASH);
    });
    const client = makeClient({ submit: submit as never });
    const error = await client
      .signAndSubmit(XDR, async () => "SIGNED")
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfirmationTimeoutError);
    expect((error as ConfirmationTimeoutError).details).toEqual({ hash: HASH });
  });
});

describe("VaultClient.waitForConfirmation", () => {
  it("returns the hash, status, and ledger once the transaction succeeds", async () => {
    const getTransaction = vi
      .fn()
      .mockResolvedValueOnce({ status: rpc.Api.GetTransactionStatus.NOT_FOUND })
      .mockResolvedValueOnce({
        status: rpc.Api.GetTransactionStatus.SUCCESS,
        ledger: 123,
      });
    const sleep = vi.fn(async () => {});
    const client = makeClient({ sleep }, { getTransaction } as never);

    await expect(client.waitForConfirmation(HASH)).resolves.toEqual({
      hash: HASH,
      status: "success",
      ledger: 123,
    });
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it("passes the polling budget through", async () => {
    const poll = vi.fn(async () => ({ ledger: 5 }));
    const client = new VaultClient({} as VaultBase, {
      network: NETWORK,
      confirmation: { timeoutMs: 9_000 },
      deps: {
        makeRpcServer: () => ({}) as rpc.Server,
        waitForTransaction: poll as never,
        now: () => 0,
      },
    });
    await client.waitForConfirmation(HASH, { pollIntervalMs: 250 });
    expect(poll).toHaveBeenCalledWith(expect.anything(), HASH, {
      timeoutMs: 9_000,
      pollIntervalMs: 250,
      now: expect.any(Function),
    });
  });

  it("throws a ConfirmationTimeoutError when the transaction never appears", async () => {
    const getTransaction = vi.fn(async () => ({
      status: rpc.Api.GetTransactionStatus.NOT_FOUND,
    }));
    let clock = 0;
    const client = makeClient(
      { sleep: async (ms) => void (clock += ms), now: () => clock },
      { getTransaction } as never
    );
    const error = await client
      .waitForConfirmation(HASH, { timeoutMs: 3_000, pollIntervalMs: 1_000 })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfirmationTimeoutError);
    expect((error as ConfirmationTimeoutError).retryable).toBe(true);
    expect((error as ConfirmationTimeoutError).details).toEqual({
      hash: HASH,
    });
  });

  it("throws a SubmissionError when the transaction fails on-chain", async () => {
    const getTransaction = vi.fn(async () => ({
      status: rpc.Api.GetTransactionStatus.FAILED,
    }));
    const error = await makeClient({}, { getTransaction } as never)
      .waitForConfirmation(HASH)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SubmissionError);
    expect((error as SubmissionError).details).toEqual({ hash: HASH });
  });

  it("classifies any other polling failure", async () => {
    const getTransaction = vi.fn(async () => {
      throw Object.assign(new Error("reset"), { code: "ECONNRESET" });
    });
    await expect(
      makeClient({}, { getTransaction } as never).waitForConfirmation(HASH)
    ).rejects.toMatchObject({ code: "NETWORK" });
  });
});

describe("VaultClient.execute", () => {
  function pipeline() {
    const simulateTransaction = vi.fn(async (): Promise<unknown> => ({
      minResourceFee: "1",
      latestLedger: 2,
      _parsed: true,
    }));
    const getTransaction = vi.fn(async () => ({
      status: rpc.Api.GetTransactionStatus.SUCCESS,
      ledger: 900,
    }));
    const submit = vi.fn(async () => ({ hash: HASH, status: "PENDING" }));
    const client = makeClient(
      { submit: submit as never, sleep: async () => {} },
      { simulateTransaction, getTransaction } as never
    );
    return { client, simulateTransaction, submit };
  }

  it("simulates, signs, submits, and confirms", async () => {
    const { client, simulateTransaction, submit } = pipeline();

    await expect(
      client.execute({ xdr: XDR, fee: "100" }, async () => "SIGNED")
    ).resolves.toEqual({ hash: HASH, status: "success", ledger: 900 });
    expect(simulateTransaction).toHaveBeenCalledOnce();
    expect(submit).toHaveBeenCalledOnce();
  });

  it("stops before signing when the simulation fails", async () => {
    const { client, simulateTransaction } = pipeline();
    simulateTransaction.mockResolvedValueOnce({
      error: "HostError",
      latestLedger: 1,
      _parsed: true,
    });
    const signer = vi.fn(async () => "SIGNED");

    await expect(
      client.execute({ xdr: XDR, fee: "100" }, signer)
    ).rejects.toBeInstanceOf(SimulationError);
    expect(signer).not.toHaveBeenCalled();
  });

  it("stops before submitting when signing is rejected", async () => {
    const { client, submit } = pipeline();
    await expect(
      client.execute({ xdr: XDR, fee: "100" }, async () => {
        throw new Error("declined");
      })
    ).rejects.toBeInstanceOf(SigningError);
    expect(submit).not.toHaveBeenCalled();
  });
});

describe("VaultClient defaults", () => {
  it("builds its RPC server from the network when none is injected", async () => {
    const simulate = new VaultClient({} as VaultBase, {
      network: NETWORK,
      rpcTimeoutMs: 500,
    });
    // The default server is built lazily, so an unparsable XDR fails first.
    await expect(simulate.simulate("not-xdr")).rejects.toBeInstanceOf(
      ValidationError
    );
  });
});
