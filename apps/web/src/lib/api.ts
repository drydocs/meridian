import type {
  ApiVault,
  GovernanceMigration,
  GovernanceState,
  PositionInfo,
  TreasurySummary,
  VaultEvent,
} from "@meridian/stellar-sdk-helpers";
import {
  reportError,
  scrubSensitiveText,
  type ApiErrorContext,
} from "./errorReporter";
import { clearAdminToken, getAdminToken } from "./adminSession";

export type { ApiVault };
export type ApiPosition = PositionInfo;
export type {
  TreasuryFeeRow,
  TreasurySummary,
} from "@meridian/stellar-sdk-helpers";

/** The governance read with the server's check of the target adapter added. */
export type AdminGovernanceState = Omit<GovernanceState, "migration"> & {
  migration:
    | (GovernanceMigration & {
        /** False when the target is not a configured MERIDIAN_ADAPTER_*. */
        adapterRecognised: boolean;
      })
    | null;
};

export interface KeeperHealthEntry {
  id: "accrual" | "migration" | "alert" | "snapshot" | "ttl";
  intervalMs: number;
  lastSuccessMs: number | null;
  healthy: boolean;
}

export interface VaultSnapshot {
  vaultId: string;
  protocol: string;
  value: number;
  earned: number;
}

export interface PositionSnapshot {
  /** Capture time, epoch ms. */
  timestamp: number;
  totalValue: number;
  totalEarned: number;
  vaults: VaultSnapshot[];
}

import {
  AdminChallengeResponseSchema,
  AdminHistoryResponseSchema,
  AdminVerifyResponseSchema,
  KeeperHealthResponseSchema,
  PositionHistoryResponseSchema,
  PositionsResponseSchema,
  QuoteResponseSchema,
  SimulatedTransactionResponseSchema,
  TrustlineTransactionResponseSchema,
  UnsignedTransactionResponseSchema,
  VaultDetailResponseSchema,
  VaultListResponseSchema,
} from "@meridian/shared";
import type {
  AdminChallengeResponse,
  AdminHistoryResponse,
  AdminVerifyResponse,
  KeeperHealthResponse,
  PositionHistoryResponse,
  PositionsResponse,
  QuoteResponse,
  SimulatedTransactionResponse,
  TrustlineTransactionResponse,
  UnsignedTransactionResponse,
  VaultDetailResponse,
  VaultListResponse,
} from "@meridian/shared";

export interface VaultState {
  protocol: string;
  adapterId: string;
  totalShares: number;
  totalAssets: number;
  paused: boolean;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;

export type SerializedVaultEvent = DistributiveOmit<VaultEvent, "timestamp"> & {
  timestamp?: string | Date | null;
};

export interface VaultEventsResponse {
  vaultId?: string;
  events: SerializedVaultEvent[];
  nextCursor?: string | null;
  latestLedger?: number | null;
}

export interface GetVaultEventsParams {
  vaultId: string;
  fromLedger?: number;
  account?: string;
}

const API_BASE = import.meta.env.VITE_API_URL ?? "";

export class ApiRequestError extends Error {
  /** Machine-readable error code the API sent, such as `TX_EXPIRED`. */
  readonly code: string | undefined;
  /** Decoded transaction result the API sent with `TX_FAILED`. */
  readonly resultCode: string | undefined;

  constructor(
    message: string,
    readonly context: ApiErrorContext,
    extra: { code?: string | undefined; resultCode?: string | undefined } = {}
  ) {
    super(message);
    this.name = "ApiRequestError";
    this.code = extra.code;
    this.resultCode = extra.resultCode;
  }
}

/** True when an HTTP client error should fail immediately without retrying. */
export function isClientError(error: unknown): boolean {
  if (!(error instanceof ApiRequestError)) return false;
  const status = error.context.status;
  return status !== null && status >= 400 && status < 500;
}

/** True when an API failure indicates that the request could not reach a server. */
export function isNetworkError(error: unknown): boolean {
  if (error instanceof ApiRequestError) return error.context.status === null;
  return (
    error instanceof TypeError ||
    (error instanceof DOMException && error.name === "TimeoutError")
  );
}

function apiPath(path: string): string {
  try {
    return scrubSensitiveText(
      new URL(path, API_BASE || window.location.origin).pathname
    );
  } catch {
    return scrubSensitiveText(path.split("?")[0]);
  }
}

function httpErrorCategory(status: number): ApiErrorContext["category"] {
  if (status >= 400 && status < 500) {
    return "http_client_error";
  }
  if (status >= 500) {
    return "http_server_error";
  }
  return "http_error";
}

/**
 * Parse and validate a response body against a Zod schema.
 * Throws ApiRequestError with category http_server_error on failure.
 */
async function parseResponse<T>(
  path: string,
  method: string,
  schema: z.ZodSchema<T>,
  body: unknown
): Promise<T> {
  const result = schema.safeParse(body);
  if (!result.success) {
    const apiError = new ApiRequestError(
      `Response validation failed: ${result.error.message}`,
      {
        method,
        path: apiPath(path),
        status: 200, // The HTTP request succeeded, but the body is malformed
        category: "http_server_error",
      }
    );
    reportError(apiError, { category: "api", api: apiError.context });
    throw apiError;
  }
  return result.data;
}

async function apiFetch<T>(
  path: string,
  init?: RequestInit,
  responseSchema?: z.ZodSchema<T>
): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  const headers = new Headers(init?.headers);
  headers.set("Content-Type", "application/json");
  const token = getAdminToken();
  if (path.startsWith("/api/v1/admin/") && token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      signal: AbortSignal.timeout(15_000),
      ...init,
      headers,
    });
  } catch (error) {
    const category =
      error instanceof Error && error.name === "TimeoutError"
        ? "timeout"
        : "network_error";
    const apiError = new ApiRequestError(
      error instanceof Error ? error.message : "API request failed",
      {
        method,
        path: apiPath(path),
        status: null,
        category,
      }
    );
    reportError(apiError, { category: "api", api: apiError.context });
    throw apiError;
  }

  if (!res.ok) {
    const body: unknown = await res.json().catch(() => null);
    let msg = res.statusText;
    let code: string | undefined;
    let resultCode: string | undefined;
    if (body !== null && typeof body === "object") {
      const b = body as Record<string, unknown>;
      if (typeof b.error === "string") {
        msg = b.error;
      } else if (typeof b.error === "object" && b.error !== null) {
        const errObj = b.error as Record<string, unknown>;
        if (typeof errObj.message === "string") {
          msg = errObj.message;
        }
        if (typeof errObj.code === "string") code = errObj.code;
      } else if (typeof b.message === "string") {
        msg = b.message;
      }
      if (code === undefined && typeof b.code === "string") code = b.code;
      if (typeof b.resultCode === "string") resultCode = b.resultCode;
    }
    msg = msg || `Request failed (${res.status})`;
    if (
      path.startsWith("/api/v1/admin/") &&
      (res.status === 401 || res.status === 403)
    ) {
      clearAdminToken();
    }
    const apiError = new ApiRequestError(
      msg,
      {
        method,
        path: apiPath(path),
        status: res.status,
        category: httpErrorCategory(res.status),
      },
      { code, resultCode }
    );
    (apiError as ApiRequestError & { status?: number }).status = res.status;
    reportError(apiError, { category: "api", api: apiError.context });
    throw apiError;
  }

  const json = await res.json();
  if (responseSchema) {
    return parseResponse(path, method, responseSchema, json);
  }
  return json as T;
}

// Import zod for the schemas used in apiFetch
import { z } from "zod";

export const api = {
  getVaults: () =>
    apiFetch<VaultListResponse>(
      "/api/v1/vaults",
      undefined,
      VaultListResponseSchema
    ),

  getVaultById: (vaultId: string) =>
    apiFetch<VaultDetailResponse>(
      `/api/v1/vaults/${encodeURIComponent(vaultId)}`,
      undefined,
      VaultDetailResponseSchema
    ),

  getPositions: (publicKey: string) =>
    apiFetch<PositionsResponse>(
      `/api/v1/positions/${publicKey}`,
      undefined,
      PositionsResponseSchema
    ),

  getPositionHistory: (publicKey: string, days: number) =>
    apiFetch<PositionHistoryResponse>(
      `/api/v1/positions/${publicKey}/history?days=${days}`,
      undefined,
      PositionHistoryResponseSchema
    ),

  addTrustline: (walletAddress: string) =>
    apiFetch<TrustlineTransactionResponse>(
      "/api/v1/tx/add-trustline",
      {
        method: "POST",
        body: JSON.stringify({ walletAddress }),
      },
      TrustlineTransactionResponseSchema
    ),

  buildDeposit: (body: {
    walletAddress: string;
    vaultId: string;
    amount: string;
    min_shares_out?: string;
    riskAcknowledged: true;
  }) =>
    apiFetch<SimulatedTransactionResponse>(
      "/api/v1/tx/deposit",
      {
        method: "POST",
        body: JSON.stringify(body),
      },
      SimulatedTransactionResponseSchema
    ),

  buildWithdraw: (body: {
    walletAddress: string;
    vaultId: string;
    shares: string;
    min_usdc_out?: string;
  }) =>
    apiFetch<SimulatedTransactionResponse>(
      "/api/v1/tx/withdraw",
      {
        method: "POST",
        body: JSON.stringify(body),
      },
      SimulatedTransactionResponseSchema
    ),

  buildWithdrawAssets: (body: {
    walletAddress: string;
    vaultId: string;
    assets: string;
    max_shares_in?: string;
  }) =>
    apiFetch<SimulatedTransactionResponse>(
      "/api/v1/tx/withdraw-assets",
      {
        method: "POST",
        body: JSON.stringify(body),
      },
      SimulatedTransactionResponseSchema
    ),

  quoteDeposit: (body: {
    walletAddress: string;
    vaultId: string;
    amount: string;
  }) =>
    apiFetch<QuoteResponse>(
      "/api/v1/tx/quote",
      {
        method: "POST",
        body: JSON.stringify({ action: "deposit", ...body }),
      },
      QuoteResponseSchema
    ),

  quoteWithdraw: (body: {
    walletAddress: string;
    vaultId: string;
    shares: string;
  }) =>
    apiFetch<QuoteResponse>(
      "/api/v1/tx/quote",
      {
        method: "POST",
        body: JSON.stringify({ action: "withdraw", ...body }),
      },
      QuoteResponseSchema
    ),

  quoteWithdrawAssets: (body: {
    walletAddress: string;
    vaultId: string;
    assets: string;
  }) =>
    apiFetch<QuoteResponse>(
      "/api/v1/tx/quote",
      {
        method: "POST",
        body: JSON.stringify({ action: "withdraw_assets", ...body }),
      },
      QuoteResponseSchema
    ),

  buildSetPaused: (body: {
    walletAddress: string;
    vaultId: string;
    paused: boolean;
  }) =>
    apiFetch<UnsignedTransactionResponse>(
      "/api/v1/tx/set-paused",
      {
        method: "POST",
        body: JSON.stringify(body),
      },
      UnsignedTransactionResponseSchema
    ),

  submitTx: (body: { xdr: string }) =>
    apiFetch<{
      hash: string;
      status?: "SUCCESS" | "PENDING" | "OUTCOME_UNKNOWN";
      code?: "TRANSACTION_OUTCOME_UNKNOWN";
      ledger?: number;
    }>("/api/v1/tx/submit", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  getTxStatus: (hash: string) =>
    apiFetch<{
      status: "SUCCESS" | "FAILED" | "NOT_FOUND";
      hash: string;
    }>(`/api/v1/tx/${encodeURIComponent(hash)}`),
  getKeeperHealth: () =>
    apiFetch<KeeperHealthResponse>(
      "/api/v1/keepers/health",
      undefined,
      KeeperHealthResponseSchema
    ),
  getReadiness: () => apiFetch<{ status: string }>("/api/v1/health/ready"),
  getPublicVaultState: () => apiFetch<VaultState>("/api/v1/vaults?view=state"),
  getVaultState: () => apiFetch<VaultState>("/api/v1/admin/vault-state"),
  getGovernanceState: () =>
    apiFetch<AdminGovernanceState>("/api/v1/admin/governance"),
  buildCancelMigration: (body: { walletAddress: string; vaultId: string }) =>
    apiFetch<{ xdr: string; fee: string }>("/api/v1/tx/cancel-migration", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  getTreasurySummary: (cursor?: string) =>
    apiFetch<TreasurySummary>(
      cursor === undefined
        ? "/api/v1/admin/treasury"
        : `/api/v1/admin/treasury?cursor=${encodeURIComponent(cursor)}`
    ),
  createAdminChallenge: (address: string) =>
    apiFetch<AdminChallengeResponse>(
      "/api/v1/admin/challenge",
      {
        method: "POST",
        body: JSON.stringify({ address }),
      },
      AdminChallengeResponseSchema
    ),

  verifyAdminChallenge: (body: {
    address: string;
    challenge: string;
    signature: string;
  }) =>
    apiFetch<AdminVerifyResponse>(
      "/api/v1/admin/verify",
      {
        method: "POST",
        body: JSON.stringify(body),
      },
      AdminVerifyResponseSchema
    ),

  getAdminHistory: (vaultId: string) =>
    apiFetch<AdminHistoryResponse>(
      `/api/v1/admin/history?vaultId=${encodeURIComponent(vaultId)}`,
      undefined,
      AdminHistoryResponseSchema
    ),

  getPublicAdminHistory: (vaultId: string) =>
    apiFetch<{
      vaultId: string;
      contractId: string;
      actions: Array<{
        id: string;
        type: string;
        timestamp: string;
        transactionHash: string;
        sourceAccount: string;
        summary: string;
        details: Record<string, unknown>;
      }>;
      updatedAt: string;
    }>(`/api/v1/vaults?view=history&vaultId=${encodeURIComponent(vaultId)}`),
  getVaultEvents: ({ vaultId, fromLedger, account }: GetVaultEventsParams) => {
    const params = new URLSearchParams({ view: "events", vaultId });
    if (fromLedger !== undefined) {
      params.set("fromLedger", String(fromLedger));
    }
    if (account !== undefined) {
      params.set("account", account);
    }
    return apiFetch<VaultEventsResponse>(`/api/v1/vaults?${params.toString()}`);
  },
};
