// Auto-generated from packages/shared/constants.json by `pnpm generate:constants`.
// Do not edit by hand.

/// Virtual share/asset offset mitigating the ERC-4626 first-depositor inflation attack (stroops).
pub const OFFSET: i128 = 1000;
/// Hard ceiling on migrate_adapter's max_slippage_bps (500 bps = 5%).
pub const MAX_ADMIN_SLIPPAGE_BPS: u32 = 500;
/// Minimum ledgers between begin_migration and migrate_adapter (~1 day at 5s/ledger).
pub const MIN_LEDGER_GAP: u32 = 17280;
/// Immutable vault withdrawal performance fee in basis points (1000 bps = 10%).
pub const PERFORMANCE_FEE_BPS: i128 = 1000;
/// Basis points denominator (10000 bps = 100%).
pub const BPS_DENOMINATOR: i128 = 10000;
