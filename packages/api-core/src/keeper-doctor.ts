import { createHash, timingSafeEqual } from "node:crypto";
import {
  consoleLogger,
  isKeeperDoctorTarget,
  redactedErrorMessage,
  runKeeperDoctor,
  type KeeperDoctorOptions,
} from "@meridian/stellar-sdk-helpers";
import type { RouteResult } from "./types";

function safeCompare(a: string, b: string): boolean {
  const digestA = createHash("sha256").update(a).digest();
  const digestB = createHash("sha256").update(b).digest();
  return timingSafeEqual(digestA, digestB);
}

/**
 * Matches api/_lib/middleware.ts's `isCronSecretConfigured`: permissive only
 * for true local dev (no VERCEL_ENV at all); deployed environments require
 * CRON_SECRET.
 */
export function isCronSecretConfiguredEnv(
  env: Record<string, string | undefined> = process.env
): boolean {
  return Boolean(env.CRON_SECRET) || env.VERCEL_ENV === undefined;
}

export function isCronAuthorizationValid(
  authorization: string | undefined,
  env: Record<string, string | undefined> = process.env
): boolean {
  const secret = env.CRON_SECRET;
  if (!secret) return isCronSecretConfiguredEnv(env);
  return safeCompare(authorization ?? "", `Bearer ${secret}`);
}

export interface KeeperDoctorHandlerOptions {
  keeper?: string | string[] | undefined;
  probe?: string | string[] | undefined;
  env?: Record<string, string | undefined>;
  doctorOptions?: Omit<KeeperDoctorOptions, "keeper" | "env" | "probeWebhook">;
}

/**
 * Shared read-only keeper doctor handler used by both the Vercel function
 * (`api/v1/keepers/[action].ts`) and the local Fastify server
 * (`apps/api-local/src/routes/keepers.ts`) so both validate targets and return
 * identical status codes and bodies.
 */
export async function handleGetKeeperDoctor(
  options: KeeperDoctorHandlerOptions = {}
): Promise<RouteResult> {
  const rawKeeper = Array.isArray(options.keeper)
    ? options.keeper[0]
    : options.keeper;
  const keeper = rawKeeper ?? "migration";
  if (!isKeeperDoctorTarget(keeper)) {
    return {
      status: 400,
      body: {
        error:
          "Invalid keeper; expected 'migration', 'accrual', 'alert', 'snapshot', or 'ttl'",
      },
    };
  }

  const rawProbe = Array.isArray(options.probe)
    ? options.probe[0]
    : options.probe;
  const probeWebhook = rawProbe === "webhook";

  try {
    const report = await runKeeperDoctor({
      ...options.doctorOptions,
      keeper,
      env: options.env ?? process.env,
      probeWebhook,
      logger: options.doctorOptions?.logger ?? consoleLogger,
    });
    return {
      status: report.ok ? 200 : 503,
      body: report,
    };
  } catch (err) {
    return {
      status: 500,
      body: { error: redactedErrorMessage(err) },
      error: err,
    };
  }
}
