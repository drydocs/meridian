import { Suspense, lazy, useState } from "react";
import { useVaults } from "../../hooks/useVaults";
import { usePositions } from "../../hooks/usePositions";
import { useVaultActions } from "../../hooks/useVaultActions";
import { useWalletStore } from "../../store/wallet";
import { useTransactionReviewStore } from "../../store/transactionReview";
import { APP_NETWORK } from "@meridian/shared";
import { useWalletConnect } from "../../hooks/useWalletConnect";
import { useRiskDisclosure } from "../../hooks/useRiskDisclosure";
import { useUsdcBalance } from "../../hooks/useUsdcBalance";
import {
  getWalletConnectSessionTopic,
  getWalletMeta,
  hasAcceptedRiskDisclosure,
} from "../../lib/wallet";
import { PositionSummary } from "./PositionSummary";
import { PositionPnlCard } from "./PositionPnlCard";
import { DepositTab } from "./DepositTab";
import { WithdrawTab, type WithdrawMode } from "./WithdrawTab";
import { RiskDisclosureModal } from "../onboarding/RiskDisclosureModal";
import { PairingDialog } from "../onboarding/PairingDialog";
import { useTranslation } from "react-i18next";
import { PROTOCOL_LABEL } from "../../lib/protocolLabels";
import { formatApy, parseMoneyInput } from "../../lib/format";
import { DataFreshness } from "../ui/DataFreshness";
import { Notice } from "../ui/Notice";
import { ApyDial } from "../ui/ApyDial";
import { ActivityHistory } from "./ActivityHistory";
import { useActivityReconciler } from "../../hooks/useActivityReconciler";
import type { LocalActivity } from "../../store/activity";

// The review only opens when a deposit or withdrawal is built, so its code
// stays out of the initial bundle.
const TransactionSimulationDialog = lazy(() =>
  import("./TransactionSimulationDialog").then((m) => ({
    default: m.TransactionSimulationDialog,
  }))
);

const VaultListEmptyState = lazy(() =>
  import("./VaultListEmptyState").then((m) => ({
    default: m.VaultListEmptyState,
  }))
);

const YieldHistoryChart = lazy(() =>
  import("./YieldHistoryChart").then((m) => ({
    default: m.YieldHistoryChart,
  }))
);

type Tab = "deposit" | "withdraw";

export function VaultPanel() {
  const {
    data,
    isLoading: vaultsLoading,
    dataUpdatedAt: vaultsUpdatedAt,
    isStale: vaultsStale,
    isError: vaultsError,
    refetch: refetchVaults,
  } = useVaults();
  const vaults = data?.vaults;
  const { t, i18n } = useTranslation();
  const { connected, publicKey, walletNetwork } = useWalletStore();
  // An unknown network (wallets that cannot report one) warns but does not
  // block; only a reported, different network disables signing.
  const isNetworkBlocked =
    connected &&
    walletNetwork !== null &&
    walletNetwork !== APP_NETWORK.network;
  const [selectedAsset, setSelectedAsset] = useState<string>(() => {
    const param = new URLSearchParams(window.location.search)
      .get("asset")
      ?.toUpperCase();
    return param || "USDC";
  });
  const availableAssets = vaults
    ? Array.from(new Set(vaults.map((v) => v.asset)))
    : [];
  const activeAsset =
    availableAssets.length > 0 && availableAssets.includes(selectedAsset)
      ? selectedAsset
      : (availableAssets[0] ?? "USDC");
  const {
    balance: availableBalance,
    hasTrustline,
    isError: balanceError,
    refetch: refetchBalance,
  } = useUsdcBalance(activeAsset);
  const {
    handleConnect,
    cancelConnect,
    retryConnect,
    status: connectStatus,
    pairingUri,
    attemptedWalletId,
    showRiskDisclosure,
    acceptRiskDisclosure,
    cancelRiskDisclosure,
  } = useWalletConnect();
  const {
    data: positions = [],
    dataUpdatedAt: positionsUpdatedAt,
    isStale: positionsStale,
    isError: positionsError,
    refetch: refetchPositions,
  } = usePositions(publicKey);
  const {
    deposit,
    withdraw,
    isDepositing,
    isWithdrawing,
    isSigning,
    awaitingMobileWallet,
    cancelPending,
  } = useVaultActions();
  useActivityReconciler();

  const isTouchDevice =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches;
  const walletConnectTopic = isTouchDevice
    ? getWalletConnectSessionTopic()
    : null;
  const openMobileWalletApp = walletConnectTopic
    ? () => {
        window.location.href = `wc:${walletConnectTopic}@2`;
      }
    : undefined;
  const reviewOpen = useTransactionReviewStore((s) => s.request !== null);

  const [tab, setTab] = useState<Tab>("deposit");
  const [amount, setAmount] = useState("");
  // One withdraw mode per vault; a vault with no entry receives an exact USDC
  // amount, the default.
  const [withdrawModes, setWithdrawModes] = useState<
    Record<string, WithdrawMode>
  >({});
  // One withdraw amount per vault, so each position row is independent.
  const [withdrawAmounts, setWithdrawAmounts] = useState<
    Record<string, string>
  >({});
  // Deposit-time gate. useWalletConnect's gate only fires from the connect
  // button, so a wallet already connected elsewhere (e.g. via AdminLogin,
  // which skips the disclosure) would otherwise reach this deposit button
  // with no way to ever see or accept it. Both gates now share the same
  // useRiskDisclosure hook (#814) rather than duplicating its state/logic.
  const depositRiskDisclosure = useRiskDisclosure();

  function onAmountKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const allowed = [
      "Backspace",
      "Delete",
      "Tab",
      "ArrowLeft",
      "ArrowRight",
      "Home",
      "End",
      ".",
      ",",
      " ",
    ];
    if (allowed.includes(e.key) || (e.key >= "0" && e.key <= "9")) return;
    e.preventDefault();
  }

  // Route to the server's recommendation for the active asset: the highest-APY
  // vault Meridian can actually deposit into (excludes display-only protocols
  // and risky pools).
  const recommendedIdForAsset =
    data?.recommendedVaultIds?.[activeAsset] ?? data?.recommendedVaultId;
  const bestVault =
    vaults?.find(
      (v) => v.id === recommendedIdForAsset && v.asset === activeAsset
    ) ??
    vaults?.find((v) => v.asset === activeAsset) ??
    vaults?.find((v) => v.id === data?.recommendedVaultId);
  // Deposits target the recommended vault.
  const position = bestVault
    ? positions.find((p) => p.vaultId === bestVault.id)
    : undefined;
  const hasPosition =
    position && Number.isFinite(position.deposited) && position.deposited > 0;
  // Every position the wallet holds for the active asset is shown and
  // withdrawable, whichever vault is recommended.
  const heldPositions = positions.filter((p) => {
    if (!Number.isFinite(p.deposited) || p.deposited <= 0) return false;
    if (availableAssets.length <= 1) return true;
    const heldVault = vaults?.find((v) => v.id === p.vaultId);
    return !heldVault || heldVault.asset === activeAsset;
  });

  async function handleDeposit() {
    if (!amount || !bestVault) return;
    // Runs the deposit now if already accepted, otherwise once the user
    // accepts the disclosure modal below (#814).
    await depositRiskDisclosure.requireAcceptance(() =>
      executeDeposit(bestVault)
    );
  }

  async function executeDeposit(vault: NonNullable<typeof bestVault>) {
    // Slippage floors are computed in useVaultActions from a fresh on-chain
    // vault state read at tx-build time. Do not derive them from cached
    // position.deposited / position.shares — that share price can lag yield
    // accrual and cause unnecessary SlippageExceeded reverts.
    const ok = await deposit(
      amount,
      vault.id,
      vault.asset,
      undefined,
      hasAcceptedRiskDisclosure()
    );
    if (ok) {
      setAmount("");
      // A successful deposit changes the wallet's USDC balance; refresh
      // so the over-balance guard stops comparing against stale data.
      refetchBalance();
    }
  }

  async function handleWithdraw(held: (typeof positions)[number]) {
    const vault = vaults?.find((v) => v.id === held.vaultId);
    const rawAmount = withdrawAmounts[held.vaultId] ?? "";
    if (!rawAmount || !vault) return;
    const canonicalAmount = parseMoneyInput(rawAmount, i18n.language);
    const mode = withdrawModes[held.vaultId] ?? "usdc";
    if (
      canonicalAmount === null ||
      canonicalAmount === "" ||
      Number(canonicalAmount) > (mode === "usdc" ? held.deposited : held.shares)
    ) {
      return;
    }
    // Withdrawing the whole position's value goes through the shares path, so
    // a full exit burns every share and leaves no dust behind.
    const isFullExit =
      mode === "usdc" &&
      Number(canonicalAmount) >= Number(held.deposited.toFixed(7));
    const ok = isFullExit
      ? await withdraw(
          held.shares.toFixed(7),
          vault.id,
          vault.asset,
          undefined,
          "shares"
        )
      : mode === "usdc"
        ? await withdraw(
            canonicalAmount,
            vault.id,
            vault.asset,
            undefined,
            "usdc"
          )
        : await withdraw(canonicalAmount, vault.id, vault.asset, undefined);
    if (ok) {
      setWithdrawAmounts((prev) => ({ ...prev, [held.vaultId]: "" }));
      refetchBalance();
    }
  }

  function handleTabChange(next: Tab) {
    setTab(next);
    setAmount("");
    setWithdrawAmounts({});
  }

  async function retryActivity(activity: LocalActivity) {
    if (activity.action === "deposit") {
      await deposit(
        activity.amount,
        activity.vaultId,
        activity.asset,
        undefined,
        hasAcceptedRiskDisclosure()
      );
    } else if (heldPositions.some((p) => p.vaultId === activity.vaultId)) {
      // A share-count withdrawal is recorded against mUSDC; anything else was
      // an exact USDC amount.
      if (activity.asset === "mUSDC") {
        await withdraw(activity.amount, activity.vaultId, activity.asset);
      } else {
        await withdraw(
          activity.amount,
          activity.vaultId,
          activity.asset,
          undefined,
          "usdc"
        );
      }
    }
  }

  return (
    <div className="rounded-[2rem] border border-gray-800 bg-deep overflow-hidden">
      {/* Hero — identity + stats */}
      <div className="px-4 pt-6 pb-5 sm:px-7 sm:pt-8 sm:pb-6">
        {availableAssets.length > 1 && (
          <div
            role="group"
            aria-label="Asset selector"
            data-testid="asset-switch"
            className="mb-5 grid grid-cols-2 rounded-full border border-gray-800 bg-night/60 p-1"
          >
            {availableAssets.map((assetCode) => (
              <button
                key={assetCode}
                type="button"
                data-testid={`asset-switch-${assetCode}`}
                aria-pressed={activeAsset === assetCode}
                onClick={() => {
                  if (activeAsset !== assetCode) {
                    setSelectedAsset(assetCode);
                    setAmount("");
                    setWithdrawAmounts({});
                  }
                }}
                className={`min-h-11 rounded-full py-2 text-sm font-semibold transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-settled focus-visible:outline-none ${
                  activeAsset === assetCode
                    ? "bg-paper text-night"
                    : "text-gray-400 hover:text-gray-200"
                }`}
              >
                {assetCode}
              </button>
            ))}
          </div>
        )}
        {/* Stats row or empty state */}
        {vaultsLoading ? (
          <div
            className="flex justify-between"
            data-testid="vault-loading-skeleton"
          >
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="space-y-2">
                <div className="h-3 w-10 bg-gray-800 rounded animate-pulse" />
                <div className="h-8 w-16 bg-gray-800 rounded animate-pulse" />
              </div>
            ))}
          </div>
        ) : vaultsError ? (
          <VaultListEmptyState
            kind="failure"
            onRetry={() => void refetchVaults()}
          />
        ) : !vaults || vaults.length === 0 ? (
          <VaultListEmptyState kind="no-vaults" />
        ) : bestVault ? (
          <div className="space-y-5">
            <div className="grid grid-cols-1 items-center justify-items-center gap-4 sm:grid-cols-2">
              <ApyDial apy={bestVault.apy} className="h-24 w-auto sm:h-28" />
              <div className="text-center">
                <p className="text-xs font-medium text-gray-400 mb-1.5">
                  {t("vaultPanel.apy")}
                </p>
                <div className="flex items-baseline justify-center gap-0.5">
                  <span className="text-5xl font-extrabold text-paper tabular-nums tracking-tight sm:text-6xl">
                    {formatApy(bestVault.apy, i18n.language)}
                  </span>
                  <span className="text-xl font-bold text-settled sm:text-2xl">
                    %
                  </span>
                </div>
                <DataFreshness
                  updatedAt={vaultsUpdatedAt}
                  isStale={vaultsStale}
                  className="mt-2 justify-center"
                />
              </div>
            </div>
          </div>
        ) : (
          <p className="text-sm text-gray-400">
            {t("vaultPanel.noLiveRateData")}
          </p>
        )}
      </div>

      {/* One summary and PnL card per position, each under its own vault */}
      {connected &&
        heldPositions.map((held) => {
          const heldVault = vaults?.find((v) => v.id === held.vaultId);
          return (
            <section
              key={held.vaultId}
              data-testid={`position-${held.vaultId}`}
              aria-label={heldVault?.label ?? held.vaultId}
            >
              <div className="mx-4 mt-5 flex flex-wrap items-center gap-2 sm:mx-7">
                <p className="text-sm font-semibold text-paper">
                  {heldVault?.label ?? held.vaultId}
                </p>
                {heldVault && (
                  <span className="text-xs text-gray-400">
                    {PROTOCOL_LABEL[heldVault.protocol] ?? heldVault.protocol}
                  </span>
                )}
                {held.vaultId === bestVault?.id && (
                  <span className="inline-flex items-center rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-400">
                    {t("vaultPanel.recommended")}
                  </span>
                )}
              </div>
              <PositionSummary
                position={held}
                asset={heldVault?.asset ?? activeAsset}
                lastUpdated={positionsUpdatedAt}
                isStale={positionsStale}
              />
              <PositionPnlCard position={held} />
            </section>
          );
        })}

      {/* Yield history: position value over time, by protocol */}
      {connected && heldPositions.length > 0 && (
        <Suspense
          fallback={
            <div className="mx-4 my-5 h-48 rounded-xl border border-gray-800 bg-gray-900/50 animate-pulse sm:mx-7" />
          }
        >
          <YieldHistoryChart publicKey={publicKey} />
        </Suspense>
      )}

      {/* Position load error — deposit/withdraw stay usable, only the
          position summary is affected. */}
      {connected && positionsError && (
        <Notice
          tone="warning"
          glyph="partial"
          title={t("vaultPanel.positionsErrorTitle")}
          className="mx-4 my-5 sm:mx-7"
          actionLabel={t("common.retry")}
          onAction={() => void refetchPositions()}
        >
          {t("vaultPanel.positionsError")}
        </Notice>
      )}

      {/* Tab switcher */}
      {connected && (
        <div
          role="tablist"
          aria-label={t("vaultPanel.tabs.actions", "Vault actions")}
          className="mx-4 mt-1 grid grid-cols-2 rounded-full border border-gray-800 bg-night/60 p-1 sm:mx-7"
        >
          {(["deposit", "withdraw"] as Tab[]).map((tabId) => (
            <button
              key={tabId}
              role="tab"
              id={`vault-tab-${tabId}`}
              aria-selected={tab === tabId}
              aria-controls={`vault-tabpanel-${tabId}`}
              tabIndex={tab === tabId ? 0 : -1}
              data-testid={`vault-tab-${tabId}`}
              onClick={() => handleTabChange(tabId)}
              onKeyDown={(e) => {
                if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                  e.preventDefault();
                  const nextTab: Tab =
                    tabId === "deposit" ? "withdraw" : "deposit";
                  handleTabChange(nextTab);
                  document.getElementById(`vault-tab-${nextTab}`)?.focus();
                }
              }}
              className={`rounded-full py-3 text-sm font-semibold focus-visible:ring-2 focus-visible:ring-settled focus-visible:outline-none ${
                tab === tabId
                  ? "bg-paper text-night"
                  : "text-gray-400 hover:text-gray-200"
              }`}
            >
              {t(`vaultPanel.${tabId}`)}
            </button>
          ))}
        </div>
      )}

      {/* Action area */}
      <div className="px-4 py-5 sm:px-7 sm:py-6">
        {!connected ? (
          <div className="space-y-4">
            {showRiskDisclosure && (
              <RiskDisclosureModal
                onAccept={acceptRiskDisclosure}
                onCancel={cancelRiskDisclosure}
              />
            )}
            {connectStatus === "pairing" && pairingUri && (
              <PairingDialog uri={pairingUri} onCancel={cancelConnect} />
            )}
            <p className="text-sm text-gray-400 leading-relaxed">
              {t("vaultPanel.connectUSDC")}
            </p>
            {connectStatus === "no-extension" ? (
              <a
                href={getWalletMeta(attemptedWalletId).installUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-center w-full rounded-xl border border-amber-800/70 bg-amber-950/20 hover:border-amber-700 text-amber-400 hover:text-amber-300 text-sm font-medium py-3 transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:outline-none"
              >
                {t("common.installWallet", {
                  name: getWalletMeta(attemptedWalletId).name,
                })}
              </a>
            ) : (
              <>
                <button
                  onClick={() => void handleConnect()}
                  disabled={connectStatus === "connecting"}
                  className="w-full rounded-full bg-settled hover:bg-emerald-400 disabled:bg-gray-800 disabled:text-gray-500 text-night text-base font-semibold min-h-14 transition-colors duration-150 disabled:cursor-not-allowed focus-visible:ring-2 focus-visible:ring-paper focus-visible:outline-none"
                >
                  {connectStatus === "connecting"
                    ? t("common.connecting")
                    : t("common.connectWallet")}
                </button>
                {connectStatus === "connecting" && (
                  <button
                    type="button"
                    data-testid="vault-connect-cancel"
                    onClick={cancelConnect}
                    className="w-full rounded-full border border-gray-600/70 bg-paper/[0.07] text-paper hover:bg-paper/10 text-sm font-medium min-h-11 py-2.5 transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-settled focus-visible:outline-none"
                  >
                    {t("common.cancel")}
                  </button>
                )}
                {connectStatus === "timed-out" && (
                  <div
                    data-testid="vault-connect-timeout"
                    role="status"
                    className="rounded-xl border border-amber-800/70 bg-amber-950/20 p-3 text-xs text-amber-200"
                  >
                    <p className="font-semibold mb-1">
                      {t("walletConnect.timedOut")}
                    </p>
                    <p className="mb-2 leading-snug">
                      {t("walletConnect.timedOutHint")}
                    </p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        data-testid="vault-connect-retry"
                        onClick={retryConnect}
                        className="inline-flex min-h-11 items-center rounded-lg bg-amber-700/60 px-3 py-1.5 font-medium text-amber-100 hover:bg-amber-700 transition-colors duration-150"
                      >
                        {t("common.retry")}
                      </button>
                      <button
                        type="button"
                        data-testid="vault-connect-dismiss"
                        onClick={cancelConnect}
                        className="inline-flex min-h-11 items-center rounded-lg border border-amber-800/70 px-3 py-1.5 text-amber-300 hover:border-amber-700 hover:text-amber-200 transition-colors duration-150"
                      >
                        {t("common.cancel")}
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        ) : (
          <div
            role="tabpanel"
            id={`vault-tabpanel-${tab}`}
            aria-labelledby={`vault-tab-${tab}`}
            tabIndex={0}
            className="outline-none"
          >
            {tab === "deposit" ? (
              <>
                {hasTrustline === false && (
                  <Notice
                    tone="warning"
                    glyph="partial"
                    className="mb-4"
                  >
                    {t(
                      activeAsset === "EURC"
                        ? "errors.missingEurcTrustline"
                        : "errors.missingUsdcTrustline"
                    )}
                  </Notice>
                )}
                {bestVault && (
                  <p
                    data-testid="deposit-target"
                    className="mb-4 rounded-2xl border border-emerald-500/20 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-300"
                  >
                    {t("vaultPanel.depositTarget")} {bestVault.label}
                  </p>
                )}
                <DepositTab
                  amount={amount}
                  onAmountChange={setAmount}
                  onAmountKeyDown={onAmountKeyDown}
                  bestVault={bestVault}
                  position={position}
                  hasPosition={!!hasPosition}
                  isDepositing={isDepositing}
                  isNetworkBlocked={isNetworkBlocked}
                  isSigning={isSigning}
                  onCancel={cancelPending}
                  onSubmit={handleDeposit}
                  availableBalance={availableBalance}
                  isBalanceError={balanceError}
                  onRetryBalance={refetchBalance}
                />
                {isDepositing && awaitingMobileWallet && (
                  <Notice
                    tone="info"
                    glyph="partial"
                    role="status"
                    testId="mobile-wallet-notice"
                    className="mt-4"
                    actionLabel={
                      walletConnectTopic
                        ? t("walletConnect.openWalletApp")
                        : undefined
                    }
                    onAction={openMobileWalletApp}
                  >
                    {t("walletConnect.confirmInWalletApp")}
                  </Notice>
                )}
              </>
            ) : heldPositions.length === 0 ? (
              positionsError ? null : (
                <p className="text-sm text-gray-400 py-2">
                  {t("vaultPanel.position")}
                </p>
              )
            ) : (
              <div className="space-y-6">
                {heldPositions.map((held) => {
                  const heldVault = vaults?.find((v) => v.id === held.vaultId);
                  return (
                    <div key={held.vaultId} className="space-y-3">
                      <p className="text-sm font-semibold text-paper">
                        {heldVault?.label ?? held.vaultId}
                      </p>
                      <WithdrawTab
                        idSuffix={held.vaultId}
                        amount={withdrawAmounts[held.vaultId] ?? ""}
                        mode={withdrawModes[held.vaultId] ?? "usdc"}
                        onModeChange={(next) => {
                          setWithdrawModes((prev) => ({
                            ...prev,
                            [held.vaultId]: next,
                          }));
                          // The two modes use different units, so a typed
                          // amount would change meaning.
                          setWithdrawAmounts((prev) => ({
                            ...prev,
                            [held.vaultId]: "",
                          }));
                        }}
                        onAmountChange={(value) =>
                          setWithdrawAmounts((prev) => ({
                            ...prev,
                            [held.vaultId]: value,
                          }))
                        }
                        onAmountKeyDown={onAmountKeyDown}
                        vault={heldVault}
                        position={held}
                        hasPosition
                        isWithdrawing={isWithdrawing}
                        isNetworkBlocked={isNetworkBlocked}
                        isSigning={isSigning}
                        onCancel={cancelPending}
                        onSubmit={() => void handleWithdraw(held)}
                      />
                    </div>
                  );
                })}
                {isWithdrawing && awaitingMobileWallet && (
                  <Notice
                    tone="info"
                    glyph="partial"
                    role="status"
                    testId="mobile-wallet-notice"
                    actionLabel={
                      walletConnectTopic
                        ? t("walletConnect.openWalletApp")
                        : undefined
                    }
                    onAction={openMobileWalletApp}
                  >
                    {t("walletConnect.confirmInWalletApp")}
                  </Notice>
                )}
              </div>
            )}
          </div>
        )}
        {depositRiskDisclosure.show && (
          <RiskDisclosureModal
            onAccept={() => void depositRiskDisclosure.accept()}
            onCancel={depositRiskDisclosure.cancel}
          />
        )}
        {reviewOpen && (
          <Suspense fallback={null}>
            <TransactionSimulationDialog
              awaitingMobileWallet={awaitingMobileWallet}
            />
          </Suspense>
        )}
      </div>

      {/* Local activity history */}
      {connected && (
        <div className="border-t border-gray-800/50">
          <ActivityHistory onRetry={retryActivity} />
        </div>
      )}
    </div>
  );
}
