import { z } from "zod";
import {
  CONTRACT_ADDRESSES,
  VAULT_REGISTRY,
  type SupportedStablecoin,
  type VaultRegistryEntry,
} from "./constants";

// Manifest-vocabulary networks: exactly the keys recorded in
// deployed-contracts.json's `contracts` object and in CONTRACT_ADDRESSES.
// Consumers iterate this list and index both maps by network, so it must not
// grow values that exist in only one of them.
export const DEPLOYMENT_NETWORKS = ["testnet", "mainnet"] as const;
export const DEPLOYMENT_ASSETS = ["USDC", "EURC"] as const;

// Deploy-script vocabulary (#1621): the networks a deployment script may
// target. Adds "localnet" for the CI deploy rehearsal, which records its
// result to MANIFEST_OUT instead of the checked-in manifest.
export const DEPLOYMENT_SCRIPT_NETWORKS = [
  "testnet",
  "mainnet",
  "localnet",
] as const;

const addressSchema = z.string().regex(/^[CG][A-Z2-7]{55}$/);
const hashSchema = z.string().regex(/^[0-9a-f]{64}$/);
const sourceCommitSchema = z
  .string()
  .regex(/^[0-9a-f]{40,64}$/)
  .nullable();
const legacyMetadataSchema = z
  .object({
    salt: hashSchema.nullable(),
    deploymentTransaction: hashSchema.nullable(),
    sourceCommit: sourceCommitSchema,
  })
  .strict();

const vaultSchema = legacyMetadataSchema.extend({
  address: addressSchema,
  wasmHash: hashSchema,
  constructorArgs: z
    .object({
      admin: addressSchema,
      usdc: addressSchema,
      musdc: addressSchema,
      adapter: addressSchema,
      treasury: addressSchema.nullable(),
    })
    .strict(),
});

const blendAdapterSchema = legacyMetadataSchema.extend({
  address: addressSchema,
  wasmHash: hashSchema,
  constructorArgs: z
    .object({
      vault: addressSchema,
      pool: addressSchema,
      usdc: addressSchema,
    })
    .strict(),
});

const defindexAdapterSchema = legacyMetadataSchema.extend({
  address: addressSchema,
  wasmHash: hashSchema,
  constructorArgs: z
    .object({
      vault: addressSchema,
      defindexVault: addressSchema,
      usdc: addressSchema,
    })
    .strict(),
});

const musdcSchema = legacyMetadataSchema.extend({
  address: addressSchema,
  wasmHash: hashSchema,
  constructorArgs: z
    .object({
      admin: addressSchema,
      decimals: z.number().int().nonnegative(),
      name: z.string().min(1),
      symbol: z.string().min(1),
    })
    .strict(),
});

const adapterHistoryEntrySchema = z
  .object({
    from: addressSchema,
    to: addressSchema,
    ledger: z.number().int().nonnegative(),
    transaction: hashSchema,
  })
  .strict();

const deploymentSchema = z
  .object({
    vault: vaultSchema,
    blendAdapter: blendAdapterSchema,
    musdc: musdcSchema,
    expectedState: z
      .object({
        admin: addressSchema,
        treasury: addressSchema.nullable(),
        asset: addressSchema,
        musdc: addressSchema,
        activeAdapter: addressSchema,
        paused: z.boolean(),
      })
      .strict(),
    adapterHistory: z.array(adapterHistoryEntrySchema).default([]),
  })
  .strict()
  .superRefine((deployment, context) => {
    const relationships: Array<{
      path: (string | number)[];
      actual: string | null;
      expected: string | null;
    }> = [
      {
        path: ["vault", "constructorArgs", "admin"],
        actual: deployment.vault.constructorArgs.admin,
        expected: deployment.expectedState.admin,
      },
      {
        path: ["vault", "constructorArgs", "usdc"],
        actual: deployment.vault.constructorArgs.usdc,
        expected: deployment.expectedState.asset,
      },
      {
        path: ["vault", "constructorArgs", "musdc"],
        actual: deployment.vault.constructorArgs.musdc,
        expected: deployment.musdc.address,
      },
      {
        path: ["vault", "constructorArgs", "treasury"],
        actual: deployment.vault.constructorArgs.treasury,
        expected: deployment.expectedState.treasury,
      },
      ...(deployment.adapterHistory.length === 0
        ? [
            {
              path: ["vault", "constructorArgs", "adapter"],
              actual: deployment.vault.constructorArgs.adapter,
              expected: deployment.expectedState.activeAdapter,
            },
          ]
        : [
            {
              path: ["adapterHistory", 0, "from"],
              actual: deployment.adapterHistory[0]!.from,
              expected: deployment.vault.constructorArgs.adapter,
            },
            {
              path: [
                "adapterHistory",
                deployment.adapterHistory.length - 1,
                "to",
              ],
              actual:
                deployment.adapterHistory[deployment.adapterHistory.length - 1]!
                  .to,
              expected: deployment.expectedState.activeAdapter,
            },
          ]),
      {
        path: ["blendAdapter", "constructorArgs", "vault"],
        actual: deployment.blendAdapter.constructorArgs.vault,
        expected: deployment.vault.address,
      },
      {
        path: ["blendAdapter", "constructorArgs", "usdc"],
        actual: deployment.blendAdapter.constructorArgs.usdc,
        expected: deployment.expectedState.asset,
      },
      {
        path: ["musdc", "constructorArgs", "admin"],
        actual: deployment.musdc.constructorArgs.admin,
        expected: deployment.vault.address,
      },
    ];

    for (const relationship of relationships) {
      if (relationship.actual !== relationship.expected) {
        context.addIssue({
          code: "custom",
          path: relationship.path,
          message: "Deployment relationship does not match the recorded stack",
        });
      }
    }
  });

    for (let i = 1; i < deployment.adapterHistory.length; i += 1) {
      if (
        deployment.adapterHistory[i]!.from !==
        deployment.adapterHistory[i - 1]!.to
      ) {
        context.addIssue({
          code: "custom",
          path: ["adapterHistory", i, "from"],
          message: "Adapter history entries must form a continuous chain",
        });
      }
    }

    const adapterAddresses = [
      deployment.blendAdapter.address,
      deployment.defindexAdapter?.address,
    ];
    if (!adapterAddresses.includes(deployment.expectedState.activeAdapter)) {
      context.addIssue({
        code: "custom",
        path: ["expectedState", "activeAdapter"],
        message: "Active adapter is not recorded in this deployment",
      });
    }
  });

export const deploymentManifestSchema = z
  .object({
    version: z.literal(3),
    note: z.string().min(1),
    toolchain: toolchainSchema,
    contracts: z
      .object({
        testnet: networkDeploymentSchema,
        mainnet: networkDeploymentSchema,
      })
      .strict(),
  })
  .strict();

const deploymentV2Schema = z
  .object({
    vault: vaultSchema,
    blendAdapter: blendAdapterSchema,
    defindexAdapter: defindexAdapterSchema.nullable(),
    musdc: musdcSchema,
    expectedState: z
      .object({
        admin: addressSchema,
        treasury: addressSchema.nullable(),
        usdc: addressSchema,
        musdc: addressSchema,
        activeAdapter: addressSchema,
        paused: z.boolean(),
      })
      .strict(),
  })
  .strict();

export const deploymentManifestV2Schema = z
  .object({
    version: z.literal(2),
    note: z.string().min(1),
    toolchain: toolchainSchema,
    contracts: z
      .object({
        testnet: deploymentV2Schema,
        mainnet: deploymentV2Schema,
      })
      .strict(),
  })
  .strict();

export type DeploymentManifest = z.infer<typeof deploymentManifestSchema>;
export type DeploymentManifestV2 = z.infer<typeof deploymentManifestV2Schema>;
export type DeploymentNetwork = (typeof DEPLOYMENT_NETWORKS)[number];
export type DeploymentAsset = SupportedStablecoin;
export type NetworkDeployment =
  DeploymentManifest["contracts"][DeploymentNetwork];
export type BlendAdapterRecord = NetworkDeployment["blendAdapter"];
export type DefindexAdapterRecord = NonNullable<
  NetworkDeployment["defindexAdapter"]
>;
export type AdapterHistoryEntry = z.infer<typeof adapterHistoryEntrySchema>;

export interface LiveContractSnapshot {
  wasmHash: string;
  storage: Record<string, string | number | boolean>;
}

export interface LiveDeploymentSnapshot {
  vault: LiveContractSnapshot;
  blendAdapter: LiveContractSnapshot;
  defindexAdapter: LiveContractSnapshot | null;
  musdc: LiveContractSnapshot;
}

function compare(
  mismatches: string[],
  label: string,
  actual: string | number | boolean | undefined,
  expected: string | number | boolean | null
): void {
  const normalizedActual = actual ?? null;
  if (normalizedActual !== expected) {
    mismatches.push(
      `${label}: expected ${String(expected)}, found ${String(normalizedActual)}`
    );
  }
}

function compareContract(
  mismatches: string[],
  label: string,
  snapshot: LiveContractSnapshot,
  expectedHash: string
): void {
  compare(mismatches, `${label}.wasmHash`, snapshot.wasmHash, expectedHash);
}

export function deploymentStateMismatches(
  deployment: VaultDeployment,
  live: LiveDeploymentSnapshot,
  defindexAdapter: DefindexAdapterDeployment | null = null
): string[] {
  const mismatches: string[] = [];

  compareContract(mismatches, "vault", live.vault, deployment.vault.wasmHash);
  compare(
    mismatches,
    "vault.admin",
    live.vault.storage.ADMIN,
    deployment.expectedState.admin
  );
  compare(
    mismatches,
    "vault.treasury",
    live.vault.storage.TREASURY,
    deployment.expectedState.treasury
  );
  compare(
    mismatches,
    "vault.asset",
    live.vault.storage.USDC,
    deployment.expectedState.asset
  );
  compare(
    mismatches,
    "vault.musdc",
    live.vault.storage.MUSDC,
    deployment.expectedState.musdc
  );
  compare(
    mismatches,
    "vault.activeAdapter",
    live.vault.storage.ADAPTER,
    deployment.expectedState.activeAdapter
  );
  compare(
    mismatches,
    "vault.paused",
    live.vault.storage.PAUSED ?? false,
    deployment.expectedState.paused
  );

  compareContract(
    mismatches,
    "blendAdapter",
    live.blendAdapter,
    deployment.blendAdapter.wasmHash
  );
  compare(
    mismatches,
    "blendAdapter.vault",
    live.blendAdapter.storage.VAULT,
    deployment.vault.address
  );
  compare(
    mismatches,
    "blendAdapter.asset",
    live.blendAdapter.storage.USDC,
    deployment.expectedState.asset
  );
  compare(
    mismatches,
    "blendAdapter.pool",
    live.blendAdapter.storage.POOL,
    deployment.blendAdapter.constructorArgs.pool
  );

  if (defindexAdapter === null) {
    if (live.defindexAdapter !== null) {
      mismatches.push("defindexAdapter: expected no deployment, found one");
    }
  } else if (live.defindexAdapter === null) {
    mismatches.push("defindexAdapter: expected a deployment, found none");
  } else {
    compareContract(
      mismatches,
      "defindexAdapter",
      live.defindexAdapter,
      defindexAdapter.wasmHash
    );
    compare(
      mismatches,
      "defindexAdapter.vault",
      live.defindexAdapter.storage.VAULT,
      deployment.vault.address
    );
    compare(
      mismatches,
      "defindexAdapter.asset",
      live.defindexAdapter.storage.USDC,
      deployment.expectedState.asset
    );
    compare(
      mismatches,
      "defindexAdapter.defindexVault",
      live.defindexAdapter.storage.DFXVAULT,
      defindexAdapter.constructorArgs.defindexVault
    );
  }

  compareContract(mismatches, "musdc", live.musdc, deployment.musdc.wasmHash);
  compare(
    mismatches,
    "musdc.admin",
    live.musdc.storage.ADMIN,
    deployment.vault.address
  );

  return mismatches;
}

export function replaceNetworkDeployment(
  manifest: DeploymentManifest,
  network: DeploymentNetwork,
  deployment: NetworkDeployment
): DeploymentManifest {
  return deploymentManifestSchema.parse({
    ...manifest,
    contracts: {
      ...manifest.contracts,
      [network]: deployment,
    },
  });
}

export function recordNetworkAdapter(
  manifest: DeploymentManifest,
  network: DeploymentNetwork,
  adapter:
    | { kind: "blend"; record: BlendAdapterRecord }
    | { kind: "defindex"; record: DefindexAdapterRecord }
): DeploymentManifest {
  const current = manifest.contracts[network];
  const updated: NetworkDeployment =
    adapter.kind === "blend"
      ? { ...current, blendAdapter: adapter.record }
      : { ...current, defindexAdapter: adapter.record };
  return replaceNetworkDeployment(manifest, network, updated);
}

export function setActiveAdapter(
  manifest: DeploymentManifest,
  network: DeploymentNetwork,
  update: {
    activeAdapter: string;
    ledger: number;
    transaction: string;
  }
): DeploymentManifest {
  const current = manifest.contracts[network];
  if (current.expectedState.activeAdapter === update.activeAdapter) {
    throw new Error(
      `Active adapter for ${network} is already ${update.activeAdapter}`
    );
  }
  const updated: NetworkDeployment = {
    ...current,
    expectedState: {
      ...current.expectedState,
      activeAdapter: update.activeAdapter,
    },
    adapterHistory: [
      ...current.adapterHistory,
      {
        from: current.expectedState.activeAdapter,
        to: update.activeAdapter,
        ledger: update.ledger,
        transaction: update.transaction,
      },
    ],
  };
  return replaceNetworkDeployment(manifest, network, updated);
}
