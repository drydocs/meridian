import type { ScenarioFormValues } from "./scenario-form";
import { parseScenario } from "@meridian/strategies";

/** The shape of the decoded URL state. */
export interface DecodedUrlState {
  /** The active view. */
  readonly view: "single-run" | "history" | "comparison";
  /** Form values for the single-run view, if present. */
  readonly formValues?: ScenarioFormValues;
  /** Whether the hash was malformed and defaults were used. */
  readonly fallback: boolean;
}

/** Encodes the active view and optional form values into a location hash. */
export function encodeState(
  view: "single-run" | "history" | "comparison",
  formValues?: ScenarioFormValues
): string {
  if (view !== "single-run" || formValues === undefined) {
    return `#/view/${view}`;
  }
  const json = JSON.stringify(formValues);
  const base64 = btoa(json)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "");
  return `#/view/${view}?s=${base64}`;
}

/** Decodes a location hash into view and form values. */
export function decodeState(hash: string): DecodedUrlState {
  // Default fallback state
  const fallback: DecodedUrlState = {
    view: "single-run",
    fallback: true,
  };

  if (!hash.startsWith("#/view/")) {
    return fallback;
  }

  const withoutHash = hash.slice(1);
  const [pathPart, searchPart] = withoutHash.split("?", 2);
  if (!pathPart) {
    return fallback;
  }
  const view = pathPart.slice(6) as "single-run" | "history" | "comparison";

  if (!["single-run", "history", "comparison"].includes(view)) {
    return fallback;
  }

  if (view !== "single-run") {
    return { view, fallback: false };
  }

  // Parse the s parameter for single-run view
  if (!searchPart?.startsWith("s=")) {
    return { view, fallback: true };
  }

  const base64 = searchPart.slice(2);
  try {
    // Restore base64url to standard base64
    let normalized = base64.replace(/-/g, "+").replace(/_/g, "/");
    // Add padding if needed
    const padding = normalized.length % 4;
    if (padding !== 0) {
      normalized += "=".repeat(4 - padding);
    }
    const json = atob(normalized);
    const parsed = JSON.parse(json);

    // Validate by parsing through the engine's parseScenario
    // We only need to check that it's a valid scenario structure
    const scenarioInput = {
      window: {
        start: parsed.windowStart?.trim(),
        end: parsed.windowEnd?.trim(),
        step: parsed.windowStep?.trim(),
      },
      assets: parsed.assets
        ?.split(",")
        .map((a: string) => a.trim())
        .filter((a: string) => a.length > 0),
      source: {
        price: parsed.priceSource,
        rate: parsed.rateSource,
      },
      startingCapital: parsed.startingCapital?.trim(),
      strategy: {
        id: parsed.strategyId?.trim(),
        version: parsed.strategyVersion?.trim(),
        params:
          parsed.paramsText
            ? parseParamLines(parsed.paramsText)
            : Object.fromEntries(
                Object.entries(parsed.params ?? {}).map(([k, v]) => [
                  k,
                  String(v).trim(),
                ])
              ),
      },
      seed: parsed.seed,
    };

    parseScenario(scenarioInput);

    return {
      view,
      formValues: parsed as ScenarioFormValues,
      fallback: false,
    };
  } catch {
    return fallback;
  }
}

/** Parses free-form `key=value` lines for a strategy without param labels. */
function parseParamLines(text: string): Record<string, string> {
  const params: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const separator = trimmed.indexOf("=");
    if (separator === -1) {
      params[trimmed] = "";
    } else {
      params[trimmed.slice(0, separator).trim()] = trimmed
        .slice(separator + 1)
        .trim();
    }
  }
  return params;
}