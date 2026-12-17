import { BRAND_COLORS } from "@meridian/brand";

// The dial's outer arc fills up to this APY. A vault above it fills the arc.
export const APY_DIAL_MAX = 15;

const point = (radius: number, fraction: number) => {
  const angle = Math.PI * (1 - fraction);
  return `${100 + radius * Math.cos(angle)} ${100 - radius * Math.sin(angle)}`;
};

const rail = (radius: number) =>
  `M${100 - radius} 100 A${radius} ${radius} 0 0 1 ${100 + radius} 100`;

/**
 * Three concentric rails on the mark's radii with the APY filled on the outer
 * one and the landing dot at the centre. Decorative: the number beside it is
 * the accessible value.
 */
export function ApyDial({
  apy,
  className = "h-24 w-auto",
}: {
  apy: number;
  className?: string;
}) {
  const fraction = Number.isFinite(apy)
    ? Math.min(Math.max(apy / APY_DIAL_MAX, 0), 1)
    : 0;
  return (
    <svg
      viewBox="0 0 200 104"
      className={className}
      fill="none"
      aria-hidden="true"
      data-testid="apy-dial"
    >
      {[90, 74, 58].map((radius) => (
        <path
          key={radius}
          d={rail(radius)}
          stroke="rgba(240,244,255,0.09)"
          strokeWidth={7}
          strokeLinecap="round"
        />
      ))}
      {fraction > 0 && (
        <path
          d={`M10 100 A90 90 0 0 1 ${point(90, fraction)}`}
          stroke={BRAND_COLORS.settled}
          strokeWidth={7}
          strokeLinecap="round"
          data-testid="apy-dial-fill"
        />
      )}
      {fraction > 0 && (
        <path
          d={`M26 100 A74 74 0 0 1 ${point(74, fraction * 0.7)}`}
          stroke={BRAND_COLORS.entry}
          strokeWidth={7}
          strokeLinecap="round"
          data-testid="apy-dial-entry"
        />
      )}
      <circle cx="100" cy="92" r="9" fill={BRAND_COLORS.settled} />
    </svg>
  );
}
