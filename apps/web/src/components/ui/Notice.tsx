import type { ReactNode } from "react";
import { ConvergenceGlyph, type GlyphKind } from "./ConvergenceGlyph";

export type NoticeTone = "warning" | "error";

interface NoticeProps {
  tone?: NoticeTone;
  /** The state glyph drawn from the Meridian mark. */
  glyph: GlyphKind;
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

// One look for every warning and failure in the dashboard: a rounded card with
// the state glyph on its own tile, one sentence, and one pill action. No glow,
// no shadow; the tint and the glyph carry the state.
const TONES: Record<NoticeTone, { box: string; tile: string }> = {
  warning: {
    box: "border-amber-700/40 bg-amber-950/30",
    tile: "border-amber-700/40",
  },
  error: {
    box: "border-red-700/40 bg-red-950/30",
    tile: "border-red-700/40",
  },
};

export function Notice({
  tone = "warning",
  glyph,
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
      className={`flex items-center gap-3 rounded-3xl border p-3 pr-4 ${styles.box} ${className}`}
    >
      <div
        className={`flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border bg-night/70 ${styles.tile}`}
      >
        <ConvergenceGlyph kind={glyph} className="h-9 w-9" />
      </div>
      <p className="min-w-0 flex-1 text-sm leading-snug text-gray-200">
        {children}
      </p>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          disabled={actionDisabled}
          data-testid={actionTestId}
          className="inline-flex min-h-11 shrink-0 items-center rounded-full border border-gray-600/70 bg-paper/[0.07] px-4 text-sm font-medium text-paper transition-colors duration-150 hover:bg-paper/10 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-settled focus-visible:outline-none"
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}
