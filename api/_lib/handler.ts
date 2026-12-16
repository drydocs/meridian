import type { VercelRequest, VercelResponse } from "@vercel/node";
import { writeLog } from "@meridian/shared/logger";
import {
  applyCors,
  checkRateLimit,
  sendResponse,
  type RateLimitOptions,
} from "./middleware.js";

export { sendResponse };

export interface DefineHandlerOptions {
  /** Route template for logging (e.g., "/api/v1/vaults/{vaultId}") */
  route: string;
  /** HTTP methods allowed. If not specified, all methods pass through to the handler. */
  methods?: string[];
  /** Rate limit options. Set to false to disable rate limiting. */
  rateLimit?: RateLimitOptions | false;
  /** Whether to apply CORS. Defaults to true. */
  cors?: boolean;
  /** Custom method check. If provided, called before rate limiting. Return true if handled (response sent). */
  checkMethod?: (req: VercelRequest, res: VercelResponse) => boolean;
  /** The actual handler logic. Receives req, res after CORS/method/rate-limit checks pass. */
  handler: (req: VercelRequest, res: VercelResponse) => Promise<void>;
}

/**
 * Wraps a Vercel serverless function handler with common middleware:
 * - CORS headers and preflight handling
 * - HTTP method validation
 * - Rate limiting with 503 fallback
 * - Unified access logging on response finish
 *
 * The handler receives the request/response only after all checks pass.
 * It must call sendResponse (or res.status().json()/send()/end()) to send a response.
 *
 * Access log fields (on res.finish):
 * - requestId: X-Request-ID header value or generated UUID
 * - route: The route template (no query string, no path params)
 * - method: HTTP method
 * - status: HTTP status code
 * - durationMs: Request duration in milliseconds
 * - cache: "hit" | "miss" | "bypass" | undefined (set via res.setHeader("X-Cache-Status", ...))
 */
export function defineHandler(options: DefineHandlerOptions) {
  const {
    route,
    methods,
    rateLimit = { route: "read" },
    cors = true,
    checkMethod,
    handler,
  } = options;

  return async function (req: VercelRequest, res: VercelResponse) {
    const startTime = Date.now();
    const requestId = typeof res.getHeader === "function"
      ? (res.getHeader("X-Request-ID") as string | undefined)
      : undefined;

    // 1. Apply CORS (handles preflight OPTIONS)
    if (cors) {
      const handled = applyCors(req, res);
      if (handled) {
        // Preflight handled, log and return
        const durationMs = Date.now() - startTime;
        writeLog("info", "http.request", {
          requestId: requestId ?? "unknown",
          route,
          method: req.method,
          status: res.statusCode,
          durationMs,
          cache: undefined,
        });
        return;
      }
    }

    // 2. Check HTTP method
    if (methods) {
      const allowed = methods.map((m) => m.toUpperCase());
      if (!req.method || !allowed.includes(req.method.toUpperCase())) {
        res.setHeader("Allow", allowed.join(", "));
        sendResponse(req, res, 405, { error: "Method not allowed" });
        const durationMs = Date.now() - startTime;
        writeLog("info", "http.request", {
          requestId: requestId ?? "unknown",
          route,
          method: req.method ?? "UNKNOWN",
          status: 405,
          durationMs,
          cache: undefined,
        });
        return;
      }
    } else if (checkMethod) {
      // Custom method check (e.g., for mixed GET/POST routes)
      const handled = checkMethod(req, res);
      if (handled) {
        const durationMs = Date.now() - startTime;
        writeLog("info", "http.request", {
          requestId: requestId ?? "unknown",
          route,
          method: req.method ?? "UNKNOWN",
          status: res.statusCode,
          durationMs,
          cache: undefined,
        });
        return;
      }
    }

    // 3. Rate limiting
    if (rateLimit !== false) {
      try {
        const allowed = await checkRateLimit(req, res, rateLimit);
        if (!allowed) {
          // Rate limited (429) or strict mode 503 already sent by checkRateLimit
          const durationMs = Date.now() - startTime;
          writeLog("info", "http.request", {
            requestId: requestId ?? "unknown",
            route,
            method: req.method ?? "UNKNOWN",
            status: res.statusCode,
            durationMs,
            cache: undefined,
          });
          return;
        }
      } catch (_err) {
        // Rate limiter unavailable — send 503 and log
        sendResponse(req, res, 503, {
          error: "Rate limiter unavailable; refusing to run",
        });
        const durationMs = Date.now() - startTime;
        writeLog("info", "http.request", {
          requestId: requestId ?? "unknown",
          route,
          method: req.method ?? "UNKNOWN",
          status: 503,
          durationMs,
          cache: undefined,
        });
        return;
      }
    }

    // 4. Call the actual handler
    try {
      await handler(req, res);
    } catch (_err) {
      // Handler threw — send 500 if response not already sent
      if (!res.writableEnded) {
        sendResponse(req, res, 500, { error: "Internal server error" });
      }
    } finally {
      // 5. Log on finish (covers both sync and async responses)
      // Use 'finish' event which fires after response is sent
      const logOnFinish = () => {
        const durationMs = Date.now() - startTime;
        const cacheStatus = typeof res.getHeader === "function"
          ? (res.getHeader("X-Cache-Status") as string | undefined)
          : undefined;
        writeLog("info", "http.request", {
          requestId: requestId ?? "unknown",
          route,
          method: req.method ?? "UNKNOWN",
          status: res.statusCode,
          durationMs,
          cache: cacheStatus,
        });
      };

      if (res.writableEnded) {
        logOnFinish();
      } else if (typeof res.on === "function") {
        res.on("finish", logOnFinish);
      } else {
        // Test mocks may not have 'on' method - log immediately
        logOnFinish();
      }
    }
  };
}

/**
 * Convenience wrapper for read-only GET routes with standard rate limiting.
 */
export function defineReadHandler(
  route: string,
  handler: (req: VercelRequest, res: VercelResponse) => Promise<void>,
  rateLimitRoute: RateLimitOptions["route"] = "read"
) {
  return defineHandler({
    route,
    methods: ["GET"],
    rateLimit: { route: rateLimitRoute },
    handler,
  });
}

/**
 * Convenience wrapper for POST-only routes (tx build/submit).
 */
export function defineWriteHandler(
  route: string,
  handler: (req: VercelRequest, res: VercelResponse) => Promise<void>,
  rateLimitRoute: RateLimitOptions["route"] = "tx-build"
) {
  return defineHandler({
    route,
    methods: ["POST"],
    rateLimit: { route: rateLimitRoute ?? "tx-build" },
    handler,
  });
}

/**
 * Convenience wrapper for keeper/cron routes (GET/POST, no CORS, strict rate limit).
 */
export function defineKeeperHandler(
  route: string,
  handler: (req: VercelRequest, res: VercelResponse) => Promise<void>,
  allowedMethods: string[] = ["GET", "POST"]
) {
  return defineHandler({
    route,
    cors: false,
    checkMethod: (req, res) => {
      if (!req.method || !allowedMethods.includes(req.method.toUpperCase())) {
        res.setHeader("Allow", allowedMethods.join(", "));
        sendResponse(req, res, 405, { error: "Method not allowed" });
        return true;
      }
      return false;
    },
    rateLimit: { route: "keeper", strict: true },
    handler,
  });
}

/**
 * Convenience wrapper for admin routes (GET/POST, rate limited).
 */
export function defineAdminHandler(
  route: string,
  handler: (req: VercelRequest, res: VercelResponse) => Promise<void>,
  allowedMethods: string[] = ["GET", "POST"]
) {
  return defineHandler({
    route,
    checkMethod: (req, res) => {
      if (!req.method || !allowedMethods.includes(req.method.toUpperCase())) {
        res.setHeader("Allow", allowedMethods.join(", "));
        sendResponse(req, res, 405, { error: "Method not allowed" });
        return true;
      }
      return false;
    },
    rateLimit: { route: "admin" },
    handler,
  });
}

/**
 * Convenience wrapper for health routes (GET only, optional rate limit for ready).
 */
export function defineHealthHandler(
  route: string,
  handler: (req: VercelRequest, res: VercelResponse) => Promise<void>,
  rateLimitRoute?: RateLimitOptions["route"]
) {
  return defineHandler({
    route,
    methods: ["GET"],
    rateLimit: rateLimitRoute ? { route: rateLimitRoute } : false,
    handler,
  });
}