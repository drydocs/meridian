import { z } from "zod";
import { isValidStellarAddress } from "./utils";
import { SUPPORTED_STABLECOINS } from "./constants";

const stellarAddress = z
  .string()
  .refine(isValidStellarAddress, { message: "Invalid Stellar public key" });

const supportedStablecoin = z.enum(SUPPORTED_STABLECOINS);

export const DepositRequestSchema = z.object({
  walletAddress: stellarAddress,
  vaultId: z.string(),
  amount: z.string().regex(/^\d+(\.\d{1,7})?$/),
  // Minimum mUSDC shares the caller is willing to receive. The vault contract
  // rejects the deposit with SlippageExceeded if the minted shares fall below
  // this value. Expressed as a decimal string (e.g. "9.95"); converted to
  // stroops before the transaction is built. When omitted, the API derives a
  // protected floor from the contract quote and default slippage.
  min_shares_out: z
    .string()
    .regex(/^\d+(\.\d{1,7})?$/)
    .optional(),
  // The caller attests the wallet has explicitly acknowledged the deposit
  // risk-disclosure notice (#720), the smart-contract and adapter/protocol
  // risk warning shown before a wallet's first deposit into a vault.
  // Deliberately not satisfiable by already holding a position: `deposited`
  // in usePositions is current share value, not cost basis, so a wallet
  // that only ever received shares via a peer-to-peer transfer (#578) would
  // otherwise never have to acknowledge anything on its own first real
  // deposit. This does not cryptographically prove a human read the
  // notice, a caller can simply set it, but it closes the silent default
  // gap where any client, including one that never showed the notice at
  // all, could build a deposit with no acknowledgment of any kind. See
  // apps/web/src/components/dashboard/VaultPanel.tsx for where the
  // frontend derives this value.
  riskAcknowledged: z.literal(true),
});

export const WithdrawRequestSchema = z.object({
  walletAddress: stellarAddress,
  vaultId: z.string(),
  // Protocol share count to burn: bToken collateral for Blend, dfToken count
  // for DeFindex. Both come from `position.shares` in the frontend.
  shares: z.string().regex(/^\d+(\.\d{1,7})?$/),
  // Minimum USDC the caller is willing to receive. The vault contract rejects
  // the withdrawal with MinAmountOutNotMet if the redeemed amount falls below
  // this value. Expressed as a decimal string (e.g. "9.95"); converted to
  // stroops before the transaction is built. Defaults to "0" (no slippage
  // protection) when omitted.
  min_usdc_out: z
    .string()
    .regex(/^\d+(\.\d{1,7})?$/)
    .optional(),
});

// A decimal USDC string with at most 7 fractional digits that is not zero.
const positiveDecimal = z
  .string()
  .regex(/^\d+(\.\d{1,7})?$/)
  .refine((value) => /[1-9]/.test(value), {
    message: "Amount must be greater than zero",
  });

export const WithdrawAssetsRequestSchema = z.object({
  walletAddress: stellarAddress,
  vaultId: z.string(),
  // Exact net USDC the caller wants to receive. The vault works out the mUSDC
  // shares to burn, after fees and rounding.
  assets: positiveDecimal,
  // Most mUSDC shares the caller is willing to burn. The vault rejects the
  // withdrawal with MaxSharesExceeded if more are needed. Expressed as a
  // decimal string; converted to stroops before the transaction is built. When
  // omitted, the API derives it from the contract quote and default slippage.
  max_shares_in: z
    .string()
    .regex(/^\d+(\.\d{1,7})?$/)
    .optional(),
});

export const TrustlineRequestSchema = z.object({
  walletAddress: stellarAddress,
  // The stablecoin asset for which to add a trustline. Defaults to USDC for
  // backward compatibility with existing clients.
  asset: supportedStablecoin.default("USDC").optional(),
});

export const SetPausedRequestSchema = z.object({
  walletAddress: stellarAddress,
  vaultId: z.string().min(1),
  paused: z.boolean(),
});

export const CancelMigrationRequestSchema = z.object({
  walletAddress: stellarAddress,
  vaultId: z.string().min(1),
});

export const SubmitRequestSchema = z.object({
  xdr: z.string().min(1).max(10_000),
});

export const QuoteRequestSchema = z
  .object({
    action: z.enum(["deposit", "withdraw", "withdraw_assets"]),
    walletAddress: stellarAddress,
    vaultId: z.string().min(1),
    amount: z
      .string()
      .regex(/^\d+(\.\d{1,7})?$/)
      .optional(),
    shares: z
      .string()
      .regex(/^\d+(\.\d{1,7})?$/)
      .optional(),
    assets: positiveDecimal.optional(),
    slippageBps: z.number().int().min(0).max(500).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.action === "deposit" && !value.amount) {
      ctx.addIssue({
        code: "custom",
        path: ["amount"],
        message: "amount is required for deposit quotes",
      });
    }
    if (value.action === "withdraw" && !value.shares) {
      ctx.addIssue({
        code: "custom",
        path: ["shares"],
        message: "shares is required for withdrawal quotes",
      });
    }
    if (value.action === "withdraw_assets" && !value.assets) {
      ctx.addIssue({
        code: "custom",
        path: ["assets"],
        message: "assets is required for withdraw_assets quotes",
      });
    }
  });

export type DepositRequest = z.infer<typeof DepositRequestSchema>;
export type WithdrawRequest = z.infer<typeof WithdrawRequestSchema>;
export type WithdrawAssetsRequest = z.infer<typeof WithdrawAssetsRequestSchema>;
export type TrustlineRequest = z.infer<typeof TrustlineRequestSchema>;
export type SetPausedRequest = z.infer<typeof SetPausedRequestSchema>;
export type CancelMigrationRequest = z.infer<
  typeof CancelMigrationRequestSchema
>;
export type SubmitRequest = z.infer<typeof SubmitRequestSchema>;
export type QuoteRequest = z.infer<typeof QuoteRequestSchema>;

export function formatZodError(err: z.ZodError): string {
  const fields = err.flatten().fieldErrors as Record<
    string,
    string[] | undefined
  >;
  return (
    Object.entries(fields)
      .filter(([, v]) => v && v.length > 0)
      .map(([k, v]) => `${k}: ${v!.join(", ")}`)
      .join("; ") || "Invalid request"
  );
}
