# shellcheck shell=bash
# shellcheck disable=SC2034 # constants are consumed by the scripts that source this file
# Auto-generated from packages/shared/constants.json by `pnpm generate:constants`.
# Do not edit by hand.

# Virtual share/asset offset mitigating the ERC-4626 first-depositor inflation attack (stroops).
readonly OFFSET=1000
# Hard ceiling on migrate_adapter's max_slippage_bps (500 bps = 5%).
readonly MAX_ADMIN_SLIPPAGE_BPS=500
# Minimum ledgers between begin_migration and migrate_adapter (~1 day at 5s/ledger).
readonly MIN_LEDGER_GAP=17280
# Immutable vault withdrawal performance fee in basis points (1000 bps = 10%).
readonly PERFORMANCE_FEE_BPS=1000
# Basis points denominator (10000 bps = 100%).
readonly BPS_DENOMINATOR=10000
