import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient, setQueryClient } from "./lib/queryClient";
import { VaultPanel } from "./components/dashboard/VaultPanel";
import { WalletConnect } from "./components/onboarding/WalletConnect";
import { NotificationBell } from "./components/ui/NotificationBell";
import { Toasts } from "./components/ui/Toasts";
import { ErrorBoundary } from "./components/ui/ErrorBoundary";
import { APP_NETWORK } from "@meridian/shared";
import { useWalletStore } from "./store/wallet";
import { useDocumentLanguage } from "./hooks/useDocumentLanguage";
import { useMediaQuery } from "./hooks/useMediaQuery";
import { useTranslation } from "react-i18next";
import { NotFound } from "./pages/NotFound";
import { useConnectivity } from "./hooks/useConnectivity";
import { getSelectedWalletId } from "./lib/wallet";
import { useToastStore } from "./store/toast";
import i18n from "./i18n";
import { useNotificationPolling } from "./hooks/useNotificationPolling";

// The banner only matters on a mismatch, so its code stays out of the initial
// bundle and loads when the gate below first renders it.
const NetworkMismatchBanner = lazy(() =>
  import("./components/ui/NetworkMismatchBanner").then((m) => ({
    default: m.NetworkMismatchBanner,
  }))
);

function NetworkMismatchGate() {
  const { connected, walletNetwork } = useWalletStore();
  if (!connected || walletNetwork === APP_NETWORK.network) return null;
  return (
    <Suspense fallback={null}>
      <NetworkMismatchBanner />
    </Suspense>
  );
}

const AdminLogin = lazy(() =>
  import("./pages/AdminLogin").then((m) => ({ default: m.AdminLogin }))
);

const StatusPage = lazy(() =>
  import("./pages/StatusPage").then((m) => ({ default: m.StatusPage }))
);

const ActivityPage = lazy(() =>
  import("./pages/ActivityPage").then((m) => ({ default: m.ActivityPage }))
);

function NotificationPoller() {
  useNotificationPolling();
  return null;
}

const queryClient = createQueryClient();
setQueryClient(queryClient);

function OfflineBanner({ online }: { online: boolean }) {
  const { t } = useTranslation();
  if (online) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="sticky top-0 z-50 bg-amber-900 text-amber-100 text-sm text-center py-2 px-4"
    >
      {t("status.offlineBanner")}
    </div>
  );
}

type AppRoute = "admin" | "status" | "activity" | "dashboard" | "notFound";

// No router dependency for a few extra routes: the app has a handful of
// pages, and pulling in react-router for a couple of static path splits
// would be a heavier change than the admin dashboard itself (#615) needs.
//
// The public dashboard and status page stay under /app/*, which the existing
// Vercel rewrite serves from /app/index.html. Admin is canonical at /admin;
// the legacy /app/admin path is also recognized if Vercel's redirect is not
// applied before the SPA loads.
function isAdminRoute(pathname: string): boolean {
  return (
    pathname === "/admin" ||
    pathname.startsWith("/admin/") ||
    pathname === "/app/admin" ||
    pathname.startsWith("/app/admin/")
  );
}

function isStatusRoute(pathname: string): boolean {
  return pathname.startsWith("/app/status");
}

function isActivityRoute(pathname: string): boolean {
  return pathname === "/app/activity" || pathname.startsWith("/app/activity/");
}

// The SPA is served under /app/; only the dashboard root is a real page there.
// Anything else (an unknown /app/* path or any other unmatched route) renders
// the 404 page instead of silently falling back to the dashboard.
function isDashboardRoute(pathname: string): boolean {
  return pathname === "/app" || pathname === "/app/";
}

function resolveRoute(pathname: string): AppRoute {
  if (isAdminRoute(pathname)) return "admin";
  if (isStatusRoute(pathname)) return "status";
  if (isActivityRoute(pathname)) return "activity";
  if (isDashboardRoute(pathname)) return "dashboard";
  return "notFound";
}

function Dashboard({ online }: { online: boolean }) {
  const { t, i18n } = useTranslation();
  const showWatermark = useMediaQuery("(min-width: 768px)");
  const [resetKey, setResetKey] = useState(0);
  const toggleLanguage = useCallback(() => {
    const newLang = i18n.language === "en" ? "fr" : "en";
    i18n.changeLanguage(newLang);
    localStorage.setItem("language", newLang);
  }, [i18n]);

  return (
    <div className="dashboard-shell relative min-h-[100dvh] bg-night text-paper overflow-x-clip">
      {showWatermark && (
        <svg
          aria-hidden="true"
          data-testid="dashboard-watermark"
          viewBox="4 4 32 17"
          fill="none"
          className="pointer-events-none fixed left-[6vw] top-1/2 z-0 h-[170vh] w-auto max-w-none -translate-y-1/2 opacity-[0.055]"
        >
          <defs>
            <linearGradient
              id="app-bg-convergence"
              x1="34"
              y1="20"
              x2="17"
              y2="17"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="var(--color-entry)" />
              <stop offset="100%" stopColor="var(--color-settled)" />
            </linearGradient>
          </defs>
          <path
            d="M34 20 A14 14 0 0 0 6 20 A11 11 0 0 1 28 20 A8 8 0 0 0 12 20 A5 5 0 0 1 22 20"
            stroke="url(#app-bg-convergence)"
            strokeWidth="2.25"
            strokeLinecap="butt"
          />
          <circle cx="17" cy="17.3" r="2.6" fill="url(#app-bg-convergence)" />
        </svg>
      )}

      <header className="sticky top-0 z-50 pt-safe">
        <div className="max-w-xl mx-auto px-safe sm:px-6 pt-2 sm:pt-4">
          <div className="flex items-center justify-between gap-2 rounded-full border border-gray-700/80 bg-deep/95 py-2 pl-5 pr-2 backdrop-blur-sm">
            <div className="flex items-center gap-1 sm:gap-4">
              <span className="font-extrabold text-base sm:text-lg tracking-tight text-paper">
                {t("header.title")}
              </span>
              <a
                href="/app/activity"
                className="hidden min-h-11 min-w-11 items-center justify-center px-1 text-xs font-medium text-gray-300 hover:text-paper focus-visible:ring-2 focus-visible:ring-settled focus-visible:outline-none rounded sm:inline-flex"
              >
                {t("header.activity")}
              </a>
            </div>
            <div className="flex min-w-0 items-center justify-end gap-2">
              <WalletConnect />
              <NotificationBell />
              <button
                onClick={toggleLanguage}
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-gray-700 bg-paper/[0.04] text-xs font-semibold text-gray-300 hover:text-paper hover:border-gray-600 transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-settled focus-visible:outline-none"
              >
                {i18n.language === "en" ? "FR" : "EN"}
              </button>
            </div>
          </div>
        </div>
      </header>

      <OfflineBanner online={online} />

      <main
        id="main-content"
        tabIndex={-1}
        className="relative z-10 max-w-xl mx-auto px-safe sm:px-6 pt-4 sm:pt-6 pb-safe sm:pb-10 outline-none"
      >
        <h1 className="sr-only">{t("header.title")}</h1>
        <a
          href="/app/activity"
          className="mb-2 inline-flex min-h-11 min-w-11 items-center rounded text-sm font-medium text-gray-300 hover:text-paper focus-visible:ring-2 focus-visible:ring-settled focus-visible:outline-none sm:hidden"
        >
          {t("header.activity")}
        </a>
        <div className="mb-4 empty:hidden">
          <NetworkMismatchGate />
        </div>
        <ErrorBoundary showHome onReset={() => setResetKey((k) => k + 1)}>
          <div key={resetKey}>
            <VaultPanel />
          </div>
        </ErrorBoundary>
      </main>
    </div>
  );
}

export default function App() {
  const online = useConnectivity(queryClient);
  const { t } = useTranslation();
  useDocumentLanguage();
  const [pathname, setPathname] = useState(() => window.location.pathname);
  const lastPathnameRef = useRef(pathname);

  useEffect(() => {
    const revalidate = () => void useWalletStore.getState().revalidate();
    revalidate();
    // Re-check authorization when the window regains focus. Freighter opens
    // as an extension popup (separate window), so the page loses focus while
    // the popup is open and regains it when it closes — this catches revoked
    // site access without requiring a page reload.
    window.addEventListener("focus", revalidate);
    return () => window.removeEventListener("focus", revalidate);
  }, []);

  // Subscribe to WalletConnect session lifecycle events when the user is
  // connected through WalletConnect. Unsubscribes on disconnect and unmount
  // (#1597). Only WalletConnect sessions need this; other wallets use the
  // window-focus revalidation path above.
  const { connected } = useWalletStore();
  useEffect(() => {
    if (!connected || getSelectedWalletId() !== "walletconnect") return;

    let cancelled = false;
    let unsubscribe: (() => void) | null = null;

    void import("./lib/walletconnect/client").then(({ subscribeToSession }) => {
      if (cancelled) return;
      void subscribeToSession({
        onDelete: () => {
          useWalletStore.getState().disconnect();
          const msg =
            (i18n.isInitialized
              ? i18n.t("walletConnect.walletDisconnected")
              : null) ?? "Wallet Disconnected";
          useToastStore.getState().push("info", msg);
        },
        onExpire: () => {
          useWalletStore.getState().disconnect();
          const msg =
            (i18n.isInitialized
              ? i18n.t("walletConnect.walletDisconnected")
              : null) ?? "Wallet Disconnected";
          useToastStore.getState().push("info", msg);
        },
        onUpdate: () => {
          void useWalletStore.getState().revalidate();
        },
      }).then((unsub) => {
        if (cancelled) {
          unsub();
        } else {
          unsubscribe = unsub;
        }
      });
    });

    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [connected]);

  useEffect(() => {
    const handlePopState = () => setPathname(window.location.pathname);
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  const route = resolveRoute(pathname);

  useEffect(() => {
    document.title = t(`a11y.titles.${route}`);
  }, [route, t]);

  useEffect(() => {
    // Compare with the last handled pathname instead of a "has mounted" flag,
    // so React StrictMode's second effect run on first load does not move
    // focus off the skip link.
    if (lastPathnameRef.current === pathname) return;
    lastPathnameRef.current = pathname;

    const activeDialog = document.querySelector(
      '[role="dialog"][aria-modal="true"]'
    );
    if (activeDialog && activeDialog.contains(document.activeElement)) {
      return;
    }

    const target =
      document.querySelector<HTMLElement>("#main-content h1, main h1, h1") ??
      document.getElementById("main-content");
    if (!target) return;

    if (!target.hasAttribute("tabindex")) {
      target.setAttribute("tabindex", "-1");
    }
    target.focus();
  }, [pathname]);

  const handleSkipToMain = useCallback(
    (event: React.MouseEvent<HTMLAnchorElement>) => {
      const main = document.getElementById("main-content");
      if (!main) return;
      event.preventDefault();
      if (!main.hasAttribute("tabindex")) {
        main.setAttribute("tabindex", "-1");
      }
      main.focus();
    },
    []
  );

  const [pageResetKey, setPageResetKey] = useState(0);

  const rawPage =
    route === "admin" ? (
      <Suspense
        fallback={
          <div className="min-h-[100dvh] bg-night text-paper flex items-center justify-center">
            <div className="h-8 w-8 animate-spin rounded-full border-2 border-emerald-500 border-t-transparent" />
          </div>
        }
      >
        <div className="mx-auto max-w-xl px-4 pt-4 empty:hidden">
          <NetworkMismatchGate />
        </div>
        <AdminLogin />
      </Suspense>
    ) : route === "status" ? (
      <Suspense
        fallback={
          <div className="min-h-[100dvh] bg-night text-paper flex items-center justify-center">
            <div className="h-8 w-8 animate-spin rounded-full border-2 border-emerald-500 border-t-transparent" />
          </div>
        }
      >
        <StatusPage />
      </Suspense>
    ) : route === "activity" ? (
      <Suspense
        fallback={
          <div className="min-h-[100dvh] bg-night text-paper flex items-center justify-center">
            <div className="h-8 w-8 animate-spin rounded-full border-2 border-emerald-500 border-t-transparent" />
          </div>
        }
      >
        <ActivityPage />
      </Suspense>
    ) : route === "dashboard" ? (
      <Dashboard online={online} />
    ) : (
      <NotFound />
    );

  const page = (
    <ErrorBoundary showHome onReset={() => setPageResetKey((k) => k + 1)}>
      <div key={pageResetKey}>{rawPage}</div>
    </ErrorBoundary>
  );

  return (
    <QueryClientProvider client={queryClient}>
      <NotificationPoller />
      <a
        href="#main-content"
        onClick={handleSkipToMain}
        className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:px-4 focus:py-2 focus:bg-emerald-700 focus:text-white focus:rounded-md focus:shadow-lg focus:outline-none focus:ring-2 focus:ring-emerald-400 font-medium text-sm"
      >
        {t("common.skipToContent")}
      </a>
      {page}
      <Toasts />
    </QueryClientProvider>
  );
}
