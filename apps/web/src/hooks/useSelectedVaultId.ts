import { useSyncExternalStore } from "react";

export const DEFAULT_VAULT_ID = "meridian-usdc";

// pushState fires no event of its own, so the setter announces the change.
const CHANGE_EVENT = "meridian:vaultchange";

function subscribe(onChange: () => void): () => void {
  window.addEventListener("popstate", onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("popstate", onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

function getVaultIdFromUrl(): string | null {
  return new URLSearchParams(window.location.search).get("vault");
}

function selectVault(vaultId: string): void {
  const params = new URLSearchParams(window.location.search);
  params.set("vault", vaultId);
  window.history.pushState(
    {},
    "",
    `${window.location.pathname}?${params.toString()}`
  );
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

/**
 * The admin dashboard's selected vault, held in the `?vault=` query parameter
 * so every reader stays in step with the selector and with back/forward.
 * Falls back to the Meridian vault when the parameter is missing, or names a
 * vault that is not in `vaults` once the list has loaded.
 */
export function useSelectedVaultId(
  vaults: ReadonlyArray<{ id: string }> | undefined
): [string, (vaultId: string) => void] {
  const urlVaultId = useSyncExternalStore(subscribe, getVaultIdFromUrl);
  const selected =
    urlVaultId && (!vaults || vaults.some((v) => v.id === urlVaultId))
      ? urlVaultId
      : DEFAULT_VAULT_ID;
  return [selected, selectVault];
}
