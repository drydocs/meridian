import { DEFAULT_ALLOWED_ORIGIN } from "./constants";

/**
 * Parse the `ALLOWED_ORIGIN` setting into a list of origins. The value is a
 * single origin or a comma-separated list. Unset falls back to the default
 * origin; wildcards and an empty list are rejected so a misconfiguration fails
 * at startup instead of silently opening or closing the API to browsers.
 */
export function parseAllowedOrigins(
  raw: string | undefined = DEFAULT_ALLOWED_ORIGIN
): string[] {
  const origins = raw
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  if (origins.length === 0) {
    throw new Error("ALLOWED_ORIGIN must list at least one origin");
  }
  const wildcard = origins.find((origin) => origin.includes("*"));
  if (wildcard !== undefined) {
    throw new Error(
      `ALLOWED_ORIGIN contains wildcard "${wildcard}" which is not permitted`
    );
  }
  return origins;
}
