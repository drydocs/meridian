import { describe, it, expect } from "vitest";
import {
  chainIdForNetwork,
  networkForChainId,
  parseAccount,
  requiredNamespaces,
  accountFromSession,
  type StellarNetwork,
  type WalletConnectSessionLike,
} from "../../lib/walletconnect/stellar";

const VALID_ADDRESS =
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const SECOND_VALID_ADDRESS =
  "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";
const MUXED_ADDRESS =
  "MAAAAAAAAAAAJURAAB2X52XFQP6FBXLGT6LWOOWMEXWHEWBDVRZ7V5WH34Y22MPFBHUHY";
const SECRET_KEY = "SBGWSG6BTNCKCOB3DIFBGCVMUPQFYPA2G4O34RMTB343OYPXU5DJDVMN";

describe("walletconnect stellar helpers", () => {
  describe("chainIdForNetwork", () => {
    it.each<[StellarNetwork, string]>([
      ["mainnet", "stellar:pubnet"],
      ["testnet", "stellar:testnet"],
    ])("maps %s to %s", (network, expected) => {
      expect(chainIdForNetwork(network)).toBe(expected);
    });
  });

  describe("networkForChainId", () => {
    it.each<[string, StellarNetwork | null]>([
      ["stellar:pubnet", "mainnet"],
      ["stellar:testnet", "testnet"],
      ["stellar:futurenet", null],
      ["eip155:1", null],
      ["malformed", null],
      ["", null],
    ])("maps %s to %s", (chainId, expected) => {
      expect(networkForChainId(chainId)).toBe(expected);
    });
  });

  describe("parseAccount", () => {
    it.each<[string, { chainId: string; address: string } | null]>([
      [
        `stellar:pubnet:${VALID_ADDRESS}`,
        { chainId: "stellar:pubnet", address: VALID_ADDRESS },
      ],
      [
        `stellar:testnet:${VALID_ADDRESS}`,
        { chainId: "stellar:testnet", address: VALID_ADDRESS },
      ],
      [
        `stellar:futurenet:${VALID_ADDRESS}`,
        { chainId: "stellar:futurenet", address: VALID_ADDRESS },
      ],
      [`eip155:1:${VALID_ADDRESS}`, null],
      ["eip155:1:0x0000000000000000000000000000000000000000", null],
      [`stellar:pubnet:${MUXED_ADDRESS}`, null],
      [`stellar:pubnet:${SECRET_KEY}`, null],
      ["stellar:pubnet:NOT_A_VALID_KEY", null],
      [`stellar::${VALID_ADDRESS}`, null],
      [`stellar:pubnet:${VALID_ADDRESS}:extra`, null],
      ["malformed-account", null],
      ["", null],
    ])("parses %s", (input, expected) => {
      expect(parseAccount(input)).toEqual(expected);
    });
  });

  describe("requiredNamespaces", () => {
    it.each<[StellarNetwork, string]>([
      ["mainnet", "stellar:pubnet"],
      ["testnet", "stellar:testnet"],
    ])(
      "builds requiredNamespaces for %s with only stellar_signXDR",
      (network, chainId) => {
        const namespaces = requiredNamespaces(network);
        expect(namespaces).toEqual({
          stellar: {
            chains: [chainId],
            methods: ["stellar_signXDR"],
            events: [],
          },
        });
        expect(namespaces.stellar.methods).toEqual(["stellar_signXDR"]);
      }
    );
  });

  describe("accountFromSession", () => {
    it.each<
      [
        string,
        WalletConnectSessionLike | null | undefined,
        StellarNetwork,
        string | null,
      ]
    >([
      [
        "returns first matching mainnet account",
        {
          namespaces: {
            stellar: {
              accounts: [
                `stellar:testnet:${SECOND_VALID_ADDRESS}`,
                `stellar:pubnet:${VALID_ADDRESS}`,
                `stellar:pubnet:${SECOND_VALID_ADDRESS}`,
              ],
            },
          },
        },
        "mainnet",
        VALID_ADDRESS,
      ],
      [
        "returns first matching testnet account",
        {
          namespaces: {
            stellar: {
              accounts: [`stellar:testnet:${VALID_ADDRESS}`],
            },
          },
        },
        "testnet",
        VALID_ADDRESS,
      ],
      [
        "returns null for unknown chain",
        {
          namespaces: {
            stellar: {
              accounts: [`stellar:futurenet:${VALID_ADDRESS}`],
            },
          },
        },
        "testnet",
        null,
      ],
      [
        "returns null for non-Stellar namespace",
        {
          namespaces: {
            eip155: {
              accounts: [`eip155:1:${VALID_ADDRESS}`],
            },
          },
        },
        "mainnet",
        null,
      ],
      [
        "skips malformed accounts",
        {
          namespaces: {
            stellar: {
              accounts: [
                "malformed",
                `stellar:testnet:${SECRET_KEY}`,
                `stellar:testnet:${MUXED_ADDRESS}`,
              ],
            },
          },
        },
        "testnet",
        null,
      ],
      ["returns null for empty session", {}, "testnet", null],
      ["returns null for undefined session", undefined, "mainnet", null],
    ])("%s", (_label, session, network, expected) => {
      expect(accountFromSession(session, network)).toBe(expected);
    });
  });
});
