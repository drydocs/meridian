import type { ReactNode } from "react";

export type NoticeTone = "warning" | "error";

interface NoticeProps {
  tone?: NoticeTone;
  /** `alert` interrupts assistive tech and suits a failure; `status` is polite. */
  role?: "alert" | "status";
  testId?: string;
  className?: string;
  children: ReactNode;
  actionLabel?: string;
  onAction?: () => void;
  actionDisabled?: boolean;
  actionTestId?: string;
}

// One look for every failure and warning in the dashboard: the amber and red
// tints, borders and bordered action button the position and balance errors
// already used, so the vault, position and network notices read as one family.
const TONES: Record<NoticeTone, { box: string; text: string; action: string }> =
  {
    warning: {
      box: "border-amber-800/70 bg-amber-950/20",
      text: "text-amber-300",
      action:
        "border-amber-800/70 text-amber-300 hover:border-amber-700 hover:text-amber-200 focus-visible:ring-amber-500",
    },
    error: {
      box: "border-red-800/70 bg-red-950/20",
      text: "text-red-300",
      action:
        "border-red-800/70 text-red-300 hover:border-red-700 hover:text-red-200 focus-visible:ring-red-500",
    },
  };

export function Notice({
  tone = "warning",
  role = "alert",
  testId,
  className = "",
  children,
  actionLabel,
  onAction,
  actionDisabled = false,
  actionTestId,
}: NoticeProps) {
  const styles = TONES[tone];
  return (
    <div
      role={role}
      data-testid={testId}
      className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3.5 ${styles.box} ${className}`}
    >
      <p className={`min-w-0 flex-1 basis-56 text-sm ${styles.text}`}>
        {children}
      </p>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          disabled={actionDisabled}
          data-testid={actionTestId}
          className={`inline-flex min-h-11 shrink-0 items-center rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:ring-2 focus-visible:outline-none ${styles.action}`}
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}
