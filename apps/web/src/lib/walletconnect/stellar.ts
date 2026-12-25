import { isValidStellarAddress } from "@meridian/shared";

export type StellarNetwork = "mainnet" | "testnet";

export type StellarChainId = "stellar:pubnet" | "stellar:testnet";

export interface ParsedStellarAccount {
  chainId: string;
  address: string;
}

export interface StellarRequiredNamespaces {
  stellar: {
    chains: [StellarChainId];
    methods: ["stellar_signXDR"];
    events: [];
  };
}

export interface WalletConnectSessionLike {
  topic?: string;
  namespaces?: {
    stellar?: {
      accounts?: string[];
    };
    [namespace: string]: { accounts?: string[] } | undefined;
  };
}

export function chainIdForNetwork(network: StellarNetwork): StellarChainId {
  return network === "mainnet" ? "stellar:pubnet" : "stellar:testnet";
}

export function networkForChainId(chainId: string): StellarNetwork | null {
  if (chainId === "stellar:pubnet") return "mainnet";
  if (chainId === "stellar:testnet") return "testnet";
  return null;
}

export function parseAccount(account: string): ParsedStellarAccount | null {
  const parts = account.split(":");
  if (parts.length !== 3) return null;

  const [namespace, reference, address] = parts;
  if (namespace !== "stellar" || !reference || !address) return null;
  if (!isValidStellarAddress(address)) return null;

  return {
    chainId: `${namespace}:${reference}`,
    address,
  };
}

export function requiredNamespaces(
  network: StellarNetwork
): StellarRequiredNamespaces {
  return {
    stellar: {
      chains: [chainIdForNetwork(network)],
      methods: ["stellar_signXDR"],
      events: [],
    },
  };
}

export function accountFromSession(
  session: WalletConnectSessionLike | null | undefined,
  network: StellarNetwork
): string | null {
  const accounts = session?.namespaces?.stellar?.accounts;
  if (!Array.isArray(accounts)) return null;

  const targetChainId = chainIdForNetwork(network);
  for (const account of accounts) {
    if (typeof account !== "string") continue;
    const parsed = parseAccount(account);
    if (parsed && parsed.chainId === targetChainId) {
      return parsed.address;
    }
  }

  return null;
}
