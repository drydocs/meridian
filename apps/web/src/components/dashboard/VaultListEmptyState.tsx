import { useTranslation } from "react-i18next";
import { ConvergenceGlyph } from "../ui/ConvergenceGlyph";

export type VaultListEmptyStateKind = "no-vaults" | "failure";

export interface VaultListEmptyStateProps {
  /**
   * The kind of empty state to render:
   * - "no-vaults": server returned an empty vault array
   * - "failure": reading vaults failed (network or server error)
   */
  kind: VaultListEmptyStateKind;
  /**
   * Optional callback when user clicks the retry action on failure.
   */
  onRetry?: () => void;
  className?: string;
}

export function VaultListEmptyState({
  kind,
  onRetry,
  className = "",
}: VaultListEmptyStateProps) {
  const { t } = useTranslation();

  if (kind === "failure") {
    return (
      <div
        data-testid="vault-empty-failure"
        role="alert"
        className={`flex flex-col items-center rounded-3xl border border-red-700/40 bg-red-950/30 px-4 py-8 text-center text-paper sm:px-6 ${className}`}
      >
        <div className="mb-5 flex h-28 w-28 items-center justify-center rounded-[2rem] border border-red-700/40 bg-night/70">
          <ConvergenceGlyph kind="break" className="h-20 w-20" />
        </div>
        <h3 className="text-xl font-extrabold tracking-tight text-paper">
          {t("vaultPanel.emptyState.failureTitle", "Failed to load vaults")}
        </h3>
        <p className="mt-2 max-w-xs text-sm text-gray-400">
          {t(
            "vaultPanel.emptyState.failureDescription",
            "We couldn't retrieve the latest vault data. Check your network connection and try again."
          )}
        </p>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            data-testid="vault-empty-retry-button"
            className="mt-5 inline-flex min-h-11 items-center rounded-full border border-gray-600/70 bg-paper/[0.07] px-5 text-sm font-medium text-paper transition-colors duration-150 hover:bg-paper/10 focus-visible:ring-2 focus-visible:ring-settled focus-visible:outline-none"
          >
            {t("common.retry", "Retry")}
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      data-testid="vault-empty-none"
      className={`rounded-2xl border border-gray-800 bg-night-surface/60 px-4 py-6 text-center text-paper sm:px-6 sm:py-8 ${className}`}
    >
      <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-gray-800/80 text-gray-400">
        <svg
          className="h-6 w-6"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          aria-hidden="true"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4"
          />
        </svg>
      </div>
      <h3 className="text-base font-semibold text-paper">
        {t("vaultPanel.emptyState.noVaultsTitle", "No vaults available")}
      </h3>
      <p className="mt-1 text-sm text-gray-400">
        {t(
          "vaultPanel.emptyState.noVaultsDescription",
          "There are currently no active vaults on this network. Please check back later."
        )}
      </p>
    </div>
  );
}
