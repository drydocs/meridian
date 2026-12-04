import type { ReactNode } from "react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { AlertCircle, Lock, LockOpen } from "lucide-react";
import { useTranslation } from "react-i18next";
import { shortenAddress } from "@meridian/shared";
import { useWalletStore } from "../store/wallet";
import { useWalletConnect } from "../hooks/useWalletConnect";
import { AdminDashboard } from "./AdminDashboard";
import {
  clearAdminToken,
  getAdminToken,
  loginAsAdmin,
  onAdminSessionChange,
} from "../lib/adminSession";
import { getSelectedWalletId, getWalletAdapter } from "../lib/wallet";

type LoginState = "idle" | "signing" | "blocked" | "error" | "allowed";
type ApiError = Error & { status?: number };

const PRIMARY_BUTTON =
  "w-full rounded-lg bg-emerald-700 hover:bg-emerald-600 px-6 py-3 font-semibold text-white disabled:bg-gray-800 disabled:text-gray-500 disabled:cursor-not-allowed transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:outline-none";
const SECONDARY_BUTTON =
  "w-full rounded-lg border border-gray-700 px-6 py-3 font-semibold text-gray-200 hover:border-gray-600 hover:text-paper transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:outline-none";

export function AdminLogin() {
  const { t } = useTranslation();
  const { publicKey, connected, disconnect } = useWalletStore();
  const { handleConnect, status: connectStatus } = useWalletConnect({
    skipRiskDisclosure: true, // this isn't a deposit
  });
  const sessionToken = useSyncExternalStore(
    onAdminSessionChange,
    getAdminToken,
    () => null
  );
  // Keyed by the public key the attempt was made for, so a wallet switch reads
  // as "not signed in yet" during render instead of needing a reset effect.
  const [login, setLogin] = useState<{
    key: string | null;
    state: LoginState;
    error: string | null;
  }>({ key: null, state: "idle", error: null });
  const adapter = getWalletAdapter(getSelectedWalletId());

  // A session belongs to one wallet; switching wallets drops it.
  useEffect(() => {
    clearAdminToken();
  }, [publicKey]);

  const state = login.key === publicKey ? login.state : "idle";
  const error = login.key === publicKey ? login.error : null;

  const signIn = async () => {
    if (!publicKey) return;
    setLogin({ key: publicKey, state: "signing", error: null });
    try {
      await loginAsAdmin(publicKey, adapter);
      setLogin({ key: publicKey, state: "allowed", error: null });
    } catch (cause) {
      const err = cause as ApiError;
      if (err.status === 401 || err.status === 403) {
        setLogin({ key: publicKey, state: "blocked", error: null });
      } else {
        setLogin({ key: publicKey, state: "error", error: err.message });
      }
    }
  };

  if (!connected || !publicKey) {
    return (
      <Shell icon={<LockOpen className="h-5 w-5 text-gray-400" />}>
        <h1 className="text-xl font-bold text-paper">{t("admin.access")}</h1>
        <p className="mt-2 text-sm text-gray-400">{t("admin.connectPrompt")}</p>
        <button
          onClick={() => void handleConnect()}
          disabled={connectStatus === "connecting"}
          className={`mt-6 ${PRIMARY_BUTTON}`}
        >
          {t("common.connectWallet")}
        </button>
      </Shell>
    );
  }

  if (state === "allowed" && sessionToken) {
    return (
      <div className="min-h-[100dvh] bg-night text-paper">
        <AdminDashboard />
      </div>
    );
  }

  if (state === "blocked") {
    return (
      <Shell
        icon={<Lock className="h-5 w-5 text-red-400" />}
        iconClassName="bg-red-500/10"
      >
        <h1 className="text-xl font-bold text-paper">
          {t("admin.notAuthorized")}
        </h1>
        <Address address={publicKey} label={t("admin.connected")} />
        <button onClick={disconnect} className={`mt-3 ${SECONDARY_BUTTON}`}>
          {t("admin.switchWallet")}
        </button>
      </Shell>
    );
  }

  return (
    <Shell
      icon={<AlertCircle className="h-5 w-5 text-amber-400" />}
      iconClassName="bg-amber-500/10"
    >
      <h1 className="text-xl font-bold text-paper">{t("admin.title")}</h1>
      <Address address={publicKey} label={t("admin.connected")} />
      {error && <p className="mt-4 text-sm text-amber-400">{error}</p>}
      {!adapter.signMessage && (
        <p className="mt-4 text-sm text-amber-400">
          {t("admin.walletCannotSign")}
        </p>
      )}
      <div className="mt-4 flex flex-col gap-2">
        <button
          onClick={() => void signIn()}
          disabled={state === "signing" || !adapter.signMessage}
          className={PRIMARY_BUTTON}
        >
          {state === "signing" ? t("admin.signing") : t("admin.signIn")}
        </button>
        <button onClick={disconnect} className={SECONDARY_BUTTON}>
          {t("admin.switchWallet")}
        </button>
      </div>
    </Shell>
  );
}

function Address({ address, label }: { address: string; label: string }) {
  return (
    <div className="mt-6 flex items-center justify-between rounded-lg bg-night px-4 py-3 text-sm">
      <span className="text-xs font-medium tracking-wide text-gray-400 uppercase">
        {label}
      </span>
      <span className="font-mono text-gray-300">{shortenAddress(address)}</span>
    </div>
  );
}

function Shell({
  icon,
  iconClassName = "bg-gray-800",
  children,
}: {
  icon: ReactNode;
  iconClassName?: string;
  children: ReactNode;
}) {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="flex items-center justify-center min-h-[100dvh] bg-night outline-none"
    >
      <div className="w-full max-w-md rounded-xl border border-gray-800 bg-deep p-8 text-center">
        <div
          className={`mx-auto mb-5 flex h-12 w-12 items-center justify-center rounded-lg ${iconClassName}`}
        >
          {icon}
        </div>
        {children}
      </div>
    </main>
  );
}
