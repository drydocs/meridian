import type { ReactNode } from "react";
import { ConvergenceGlyph, type GlyphKind } from "./ConvergenceGlyph";

export type NoticeTone = "warning" | "error" | "info";

interface NoticeProps {
  tone?: NoticeTone;
  /** The state glyph drawn from the Meridian mark. */
  glyph: GlyphKind;
  /** `alert` interrupts assistive tech and suits a failure; `status` is polite. */
  role?: "alert" | "status";
  testId?: string;
  className?: string;
  /** A short bold heading above the sentence. */
  title?: string;
  children: ReactNode;
  actionLabel?: string;
  onAction?: () => void;
  actionDisabled?: boolean;
  actionTestId?: string;
}

// One look for every warning and failure in the dashboard: a rounded card with
// the state glyph on its own tile, one sentence, and one pill action. No glow,
// no shadow; the tint and the glyph carry the state.
const TONES: Record<NoticeTone, { box: string; tile: string; rings: string }> =
  {
    warning: {
      box: "border-[color-mix(in_srgb,#f5b544_32%,transparent)] bg-[color-mix(in_srgb,#f5b544_9%,#0b1a30)]",
      tile: "border-[color-mix(in_srgb,#f5b544_38%,transparent)]",
      rings:
        "shadow-[0_0_0_14px_color-mix(in_srgb,#f5b544_6%,transparent),0_0_0_28px_color-mix(in_srgb,#f5b544_4%,transparent)]",
    },
    error: {
      box: "border-[color-mix(in_srgb,#f0686f_32%,transparent)] bg-[color-mix(in_srgb,#f0686f_9%,#0b1a30)]",
      tile: "border-[color-mix(in_srgb,#f0686f_38%,transparent)]",
      rings:
        "shadow-[0_0_0_14px_color-mix(in_srgb,#f0686f_6%,transparent),0_0_0_28px_color-mix(in_srgb,#f0686f_4%,transparent)]",
    },
    info: {
      box: "border-[color-mix(in_srgb,#38bdf8_32%,transparent)] bg-[color-mix(in_srgb,#38bdf8_9%,#0b1a30)]",
      tile: "border-[color-mix(in_srgb,#38bdf8_38%,transparent)]",
      rings:
        "shadow-[0_0_0_14px_color-mix(in_srgb,#38bdf8_6%,transparent),0_0_0_28px_color-mix(in_srgb,#38bdf8_4%,transparent)]",
    },
  };

export function Notice({
  tone = "warning",
  glyph,
  role = "alert",
  testId,
  className = "",
  title,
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
      className={`relative flex items-center gap-3 overflow-hidden rounded-3xl border p-3 pr-4 ${styles.box} ${className}`}
    >
      {/* The mark's arcs echoed behind the card as a silhouette. */}
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute -right-6 -top-8 h-32 w-32 rounded-full ${styles.rings}`}
      />
      <div
        className={`relative flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border bg-night/70 ${styles.tile}`}
      >
        <ConvergenceGlyph kind={glyph} className="h-9 w-9" />
      </div>
      <div className="relative min-w-0 flex-1">
        {title && (
          <p className="mb-0.5 text-[0.9rem] font-bold leading-snug tracking-tight text-paper">
            {title}
          </p>
        )}
        <p className="text-[0.8125rem] leading-snug text-gray-400">
          {children}
        </p>
      </div>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          disabled={actionDisabled}
          data-testid={actionTestId}
          className="relative inline-flex min-h-11 shrink-0 items-center rounded-full border border-gray-600/70 bg-paper/[0.07] px-4 text-sm font-medium text-paper transition-colors duration-150 hover:bg-paper/10 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-settled focus-visible:outline-none"
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}
