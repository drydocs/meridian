import { afterEach, describe, expect, it, vi } from "vitest";

const TESTNET_DEFINDEX_VAULT =
  "CBMVK2JK6NTOT2O4HNQAIQFJY232BHKGLIMXDVQVHIIZKDACXDFZDWHN";

describe("network selection", () => {
  const savedNetwork = process.env.STELLAR_NETWORK;

  afterEach(() => {
    if (savedNetwork === undefined) delete process.env.STELLAR_NETWORK;
    else process.env.STELLAR_NETWORK = savedNetwork;
    vi.resetModules();
  });

  it("defaults to mainnet when STELLAR_NETWORK is unset", async () => {
    delete process.env.STELLAR_NETWORK;
    vi.resetModules();
    const mod = await import("./constants");
    expect(mod.APP_NETWORK.network).toBe("mainnet");
    expect(mod.APP_ADDRESSES).toBe(mod.CONTRACT_ADDRESSES.mainnet);
    expect(mod.APP_VAULTS).toBe(mod.VAULT_REGISTRY.mainnet);
  });

  it("selects testnet when STELLAR_NETWORK is testnet", async () => {
    process.env.STELLAR_NETWORK = "testnet";
    vi.resetModules();
    const mod = await import("./constants");
    expect(mod.APP_NETWORK.network).toBe("testnet");
    expect(mod.APP_ADDRESSES.defindex.vault).toBe(TESTNET_DEFINDEX_VAULT);
    expect(mod.APP_VAULTS).toBe(mod.VAULT_REGISTRY.testnet);
  });
});

describe("isDefindexConfigured", () => {
  const savedNetwork = process.env.STELLAR_NETWORK;
  const savedVault = process.env.DEFINDEX_VAULT_ID;

  afterEach(() => {
    if (savedNetwork === undefined) delete process.env.STELLAR_NETWORK;
    else process.env.STELLAR_NETWORK = savedNetwork;
    if (savedVault === undefined) delete process.env.DEFINDEX_VAULT_ID;
    else process.env.DEFINDEX_VAULT_ID = savedVault;
    vi.resetModules();
  });

  it("reports configured when DEFINDEX_VAULT_ID is set", async () => {
    delete process.env.STELLAR_NETWORK;
    process.env.DEFINDEX_VAULT_ID = TESTNET_DEFINDEX_VAULT;
    vi.resetModules();
    const { isDefindexConfigured } = await import("./constants");
    expect(isDefindexConfigured()).toBe(true);
  });

  it("reports unconfigured when the env var is unset and the network has no vault", async () => {
    // Mainnet carries no DeFindex vault address, so the fallback is empty.
    delete process.env.STELLAR_NETWORK;
    delete process.env.DEFINDEX_VAULT_ID;
    vi.resetModules();
    const { isDefindexConfigured } = await import("./constants");
    expect(isDefindexConfigured()).toBe(false);
  });

  it("falls back to the network vault when the env var is unset on testnet", async () => {
    process.env.STELLAR_NETWORK = "testnet";
    delete process.env.DEFINDEX_VAULT_ID;
    vi.resetModules();
    const { isDefindexConfigured } = await import("./constants");
    expect(isDefindexConfigured()).toBe(true);
  });
});

describe("Soroban RPC URL configuration", () => {
  const savedMainnet = process.env.SOROBAN_RPC_URLS_MAINNET;
  const savedTestnet = process.env.SOROBAN_RPC_URLS_TESTNET;

  afterEach(() => {
    if (savedMainnet === undefined) delete process.env.SOROBAN_RPC_URLS_MAINNET;
    else process.env.SOROBAN_RPC_URLS_MAINNET = savedMainnet;
    if (savedTestnet === undefined) delete process.env.SOROBAN_RPC_URLS_TESTNET;
    else process.env.SOROBAN_RPC_URLS_TESTNET = savedTestnet;
    vi.resetModules();
  });

  it("parses comma-separated RPC URLs with trimming and deduplication", async () => {
    const { parseRpcUrls } = await import("./constants");
    expect(
      parseRpcUrls(
        " https://rpc1.example , https://rpc2.example, , https://rpc1.example ",
        ["https://fallback.example"]
      )
    ).toEqual(["https://rpc1.example", "https://rpc2.example"]);
  });

  it("falls back to defaults when env value is empty or unset", async () => {
    const { parseRpcUrls, getNetworkRpcUrls, DEFAULT_STELLAR_RPC_URLS } =
      await import("./constants");
    expect(parseRpcUrls("   ,  ", ["https://fallback.example"])).toEqual([
      "https://fallback.example",
    ]);
    expect(getNetworkRpcUrls("mainnet", {})).toEqual([
      ...DEFAULT_STELLAR_RPC_URLS.mainnet,
    ]);
    expect(getNetworkRpcUrls("testnet", {})).toEqual([
      ...DEFAULT_STELLAR_RPC_URLS.testnet,
    ]);
  });

  it("populates STELLAR_NETWORKS rpcUrls and primary rpcUrl from env", async () => {
    process.env.SOROBAN_RPC_URLS_MAINNET =
      "https://primary-mainnet.example, https://secondary-mainnet.example";
    process.env.SOROBAN_RPC_URLS_TESTNET =
      "https://primary-testnet.example,https://secondary-testnet.example";
    vi.resetModules();
    const { STELLAR_NETWORKS } = await import("./constants");
    expect(STELLAR_NETWORKS.mainnet.rpcUrl).toBe(
      "https://primary-mainnet.example"
    );
    expect(STELLAR_NETWORKS.mainnet.rpcUrls).toEqual([
      "https://primary-mainnet.example",
      "https://secondary-mainnet.example",
    ]);
    expect(STELLAR_NETWORKS.testnet.rpcUrl).toBe(
      "https://primary-testnet.example"
    );
    expect(STELLAR_NETWORKS.testnet.rpcUrls).toEqual([
      "https://primary-testnet.example",
      "https://secondary-testnet.example",
    ]);
  });
});
