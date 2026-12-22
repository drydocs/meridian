import type { VercelRequest, VercelResponse } from "@vercel/node";
import { defineHandler } from "../_lib/handler.js";
import { checkRateLimit, applyCors, sendResponse } from "../_lib/middleware.js";

const MAX_BODY_BYTES = 8 * 1024;
const MAX_REPORTS_PER_REQUEST = 5;

export const config = {
  api: {
    bodyParser: false,
  },
};

interface CspViolation {
  directive: string;
  disposition: "enforce" | "report";
  statusCode?: number;
}

class PayloadTooLargeError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readDirective(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const directive = value.trim().split(/\s+/, 1)[0];
  if (!directive) return undefined;
  return /^[a-z][a-z0-9-]{0,63}$/i.test(directive) ? directive : undefined;
}

function normalizeViolation(value: unknown): CspViolation | undefined {
  if (!isRecord(value)) return undefined;
  const directive = readDirective(
    value.effectiveDirective ??
      value["effective-directive"] ??
      value.violatedDirective ??
      value["violated-directive"]
  );
  if (!directive) return undefined;

  if (
    value.disposition !== undefined &&
    value.disposition !== "report" &&
    value.disposition !== "enforce"
  ) {
    return undefined;
  }
  const disposition = value.disposition === "enforce" ? "enforce" : "report";
  const rawStatusCode = value.statusCode ?? value["status-code"];
  const statusCode =
    typeof rawStatusCode === "number" &&
    Number.isInteger(rawStatusCode) &&
    rawStatusCode >= 0 &&
    rawStatusCode <= 599
      ? rawStatusCode
      : undefined;

  return {
    directive,
    disposition,
    ...(statusCode === undefined ? {} : { statusCode }),
  };
}

function normalizeReports(value: unknown): CspViolation[] | undefined {
  if (Array.isArray(value)) {
    if (value.length === 0 || value.length > MAX_REPORTS_PER_REQUEST) {
      return undefined;
    }
    const violations: CspViolation[] = [];
    for (const entry of value) {
      if (!isRecord(entry) || entry.type !== "csp-violation") return undefined;
      const violation = normalizeViolation(entry.body);
      if (!violation) return undefined;
      violations.push(violation);
    }
    return violations;
  }

  if (!isRecord(value)) return undefined;
  const legacyReport = value["csp-report"];
  if (legacyReport === undefined) return undefined;
  const violation = normalizeViolation(legacyReport);
  return violation ? [violation] : undefined;
}

async function readRequestBody(req: VercelRequest): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.byteLength;
    if (size > MAX_BODY_BYTES) throw new PayloadTooLargeError();
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

async function handleCspReport(
  req: VercelRequest,
  res: VercelResponse
): Promise<void> {
  res.setHeader("Cache-Control", "no-store");

  // Apply security headers (like applyCors does)
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader(
    "Strict-Transport-Security",
    "max-age=63072000; includeSubDomains; preload"
  );
  res.setHeader("Content-Security-Policy", "default-src 'none'");

  // CORS for every method; preflight is answered here.
  if (applyCors(req, res)) return;

  // Rate limiting - reports are not fund-moving, so this route is not strict,
  // and it gets its own bucket so violation reports never spend the budget of /tx/* routes.
  try {
    if (!(await checkRateLimit(req, res, { bucket: "csp-report" }))) return;
  } catch {
    sendResponse(req, res, 503, { error: "Report service unavailable" });
    return;
  }

  const [mediaType] =
    headerValue(req.headers["content-type"])?.split(";") ?? [];
  const contentType = mediaType?.trim().toLowerCase();
  if (
    contentType !== "application/csp-report" &&
    contentType !== "application/reports+json" &&
    contentType !== "application/json"
  ) {
    sendResponse(req, res, 415, { error: "Unsupported media type" });
    return;
  }

  const contentLength = Number(headerValue(req.headers["content-length"]));
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    sendResponse(req, res, 413, {
      error: "Report payload too large",
      code: "PAYLOAD_TOO_LARGE",
    });
    return;
  }

  let body: string;
  try {
    body = await readRequestBody(req);
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      sendResponse(req, res, 413, {
        error: "Report payload too large",
        code: "PAYLOAD_TOO_LARGE",
      });
      return;
    }
    sendResponse(req, res, 400, { error: "Invalid report payload" });
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    sendResponse(req, res, 400, { error: "Invalid report payload" });
    return;
  }

  const reports = normalizeReports(parsed);
  if (!reports) {
    sendResponse(req, res, 400, { error: "Invalid CSP report" });
    return;
  }

  for (const report of reports) {
    console.info("[csp-report]", report);
  }
  res.status(204).end();
}

export default defineHandler({
  route: "/api/v1/csp-report",
  cors: false, // CORS and preflight are applied inside the handler
  checkMethod: (req, res) => {
    if (req.method === "POST" || req.method === "OPTIONS") return false;
    res.setHeader("Allow", "POST");
    sendResponse(req, res, 405, { error: "Method not allowed" });
    return true;
  },
  rateLimit: false, // Handled manually inside handler for custom bucket
  handler: handleCspReport,
});
