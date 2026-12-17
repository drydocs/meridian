import { useTranslation } from "react-i18next";

interface AssetSwitchProps {
  /** Map of asset code -> vault ID for routable Meridian vaults */
  recommendedVaultIds: Record<string, string>;
  /** Currently selected asset code */
  activeAsset: string;
  /** Callback when the asset selection changes */
  onChange: (asset: string) => void;
}

export function AssetSwitch({
  recommendedVaultIds,
  activeAsset,
  onChange,
}: AssetSwitchProps) {
  const { t } = useTranslation();

  const assets = Object.keys(recommendedVaultIds);

  // Only render when there's more than one asset to choose from
  if (assets.length <= 1) return null;

  // Validate the active asset; fall back to the first one if invalid
  const validAsset = assets.includes(activeAsset) ? activeAsset : assets[0];

  function handleKeyDown(e: React.KeyboardEvent<HTMLButtonElement>, asset: string) {
    const index = assets.indexOf(asset);
    let nextIndex = index;

    if (e.key === "ArrowRight") {
      e.preventDefault();
      nextIndex = (index + 1) % assets.length;
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      nextIndex = (index - 1 + assets.length) % assets.length;
    } else if (e.key === "Home") {
      e.preventDefault();
      nextIndex = 0;
    } else if (e.key === "End") {
      e.preventDefault();
      nextIndex = assets.length - 1;
    }

    if (nextIndex !== index) {
      onChange(assets[nextIndex]);
    }
  }

  return (
    <div
      role="radiogroup"
      aria-label={t("vaultPanel.assetSwitch.label", "Select asset")}
      className="mx-4 mt-4 mb-2 sm:mx-7"
      data-testid="asset-switch"
    >
      <div
        className="flex flex-wrap items-center justify-center gap-2"
        role="presentation"
      >
        {assets.map((asset) => (
          <button
            key={asset}
            type="button"
            role="radio"
            aria-checked={validAsset === asset}
            aria-label={asset}
            onClick={() => onChange(asset)}
            onKeyDown={(e) => handleKeyDown(e, asset)}
            data-testid={`asset-switch-${asset}`}
            className={`inline-flex min-h-10 items-center justify-center rounded-full px-4 py-1.5 text-sm font-medium transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:outline-none ${
              validAsset === asset
                ? "bg-settled text-night"
                : "bg-gray-800 text-gray-300 hover:text-paper hover:bg-gray-700"
            }`}
          >
            {asset}
          </button>
        ))}
      </div>
    </div>
  );
}