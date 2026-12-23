import { describe, expect, it } from "vitest";
import {
  Account,
  Contract,
  StrKey,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { CONTRACT_ADDRESSES, STELLAR_NETWORKS } from "@meridian/shared";
import { KNOWN_POOLS, type KnownPoolMeta } from "./known-pools";
import { blendAssetForVault } from "./blend";
import { assertSubmittable } from "./tx";

describe("known-pools", () => {
  it("contains valid mainnet pools metadata", () => {
    expect(KNOWN_POOLS.mainnet).toBeDefined();
    const mainnetKeys = Object.keys(KNOWN_POOLS.mainnet);
    expect(mainnetKeys.length).toBeGreaterThan(0);

    for (const key of mainnetKeys) {
      const pool = KNOWN_POOLS.mainnet[key];
      expect(pool).toBeDefined();
      expect(pool!.id).toBeTruthy();
      expect(pool!.name).toBeTruthy();
      expect(pool!.protocol).toBeTruthy();
      expect(pool!.label).toBeTruthy();
    }
  });

  it("contains valid mainnet meridian-usdc metadata with asset, contractId, and assetId", () => {
    const pool = KNOWN_POOLS.mainnet["meridian-usdc"];
    expect(pool).toBeDefined();
    expect(pool!.protocol).toBe("meridian");
    expect(pool!.asset).toBe("USDC");
    expect(pool!.contractId).toBeTruthy();
    expect(pool!.assetId).toBeTruthy();
  });

  it("contains valid testnet pools metadata", () => {
    expect(KNOWN_POOLS.testnet).toBeDefined();
    const testnetKeys = Object.keys(KNOWN_POOLS.testnet);
    expect(testnetKeys.length).toBeGreaterThan(0);

    for (const key of testnetKeys) {
      const pool = KNOWN_POOLS.testnet[key];
      expect(pool).toBeDefined();
      expect(pool!.id).toBeTruthy();
      expect(pool!.name).toBeTruthy();
      expect(pool!.protocol).toBeTruthy();
      expect(pool!.label).toBeTruthy();
      expect(pool!.contractId).toBeTruthy();
      expect(pool!.assetId).toBeTruthy();
      expect(pool!.asset).toBeTruthy();
    }
  });

  it("populates valid contractId, assetId, and asset on every Blend pool across networks", () => {
    const networks = ["mainnet", "testnet"] as const;
    for (const network of networks) {
      const blendPools = Object.values(KNOWN_POOLS[network]).filter(
        (pool) => pool.protocol === "blend"
      );
      for (const pool of blendPools) {
        expect(StrKey.isValidContract(pool.contractId)).toBe(true);
        expect(StrKey.isValidContract(pool.assetId)).toBe(true);
        expect(["USDC", "EURC"]).toContain(pool.asset);

        const expectedAssetId =
          pool.asset === "USDC"
            ? CONTRACT_ADDRESSES[network].assets.usdc
            : CONTRACT_ADDRESSES[network].assets.eurc;
        expect(pool.assetId).toBe(expectedAssetId);
      }
    }
  });

  it("resolves blendAssetForVault for all mainnet Blend USDC and EURC pools", () => {
    const mainnetBlendIds = Object.values(KNOWN_POOLS.mainnet)
      .filter((pool) => pool.protocol === "blend")
      .map((pool) => pool.id);

    expect(mainnetBlendIds).toEqual(
      expect.arrayContaining([
        "blend-usdc-fixed",
        "blend-usdc-variable",
        "blend-eurc-fixed",
        "blend-eurc-variable",
      ])
    );

    expect(blendAssetForVault("blend-usdc-fixed")).toBe("usdc");
    expect(blendAssetForVault("blend-usdc-variable")).toBe("usdc");
    expect(blendAssetForVault("blend-eurc-fixed")).toBe("eurc");
    expect(blendAssetForVault("blend-eurc-variable")).toBe("eurc");
  });

  it("allows mainnet transactions targeting every Blend pool contract in KNOWN_POOLS", () => {
    const source = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
    const mainnetBlendPools = Object.values(KNOWN_POOLS.mainnet).filter(
      (pool) => pool.protocol === "blend"
    );
    expect(mainnetBlendPools.length).toBeGreaterThanOrEqual(4);

    for (const pool of mainnetBlendPools) {
      const tx = new TransactionBuilder(new Account(source, "0"), {
        fee: "100",
        networkPassphrase: STELLAR_NETWORKS.mainnet.passphrase,
      })
        .addOperation(new Contract(pool.contractId).call("submit"))
        .setTimeout(30)
        .build();

      expect(() =>
        assertSubmittable(tx, STELLAR_NETWORKS.mainnet)
      ).not.toThrow();
    }
  });

  it("enforces required Blend metadata fields at compile time", () => {
    // @ts-expect-error Blend entries must specify contractId, assetId, and asset
    const missingFields: KnownPoolMeta = {
      id: "blend-incomplete",
      name: "Blend Capital",
      protocol: "blend",
      label: "Incomplete Pool",
    };

    // @ts-expect-error Blend entries must specify asset
    const missingAsset: KnownPoolMeta = {
      id: "blend-missing-asset",
      name: "Blend Capital",
      protocol: "blend",
      label: "Missing Asset",
      contractId: "CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD",
      assetId: "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
    };

    expect(missingFields.id).toBe("blend-incomplete");
    expect(missingAsset.id).toBe("blend-missing-asset");
  });
});
