import type { VaultEvent } from "./vault-events";

export const NOTIFICATION_KINDS = [
  "vault_paused",
  "vault_resumed",
  "migration_started",
  "migration_completed",
  "adapter_changed",
  "admin_changed",
  "deposit_confirmed",
  "withdraw_confirmed",
] as const;

export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export type NotificationSeverity = "info" | "warning" | "critical";

export type NotificationAudience = "all" | "account";

export interface Notification {
  /** Event id, so replaying the same event does not duplicate notifications. */
  id: string;
  kind: NotificationKind;
  severity: NotificationSeverity;
  audience: NotificationAudience;
  vaultId: string;
  ledger: number;
  timestamp: string | null;
  txHash: string;
  data: Record<string, unknown>;
}

/**
 * Turns a decoded {@link VaultEvent} into a user-facing {@link Notification},
 * or `null` when the event is noise or belongs to a different account.
 *
 * Pure function with no I/O: keeps polling hooks and UI components free of
 * event-classification logic.
 */
export function classifyEvent(
  event: VaultEvent,
  account: string | null,
  vaultId = ""
): Notification | null {
  const base = {
    id: event.id,
    vaultId,
    ledger: event.ledgerSequence,
    timestamp: event.timestamp ? event.timestamp.toISOString() : null,
    txHash: event.transactionHash,
  };

  switch (event.type) {
    case "paused":
      return event.paused
        ? {
            ...base,
            kind: "vault_paused",
            severity: "critical",
            audience: "all",
            data: { paused: true },
          }
        : {
            ...base,
            kind: "vault_resumed",
            severity: "info",
            audience: "all",
            data: { paused: false },
          };

    case "migration_started":
      return {
        ...base,
        kind: "migration_started",
        severity: "warning",
        audience: "all",
        data: {
          newAdapter: event.newAdapter,
          earliestLedger: event.earliestLedger,
        },
      };

    case "migration_completed":
      return {
        ...base,
        kind: "migration_completed",
        severity: "info",
        audience: "all",
        data: {
          oldAdapter: event.oldAdapter,
          newAdapter: event.newAdapter,
        },
      };

    case "adapter_changed":
      return {
        ...base,
        kind: "adapter_changed",
        severity: "warning",
        audience: "all",
        data: {
          newAdapter: event.newAdapter,
        },
      };

    case "admin_transfer":
      return {
        ...base,
        kind: "admin_changed",
        severity: "warning",
        audience: "all",
        data: {
          phase: "transfer",
          newAdmin: event.newAdmin,
        },
      };

    case "admin_accept":
      return {
        ...base,
        kind: "admin_changed",
        severity: "warning",
        audience: "all",
        data: {
          phase: "accept",
          newAdmin: event.newAdmin,
        },
      };

    case "deposit":
      if (account === null || event.caller !== account) {
        return null;
      }
      return {
        ...base,
        kind: "deposit_confirmed",
        severity: "info",
        audience: "account",
        data: {
          caller: event.caller,
          amount: event.amount,
          adapterSharesCredited: event.adapterSharesCredited,
          sharesMinted: event.sharesMinted,
        },
      };

    case "withdraw":
      if (account === null || event.caller !== account) {
        return null;
      }
      return {
        ...base,
        kind: "withdraw_confirmed",
        severity: "info",
        audience: "account",
        data: {
          caller: event.caller,
          shares: event.shares,
          usdcOut: event.usdcOut,
        },
      };

    case "performance_fee":
    case "rescue":
    case "cap_changed":
    case "migration_cancelled":
    case "unknown":
      return null;

    default: {
      const _exhaustive: never = event;
      void _exhaustive;
      return null;
    }
  }
}
