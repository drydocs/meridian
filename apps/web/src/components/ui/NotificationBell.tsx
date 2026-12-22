import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import {
  ArrowDownToLine,
  ArrowRightLeft,
  ArrowUpFromLine,
  Bell,
  CheckCircle2,
  ExternalLink,
  PauseCircle,
  PlayCircle,
  ShieldAlert,
  SlidersHorizontal,
} from "lucide-react";
import type {
  NotificationKind,
  NotificationSeverity,
} from "@meridian/stellar-sdk-helpers";
import { APP_NETWORK } from "@meridian/shared";
import {
  resolveNotificationAccount,
  useNotificationsStore,
} from "../../store/notifications";
import { useWalletStore } from "../../store/wallet";
import { useVaults } from "../../hooks/useVaults";
import {
  formatNotification,
  formatNotificationTime,
  type VaultLookupItem,
} from "../../lib/formatNotification";
import { getTransactionExplorerUrl } from "../../lib/explorer";

const POPOVER_ID = "notification-popover";
const MAX_POPOVER_ITEMS = 10;

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

const KIND_ICON: Record<
  NotificationKind,
  ComponentType<{ size?: number; className?: string }>
> = {
  vault_paused: PauseCircle,
  vault_resumed: PlayCircle,
  migration_started: ArrowRightLeft,
  migration_completed: CheckCircle2,
  adapter_changed: SlidersHorizontal,
  admin_changed: ShieldAlert,
  deposit_confirmed: ArrowDownToLine,
  withdraw_confirmed: ArrowUpFromLine,
};

const SEVERITY_ICON_CLASS: Record<NotificationSeverity, string> = {
  info: "text-emerald-300",
  warning: "text-amber-300",
  critical: "text-red-300",
};

const SEVERITY_BADGE_CLASS: Record<NotificationSeverity, string> = {
  info: "border-emerald-500/30 bg-emerald-950/60 text-emerald-300",
  warning: "border-amber-500/30 bg-amber-950/60 text-amber-300",
  critical: "border-red-500/40 bg-red-950/70 text-red-300",
};

interface PopoverPosition {
  top: number;
  right: number;
}

export interface NotificationBellProps {
  /** Optional vault list override (defaults to the React Query vault cache). */
  vaults?: ReadonlyArray<VaultLookupItem>;
}

export function NotificationBell({
  vaults: vaultsProp,
}: NotificationBellProps) {
  const { t, i18n } = useTranslation();
  const { connected, publicKey: walletPublicKey } = useWalletStore();
  const publicKey = connected ? walletPublicKey : null;
  const accountKey = resolveNotificationAccount(publicKey);
  const bucket = useNotificationsStore((s) => s.accounts[accountKey]);
  const markRead = useNotificationsStore((s) => s.markRead);
  const markAllRead = useNotificationsStore((s) => s.markAllRead);
  const { data: vaultsData } = useVaults();

  const notifications = useMemo(() => bucket?.items ?? [], [bucket]);
  const readIds = useMemo(() => bucket?.readIds ?? [], [bucket]);
  const vaults = vaultsProp ?? vaultsData?.vaults;

  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<PopoverPosition>({
    top: 64,
    right: 16,
  });
  const [announcement, setAnnouncement] = useState("");

  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const seenCriticalIdsRef = useRef<Set<string> | null>(null);

  const readIdSet = useMemo(() => new Set(readIds), [readIds]);

  const unreadCount = useMemo(
    () =>
      notifications.reduce((acc, n) => acc + (readIdSet.has(n.id) ? 0 : 1), 0),
    [notifications, readIdSet]
  );

  const hasUnreadCritical = useMemo(
    () =>
      notifications.some(
        (n) => n.severity === "critical" && !readIdSet.has(n.id)
      ),
    [notifications, readIdSet]
  );

  const recentNotifications = useMemo(
    () => notifications.slice(0, MAX_POPOVER_ITEMS),
    [notifications]
  );

  const badgeText = unreadCount > 9 ? "9+" : String(unreadCount);

  const bellAriaLabel = t("notifications.bellAriaLabel", {
    count: unreadCount,
    defaultValue:
      unreadCount === 0
        ? "Notifications, no unread"
        : `Notifications, ${unreadCount} unread`,
  });

  // Announce newly arrived unread critical notifications in a polite live region.
  useEffect(() => {
    const unreadCritical = notifications.filter(
      (n) => n.severity === "critical" && !readIdSet.has(n.id)
    );

    if (seenCriticalIdsRef.current === null) {
      seenCriticalIdsRef.current = new Set(unreadCritical.map((n) => n.id));
      return;
    }

    const newlyArrived = unreadCritical.find(
      (n) => !seenCriticalIdsRef.current!.has(n.id)
    );

    for (const item of unreadCritical) {
      seenCriticalIdsRef.current.add(item.id);
    }

    if (newlyArrived) {
      const formatted = formatNotification(newlyArrived, t, {
        vaults,
        locale: i18n.language,
      });
      setAnnouncement(
        t("notifications.criticalAnnouncement", {
          title: formatted.title,
          body: formatted.body,
          defaultValue: `Critical alert. ${formatted.title}. ${formatted.body}`,
        })
      );
    }
  }, [notifications, readIdSet, t, vaults, i18n.language]);

  const updatePosition = useCallback(() => {
    const button = buttonRef.current;
    if (!button) return;
    const rect = button.getBoundingClientRect();
    setPosition({
      top: Math.round(rect.bottom + 8),
      right: Math.max(12, Math.round(window.innerWidth - rect.right)),
    });
  }, []);

  const closePopover = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) {
      buttonRef.current?.focus();
    }
  }, []);

  // Keep popover anchored to the bell button and move focus into it on open.
  useEffect(() => {
    if (!open) return;

    updatePosition();

    const popover = popoverRef.current;
    const firstFocusable =
      popover?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
    (firstFocusable ?? popover)?.focus();

    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open, updatePosition]);

  // Close on Escape (anywhere in document) and outside click.
  useEffect(() => {
    if (!open) return;

    function handleMouseDown(event: MouseEvent) {
      const target = event.target as Node | null;
      if (
        target &&
        (popoverRef.current?.contains(target) ||
          buttonRef.current?.contains(target))
      ) {
        return;
      }
      closePopover(false);
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closePopover(true);
      }
    }

    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, closePopover]);

  const handlePopoverKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const popover = popoverRef.current;
    if (!popover) return;
    const focusable = Array.from(
      popover.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
    );
    if (focusable.length === 0) return;

    const currentIndex = focusable.indexOf(
      document.activeElement as HTMLElement
    );
    event.preventDefault();
    if (event.key === "ArrowDown") {
      const nextIndex =
        currentIndex < 0 ? 0 : (currentIndex + 1) % focusable.length;
      focusable[nextIndex].focus();
    } else {
      const prevIndex =
        currentIndex <= 0 ? focusable.length - 1 : currentIndex - 1;
      focusable[prevIndex].focus();
    }
  };

  const buttonToneClass = hasUnreadCritical
    ? "border-red-500/70 bg-red-950/70 text-red-200 hover:border-red-400 hover:text-red-100"
    : "border-gray-700 bg-paper/[0.04] text-gray-300 hover:text-paper hover:border-gray-600";

  const badgeToneClass = hasUnreadCritical
    ? "bg-red-700 text-white"
    : "bg-emerald-700 text-white";

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        data-testid="notification-bell"
        data-critical={hasUnreadCritical ? "true" : "false"}
        aria-label={bellAriaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? POPOVER_ID : undefined}
        onClick={() => {
          if (open) {
            closePopover(true);
          } else {
            updatePosition();
            setOpen(true);
          }
        }}
        className={`relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-settled focus-visible:outline-none ${buttonToneClass}`}
      >
        <Bell size={18} aria-hidden="true" />
        {unreadCount > 0 && (
          <span
            data-testid="notification-badge"
            aria-hidden="true"
            className={`absolute -right-0.5 -top-0.5 inline-flex min-h-5 min-w-5 items-center justify-center rounded-full px-1 text-[11px] font-bold leading-none ${badgeToneClass}`}
          >
            {badgeText}
          </span>
        )}
      </button>

      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="notification-live-region"
        className="sr-only"
      >
        {announcement}
      </div>

      {open &&
        createPortal(
          <div
            ref={popoverRef}
            id={POPOVER_ID}
            role="dialog"
            aria-labelledby="notification-popover-title"
            data-testid="notification-popover"
            tabIndex={-1}
            onKeyDown={handlePopoverKeyDown}
            style={{ top: `${position.top}px`, right: `${position.right}px` }}
            className="fixed z-50 w-80 max-w-[calc(100vw-1.5rem)] sm:w-96 rounded-2xl border border-gray-700/80 bg-deep text-paper shadow-2xl outline-none"
          >
            <div className="flex items-center justify-between gap-2 border-b border-gray-800 px-4 py-3">
              <h2
                id="notification-popover-title"
                className="text-sm font-semibold text-paper"
              >
                {t("notifications.title", { defaultValue: "Notifications" })}
              </h2>
              <button
                type="button"
                data-testid="notification-mark-all-read"
                disabled={unreadCount === 0}
                onClick={() => markAllRead(publicKey)}
                className="inline-flex min-h-9 items-center rounded-lg px-2 py-1 text-xs font-medium text-emerald-300 hover:bg-paper/[0.06] hover:text-emerald-200 disabled:cursor-not-allowed disabled:text-gray-400 disabled:hover:bg-transparent transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-settled focus-visible:outline-none"
              >
                {t("notifications.markAllRead", {
                  defaultValue: "Mark all as read",
                })}
              </button>
            </div>

            {recentNotifications.length === 0 ? (
              <div
                data-testid="notification-empty"
                className="px-4 py-8 text-center text-sm text-gray-300"
              >
                {t("notifications.empty", {
                  defaultValue: "No notifications yet.",
                })}
              </div>
            ) : (
              <ul
                data-testid="notification-list"
                className="max-h-96 divide-y divide-gray-800/80 overflow-y-auto"
              >
                {recentNotifications.map((item) => {
                  const isUnread = !readIdSet.has(item.id);
                  const Icon = KIND_ICON[item.kind] ?? Bell;
                  const formatted = formatNotification(item, t, {
                    vaults,
                    locale: i18n.language,
                  });
                  const relativeTime = formatNotificationTime(
                    item.timestamp,
                    t,
                    i18n.language
                  );
                  const explorerUrl = item.txHash
                    ? getTransactionExplorerUrl(
                        APP_NETWORK.network,
                        item.txHash
                      )
                    : null;

                  return (
                    <li
                      key={item.id}
                      data-testid="notification-item"
                      data-unread={isUnread ? "true" : "false"}
                      className={`px-4 py-3 transition-colors duration-150 ${
                        isUnread ? "bg-paper/[0.04]" : ""
                      }`}
                    >
                      <div className="flex items-start gap-3">
                        <span
                          aria-hidden="true"
                          className={`mt-0.5 shrink-0 ${SEVERITY_ICON_CLASS[item.severity]}`}
                        >
                          <Icon size={16} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => markRead(publicKey, item.id)}
                              className="min-w-0 text-left text-sm font-semibold text-paper hover:text-emerald-300 focus-visible:ring-2 focus-visible:ring-settled focus-visible:outline-none rounded"
                            >
                              {formatted.title}
                            </button>
                            <span
                              className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium ${SEVERITY_BADGE_CLASS[item.severity]}`}
                            >
                              {formatted.severityLabel}
                            </span>
                          </div>
                          <p className="mt-1 text-xs leading-relaxed text-gray-300 break-words">
                            {formatted.body}
                          </p>
                          <div className="mt-2 flex items-center justify-between gap-2 text-xs text-gray-400">
                            <span>{relativeTime}</span>
                            {explorerUrl && (
                              <a
                                href={explorerUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={() => markRead(publicKey, item.id)}
                                className="inline-flex items-center gap-1 font-medium text-blue-300 hover:text-blue-200 focus-visible:ring-2 focus-visible:ring-settled focus-visible:outline-none rounded"
                              >
                                <span>
                                  {t("notifications.viewTx", {
                                    defaultValue: "View tx",
                                  })}
                                </span>
                                <ExternalLink size={12} aria-hidden="true" />
                              </a>
                            )}
                          </div>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            <div className="border-t border-gray-800 px-4 py-2.5 text-center">
              <a
                href="/app/notifications"
                data-testid="notification-view-all"
                className="inline-flex min-h-9 w-full items-center justify-center rounded-lg text-xs font-semibold text-blue-300 hover:bg-paper/[0.06] hover:text-blue-200 transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-settled focus-visible:outline-none"
              >
                {t("notifications.viewAll", { defaultValue: "View all" })}
              </a>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
