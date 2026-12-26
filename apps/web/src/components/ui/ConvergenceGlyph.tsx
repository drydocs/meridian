import { BRAND_COLORS } from "@meridian/brand";

export type GlyphKind = "settled" | "partial" | "offset" | "break";

// A state is drawn with the Meridian mark's own geometry: arcs that share one
// baseline and land on one dot. Settled closes all of them, partial leaves the
// outer arc as a dotted trace, offset shifts two sets so they no longer share a
// horizon (wallet and app disagree), and broken stops the outer arc short of
// the baseline and leaves the dot hollow.
const SETTLED = BRAND_COLORS.settled;
const ENTRY = BRAND_COLORS.entry;
const DRIFT = "#f5b544";
const BREAK = "#f0686f";

const arc = (cx: number, r: number, y = 20) =>
  `M${cx - r} ${y} A${r} ${r} 0 0 1 ${cx + r} ${y}`;

export function ConvergenceGlyph({
  kind,
  className = "h-10 w-10",
}: {
  kind: GlyphKind;
  className?: string;
}) {
  const sw = 2.25;
  if (kind === "offset") {
    return (
      <svg
        viewBox="2 2 36 21"
        className={className}
        fill="none"
        aria-hidden="true"
      >
        <path d={arc(15, 11, 21)} stroke={ENTRY} strokeWidth={sw} />
        <path d={arc(15, 8, 21)} stroke={ENTRY} strokeWidth={sw} />
        <path d={arc(25, 11, 15)} stroke={DRIFT} strokeWidth={sw} />
        <path d={arc(25, 8, 15)} stroke={DRIFT} strokeWidth={sw} />
      </svg>
    );
  }
  const color =
    kind === "settled" ? SETTLED : kind === "partial" ? DRIFT : BREAK;
  return (
    <svg
      viewBox="4 4 32 19"
      className={className}
      fill="none"
      aria-hidden="true"
    >
      {kind === "break" ? (
        <path d="M6 20 A14 14 0 0 1 27.2 8" stroke={color} strokeWidth={sw} />
      ) : kind === "partial" ? (
        <path
          d={arc(20, 14)}
          stroke={color}
          strokeWidth={1.4}
          strokeDasharray="1.2 3.2"
          opacity={0.6}
        />
      ) : (
        <path d={arc(20, 14)} stroke={color} strokeWidth={sw} />
      )}
      <path
        d={arc(20, 11)}
        stroke={color}
        strokeWidth={sw}
        opacity={kind === "break" ? 0.55 : 1}
      />
      <path
        d={arc(20, 8)}
        stroke={color}
        strokeWidth={sw}
        opacity={kind === "break" ? 0.55 : 1}
      />
      {kind === "break" ? (
        <circle cx="20" cy="17.2" r="2.1" stroke={color} strokeWidth={1.6} />
      ) : (
        <circle cx="20" cy="17.2" r="2.4" fill={color} />
      )}
    </svg>
  );
}
