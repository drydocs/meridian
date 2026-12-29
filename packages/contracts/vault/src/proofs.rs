//! Kani model-checking proofs for the vault's pure share-conversion and
//! performance-fee arithmetic in [`crate::pricing`].
//!
//! Compiled only under `#[cfg(kani)]`, so normal builds, WASM output, and
//! `cargo test` are completely unaffected.
//!
//! Run locally (with `cargo-kani` installed):
//! ```text
//! cargo kani -p meridian-vault
//! ```
//!
//! # Mutation check
//!
//! To confirm these harnesses actually catch defects, temporarily change the
//! rounding or formula in a helper in `src/pricing.rs` — for example:
//! - in `performance_fee`, replace `fee_bps` with `bps_denominator + 1`, which
//!   causes `prove_performance_fee_never_exceeds_gain` to fail;
//! - in `principal_retired`, add `+ 1` to the quotient, which causes
//!   `prove_principal_retired_never_exceeds_principal` to fail;
//! - in `shares_for_assets`, add `+ 1` to the quotient, which causes
//!   `prove_minted_shares_never_exceed_asset_value_equivalent` to fail.

use crate::pricing::{
    adapter_shares_for_shares, assets_for_adapter_shares, performance_fee, principal_retired,
    share_price, shares_for_assets,
};
use crate::storage::OFFSET;
use crate::{BPS_DENOMINATOR, PERFORMANCE_FEE_BPS};

/// Upper bound for bounded supply/asset proofs.
///
/// Chosen as `10^18` (100 billion USDC at 7 decimals = `10^18` stroops), which
/// is orders of magnitude above realistic TVL while ensuring intermediate
/// `i128` products (`(10^18 + OFFSET) * 10^18 < 2 * 10^36`) stay well below
/// `i128::MAX` (~`1.7 * 10^38`).
const MAX_AMOUNT: i128 = 1_000_000_000_000_000_000;

/// Proves that `shares_for_assets` never overflows or divides by zero within
/// realistic non-negative vault bounds, and always returns a non-negative share
/// count.
///
/// Input bounds and assumptions:
/// - `0 <= assets <= MAX_AMOUNT`
/// - `0 <= total_shares <= MAX_AMOUNT`
/// - `0 <= total_assets <= MAX_AMOUNT`
/// - `OFFSET == 1_000 > 0`, so `total_assets + OFFSET > 0`.
#[kani::proof]
fn prove_shares_for_assets_no_overflow() {
    let assets: i128 = kani::any();
    let total_shares: i128 = kani::any();
    let total_assets: i128 = kani::any();

    kani::assume(assets >= 0 && assets <= MAX_AMOUNT);
    kani::assume(total_shares >= 0 && total_shares <= MAX_AMOUNT);
    kani::assume(total_assets >= 0 && total_assets <= MAX_AMOUNT);

    let minted = shares_for_assets(assets, total_shares, total_assets)
        .expect("shares_for_assets must not overflow or divide by zero in bounds");
    assert!(minted >= 0);
}

/// Proves that `shares_for_assets` never mints more shares than the
/// asset-value equivalent:
/// `minted * (total_assets + OFFSET) <= assets * (total_shares + OFFSET)`.
///
/// Because integer division floors, the vault always rounds in favor of
/// existing shareholders rather than the incoming depositor.
///
/// Input bounds and assumptions:
/// - `0 <= assets <= MAX_AMOUNT`
/// - `0 <= total_shares <= MAX_AMOUNT`
/// - `0 <= total_assets <= MAX_AMOUNT`
/// - Intermediate products fit comfortably in `i128`.
#[kani::proof]
fn prove_minted_shares_never_exceed_asset_value_equivalent() {
    let assets: i128 = kani::any();
    let total_shares: i128 = kani::any();
    let total_assets: i128 = kani::any();

    kani::assume(assets >= 0 && assets <= MAX_AMOUNT);
    kani::assume(total_shares >= 0 && total_shares <= MAX_AMOUNT);
    kani::assume(total_assets >= 0 && total_assets <= MAX_AMOUNT);

    let minted = shares_for_assets(assets, total_shares, total_assets)
        .expect("shares_for_assets must succeed in bounds");

    let minted_value_lhs = minted * (total_assets + OFFSET);
    let deposit_value_rhs = assets * (total_shares + OFFSET);
    assert!(minted_value_lhs <= deposit_value_rhs);
}

/// Proves that `adapter_shares_for_shares` never overflows or divides by zero
/// for valid withdrawals, and never redeems more adapter shares than the
/// adapter holds.
///
/// Input bounds and assumptions:
/// - `0 < total_shares <= MAX_AMOUNT`
/// - `0 <= shares <= total_shares`
/// - `0 <= total_adapter_shares <= MAX_AMOUNT`
#[kani::proof]
fn prove_adapter_shares_for_shares_no_overflow_and_bounded() {
    let shares: i128 = kani::any();
    let total_shares: i128 = kani::any();
    let total_adapter_shares: i128 = kani::any();

    kani::assume(total_shares > 0 && total_shares <= MAX_AMOUNT);
    kani::assume(shares >= 0 && shares <= total_shares);
    kani::assume(total_adapter_shares >= 0 && total_adapter_shares <= MAX_AMOUNT);

    let redeemed = adapter_shares_for_shares(shares, total_shares, total_adapter_shares)
        .expect("adapter_shares_for_shares must not overflow or divide by zero in bounds");
    assert!(redeemed >= 0);
    assert!(redeemed <= total_adapter_shares);
}

/// Proves that `assets_for_adapter_shares` never overflows or divides by zero,
/// and never reports more assets than `total_assets`.
///
/// Input bounds and assumptions:
/// - `0 <= total_adapter_shares <= MAX_AMOUNT`
/// - `0 <= adapter_shares <= total_adapter_shares`
/// - `0 <= total_assets <= MAX_AMOUNT`
#[kani::proof]
fn prove_assets_for_adapter_shares_no_overflow_and_bounded() {
    let adapter_shares: i128 = kani::any();
    let total_assets: i128 = kani::any();
    let total_adapter_shares: i128 = kani::any();

    kani::assume(total_adapter_shares >= 0 && total_adapter_shares <= MAX_AMOUNT);
    kani::assume(adapter_shares >= 0 && adapter_shares <= total_adapter_shares);
    kani::assume(total_assets >= 0 && total_assets <= MAX_AMOUNT);

    let assets = assets_for_adapter_shares(adapter_shares, total_assets, total_adapter_shares)
        .expect("assets_for_adapter_shares must not overflow or divide by zero in bounds");
    assert!(assets >= 0);
    assert!(assets <= total_assets);
}

/// Proves that `principal_retired` never overflows or divides by zero, and
/// that withdrawn principal never exceeds the caller's recorded principal.
///
/// Input bounds and assumptions:
/// - `0 < caller_shares <= MAX_AMOUNT`
/// - `0 <= shares <= caller_shares`
/// - `0 <= principal <= MAX_AMOUNT`
#[kani::proof]
fn prove_principal_retired_never_exceeds_principal() {
    let principal: i128 = kani::any();
    let shares: i128 = kani::any();
    let caller_shares: i128 = kani::any();

    kani::assume(caller_shares > 0 && caller_shares <= MAX_AMOUNT);
    kani::assume(shares >= 0 && shares <= caller_shares);
    kani::assume(principal >= 0 && principal <= MAX_AMOUNT);

    let retired = principal_retired(principal, shares, caller_shares)
        .expect("principal_retired must not overflow or divide by zero in bounds");
    assert!(retired >= 0);
    assert!(retired <= principal);
}

/// Proves that `performance_fee` never overflows, charges zero fee when there
/// is no positive gain, and never charges a fee exceeding the gain.
///
/// Input bounds and assumptions:
/// - `0 <= usdc_out <= MAX_AMOUNT`
/// - `0 <= principal_out <= MAX_AMOUNT`
/// - `0 <= fee_bps <= bps_denominator`
/// - `0 < bps_denominator <= 100_000`
/// (In production, `fee_bps = PERFORMANCE_FEE_BPS = 1_000` and
/// `bps_denominator = BPS_DENOMINATOR = 10_000`.)
#[kani::proof]
fn prove_performance_fee_never_exceeds_gain() {
    let usdc_out: i128 = kani::any();
    let principal_out: i128 = kani::any();
    let fee_bps: i128 = kani::any();
    let bps_denominator: i128 = kani::any();

    kani::assume(usdc_out >= 0 && usdc_out <= MAX_AMOUNT);
    kani::assume(principal_out >= 0 && principal_out <= MAX_AMOUNT);
    kani::assume(bps_denominator > 0 && bps_denominator <= 100_000);
    kani::assume(fee_bps >= 0 && fee_bps <= bps_denominator);

    let (gain, fee) = performance_fee(usdc_out, principal_out, fee_bps, bps_denominator)
        .expect("performance_fee must not overflow or divide by zero in bounds");
    assert!(gain >= 0);
    assert!(fee >= 0);
    assert!(fee <= gain);
    if usdc_out <= principal_out {
        assert_eq!(gain, 0);
        assert_eq!(fee, 0);
    }
}

/// Proves the production fee constants satisfy the fee bound as well.
///
/// Input bounds and assumptions:
/// - `0 <= usdc_out <= MAX_AMOUNT`
/// - `0 <= principal_out <= MAX_AMOUNT`
/// - `fee_bps == PERFORMANCE_FEE_BPS (1_000)`
/// - `bps_denominator == BPS_DENOMINATOR (10_000)`
#[kani::proof]
fn prove_production_performance_fee_bound() {
    let usdc_out: i128 = kani::any();
    let principal_out: i128 = kani::any();

    kani::assume(usdc_out >= 0 && usdc_out <= MAX_AMOUNT);
    kani::assume(principal_out >= 0 && principal_out <= MAX_AMOUNT);

    let (gain, fee) = performance_fee(
        usdc_out,
        principal_out,
        PERFORMANCE_FEE_BPS,
        BPS_DENOMINATOR,
    )
    .expect("production performance_fee must not overflow in bounds");
    assert!(fee >= 0);
    assert!(fee <= gain);
}

/// Proves that `share_price` never overflows or divides by zero within bounded
/// vault state and always returns a non-negative price.
///
/// Input bounds and assumptions:
/// - `0 <= total_assets <= MAX_AMOUNT` (also handles negative values by clamping to 0)
/// - `0 <= total_shares <= MAX_AMOUNT`
/// - `OFFSET == 1_000 > 0`, so `total_shares + OFFSET > 0`.
#[kani::proof]
fn prove_share_price_no_overflow() {
    let total_assets: i128 = kani::any();
    let total_shares: i128 = kani::any();

    kani::assume(total_assets >= -MAX_AMOUNT && total_assets <= MAX_AMOUNT);
    kani::assume(total_shares >= 0 && total_shares <= MAX_AMOUNT);

    let price = share_price(total_assets, total_shares)
        .expect("share_price must not overflow or divide by zero in bounds");
    assert!(price >= 0);
}
