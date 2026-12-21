import type SignClient from "@walletconnect/sign-client";

type SignClientInstance = InstanceType<typeof SignClient>;

let clientPromise: Promise<SignClientInstance> | null = null;

function resolveProjectId(override?: string): string {
  const raw =
    override !== undefined
      ? override
      : import.meta.env.VITE_WALLETCONNECT_PROJECT_ID;
  return typeof raw === "string" ? raw.trim() : "";
}

/**
 * Reports whether a WalletConnect project ID is configured.
 * Returns false when unset, empty, or whitespace-only.
 */
export function isWalletConnectConfigured(projectId?: string): boolean {
  return resolveProjectId(projectId).length > 0;
}

/**
 * Lazily loads `@walletconnect/sign-client` and returns a singleton initialized
 * SignClient instance. Concurrent calls share the same initialization promise.
 * If initialization rejects, the cached promise is cleared so the next call
 * retries.
 */
export function getSignClient(): Promise<SignClientInstance> {
  if (clientPromise) return clientPromise;

  const projectId = resolveProjectId();
  if (!projectId) {
    return Promise.reject(
      new Error("WalletConnect project ID is not configured")
    );
  }

  const origin =
    typeof window !== "undefined"
      ? window.location.origin
      : "https://usemeridian.vercel.app";

  const pending = import("@walletconnect/sign-client")
    .then((mod) => {
      const Client = mod.default ?? mod.SignClient;
      return Client.init({
        projectId,
        metadata: {
          name: "Meridian",
          description: "Stablecoin yield on Stellar",
          url: origin,
          icons: [`${origin}/app/favicon-180x180.png`],
        },
      });
    })
    .catch((err) => {
      if (clientPromise === pending) {
        clientPromise = null;
      }
      throw err;
    });

  clientPromise = pending;
  return pending;
}

/** Clears the cached SignClient promise (for unit tests). */
export function resetSignClientForTesting(): void {
  clientPromise = null;
}
