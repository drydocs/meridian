import { z } from "zod";
import {
  CONTRACT_ADDRESSES,
  VAULT_REGISTRY,
  type SupportedStablecoin,
  type VaultRegistryEntry,
} from "./constants";

export const DEPLOYMENT_NETWORKS = ["testnet", "mainnet"] as const;
export const DEPLOYMENT_ASSETS = ["USDC", "EURC"] as const;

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

const toolchainSchema = z
  .object({
    stellarCli: z.string().min(1),
    rust: z.string().min(1),
    sorobanSdk: z.string().min(1),
    target: z.literal("wasm32v1-none"),
  })
  .strict();

const vaultDeploymentSchema = z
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
      {
        path: ["vault", "constructorArgs", "adapter"],
        actual: deployment.vault.constructorArgs.adapter,
        expected: deployment.expectedState.activeAdapter,
      },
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

const networkDeploymentSchema = z
  .object({
    vaults: z
      .object({
        USDC: vaultDeploymentSchema,
        EURC: vaultDeploymentSchema.optional(),
      })
      .strict(),
    defindexAdapter: defindexAdapterSchema.nullable(),
  })
  .strict()
  .superRefine((networkDeployment, context) => {
    const usdcVault = networkDeployment.vaults.USDC;

    if (networkDeployment.defindexAdapter) {
      if (
        networkDeployment.defindexAdapter.constructorArgs.vault !==
        usdcVault.vault.address
      ) {
        context.addIssue({
          code: "custom",
          path: ["defindexAdapter", "constructorArgs", "vault"],
          message: "Deployment relationship does not match the recorded stack",
        });
      }
      if (
        networkDeployment.defindexAdapter.constructorArgs.usdc !==
        usdcVault.expectedState.asset
      ) {
        context.addIssue({
          code: "custom",
          path: ["defindexAdapter", "constructorArgs", "usdc"],
          message: "Deployment relationship does not match the recorded stack",
        });
      }
    }

    for (const asset of DEPLOYMENT_ASSETS) {
      const vaultDeployment = networkDeployment.vaults[asset];
      if (!vaultDeployment) {
        continue;
      }
      const adapterAddresses = [vaultDeployment.blendAdapter.address];
      if (
        asset === "USDC" &&
        networkDeployment.defindexAdapter
      ) {
        adapterAddresses.push(networkDeployment.defindexAdapter.address);
      }
      if (
        !adapterAddresses.includes(vaultDeployment.expectedState.activeAdapter)
      ) {
        context.addIssue({
          code: "custom",
          path: ["vaults", asset, "expectedState", "activeAdapter"],
          message: "Active adapter is not recorded in this deployment",
        });
      }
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
export type VaultDeployment = z.infer<typeof vaultDeploymentSchema>;
export type DefindexAdapterDeployment = z.infer<typeof defindexAdapterSchema>;

function migrateNetworkV2ToV3(
  v2: DeploymentManifestV2["contracts"][DeploymentNetwork]
): NetworkDeployment {
  const { usdc, ...restExpectedState } = v2.expectedState;
  return {
    vaults: {
      USDC: {
        vault: v2.vault,
        blendAdapter: v2.blendAdapter,
        musdc: v2.musdc,
        expectedState: {
          ...restExpectedState,
          asset: usdc,
        },
      },
    },
    defindexAdapter: v2.defindexAdapter,
  };
}

export function migrateManifestV2ToV3(
  v2: DeploymentManifestV2
): DeploymentManifest {
  return deploymentManifestSchema.parse({
    version: 3,
    note: v2.note,
    toolchain: v2.toolchain,
    contracts: {
      testnet: migrateNetworkV2ToV3(v2.contracts.testnet),
      mainnet: migrateNetworkV2ToV3(v2.contracts.mainnet),
    },
  });
}

export function parseDeploymentManifest(input: unknown): DeploymentManifest {
  if (
    typeof input === "object" &&
    input !== null &&
    "version" in input &&
    (input as { version: unknown }).version === 2
  ) {
    const v2 = deploymentManifestV2Schema.parse(input);
    return migrateManifestV2ToV3(v2);
  }
  return deploymentManifestSchema.parse(input);
}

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

export function replaceVaultDeployment(
  manifest: DeploymentManifest,
  network: DeploymentNetwork,
  asset: DeploymentAsset,
  deployment: VaultDeployment,
  defindexAdapter?: DefindexAdapterDeployment | null
): DeploymentManifest {
  const existingNetwork = manifest.contracts[network];
  return deploymentManifestSchema.parse({
    ...manifest,
    contracts: {
      ...manifest.contracts,
      [network]: {
        ...existingNetwork,
        vaults: {
          ...existingNetwork.vaults,
          [asset]: deployment,
        },
        defindexAdapter:
          defindexAdapter !== undefined
            ? defindexAdapter
            : existingNetwork.defindexAdapter,
      },
    },
  });
}

export function manifestVsConstantsMismatches(
  manifest: DeploymentManifest,
  vaultRegistry: Record<
    DeploymentNetwork,
    Partial<Record<DeploymentAsset, VaultRegistryEntry>>
  > = VAULT_REGISTRY,
  contractAddresses: typeof CONTRACT_ADDRESSES = CONTRACT_ADDRESSES
): string[] {
  const mismatches: string[] = [];
  for (const network of DEPLOYMENT_NETWORKS) {
    const networkManifest = manifest.contracts[network];
    const constants = contractAddresses[network];
    const networkRegistry = vaultRegistry[network];

    for (const asset of DEPLOYMENT_ASSETS) {
      const deployment = networkManifest.vaults[asset];
      const registryEntry = networkRegistry[asset];

      if (deployment && !registryEntry) {
        mismatches.push(
          `${network} ${asset}: manifest has deployment (${deployment.vault.address}), but VAULT_REGISTRY.${network}.${asset} is missing`
        );
        continue;
      }
      if (!deployment && registryEntry) {
        mismatches.push(
          `${network} ${asset}: VAULT_REGISTRY.${network}.${asset} has vault (${registryEntry.vault}), but manifest has no deployment`
        );
        continue;
      }
      if (!deployment || !registryEntry) {
        continue;
      }

      const configuredAsset =
        asset === "USDC" ? constants.assets.usdc : constants.assets.eurc;
      const comparisons: Array<[string, string, string]> = [
        ["vault", deployment.vault.address, registryEntry.vault],
        ["asset", deployment.expectedState.asset, configuredAsset],
        ["shareToken", deployment.expectedState.musdc, registryEntry.shareToken],
      ];
      if (asset === "USDC") {
        comparisons.push([
          "Blend pool",
          deployment.blendAdapter.constructorArgs.pool,
          constants.blend.pool,
        ]);
      }

      for (const [label, recorded, configured] of comparisons) {
        if (recorded !== configured) {
          mismatches.push(
            `${network} ${asset} ${label}: manifest has ${recorded}, constants have ${configured}`
          );
        }
      }
    }
  }
  return mismatches;
}
