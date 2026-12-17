//! Integration tests exercising the real Meridian vault, mUSDC, and Blend
//! adapter against vendored Blend v2 WASM contracts (pool factory, pool,
//! backstop, emitter, comet LP, and SEP-40 mock oracle).
//!
//! Run with:
//! `cargo test -p meridian-integration-tests --features blend-real`

mod common;

use common::{usdc, RealBlendFixture, POOL_STATUS_ADMIN_FROZEN, POOL_STATUS_ADMIN_ON_ICE};
use meridian_blend_adapter::b_tokens_to_usdc;
use meridian_vault::ContractError as VaultError;
use soroban_sdk::testutils::Address as _;
use soroban_sdk::Address;

#[test]
fn deposit_and_withdraw_round_trip_with_rising_share_rate() {
    let f = RealBlendFixture::new();
    let user = Address::generate(&f.env);
    let deposit_amount = usdc(10_000);
    f.fund_usdc(&user, deposit_amount);

    let shares = f.deposit(&user, deposit_amount);
    assert!(shares > 0, "deposit must mint positive mUSDC shares");
    assert_eq!(f.musdc_balance(&user), shares);

    let rate_before = f.pool.get_reserve(&f.usdc).data.b_rate;

    // A borrower borrows 20% of the supplied USDC so Blend's interest rate
    // model accrues real yield on b_rate as ledgers advance, while leaving
    // plenty of headroom under max_util (95%) for a 50% withdrawal.
    f.borrow_usdc(usdc(10_000), usdc(2_000));

    // Advance 30 days so b_rate visibly rises.
    f.advance_time_and_ledgers(30 * 86_400);

    let rate_after = f.pool.get_reserve(&f.usdc).data.b_rate;
    assert!(
        rate_after > rate_before,
        "Blend b_rate must rise as ledgers advance with active borrows (before={rate_before}, after={rate_after})"
    );

    f.adapter.refresh();
    assert!(
        f.adapter.total_assets() > deposit_amount,
        "adapter total_assets must exceed initial deposit after yield accrual"
    );

    // Withdraw half the position (well within free pool liquidity).
    let half_shares = shares / 2;
    let withdrawn = f.withdraw(&user, half_shares);
    assert!(
        withdrawn > deposit_amount / 2,
        "withdrawing half the shares after yield accrual must return more than half the principal (withdrawn={withdrawn})"
    );
    assert_eq!(f.usdc_balance(&user), withdrawn);
}

#[test]
fn total_shares_and_total_assets_match_get_positions() {
    let f = RealBlendFixture::new();
    let user = Address::generate(&f.env);
    let deposit_amount = usdc(5_000);
    f.fund_usdc(&user, deposit_amount);

    f.deposit(&user, deposit_amount);
    f.borrow_usdc(usdc(10_000), usdc(2_000));
    f.advance_time_and_ledgers(14 * 86_400);

    f.adapter.refresh();

    let reserve = f.pool.get_reserve(&f.usdc);
    let positions = f.pool.get_positions(&f.adapter.address);
    let expected_b_tokens = positions.collateral.get(reserve.config.index).unwrap_or(0);
    let expected_assets =
        b_tokens_to_usdc(expected_b_tokens, reserve.data.b_rate).expect("b_tokens_to_usdc");

    assert!(expected_b_tokens > 0);
    assert_eq!(
        f.adapter.total_shares(),
        expected_b_tokens,
        "adapter.total_shares() must match Blend pool.get_positions().collateral"
    );
    assert_eq!(
        f.adapter.total_assets(),
        expected_assets,
        "adapter.total_assets() after refresh must match b_tokens * b_rate / RATE_SCALAR"
    );
    assert_eq!(
        f.adapter.live_total_assets(),
        expected_assets,
        "adapter.live_total_assets() must match Blend pool live position value"
    );
}

#[test]
fn full_position_withdraw_leaves_at_most_one_stroop_btoken_dust() {
    let f = RealBlendFixture::new();
    let user = Address::generate(&f.env);
    let deposit_amount = usdc(1_000);
    f.fund_usdc(&user, deposit_amount);

    f.deposit(&user, deposit_amount);

    // Advance time with a small borrow so b_rate is non-trivial (> 1e12),
    // exercising Blend's bToken rounding on withdraw, then repay the borrow
    // so the pool has full liquidity for a 100% exit.
    let borrower = f.borrow_usdc(usdc(5_000), usdc(100));
    f.advance_time_and_ledgers(7 * 86_400);
    f.repay_usdc(&borrower, usdc(200));

    // Withdraw 100% of the adapter's bToken position directly (as
    // `migrate_adapter` does) to verify Blend's bToken rounding leaves at
    // most 1 stroop of bToken dust.
    let total_b_tokens = f.adapter.total_shares();
    assert!(total_b_tokens > 0);
    f.authorize(
        &f.vault.address,
        &f.adapter.address,
        "withdraw",
        (total_b_tokens, user.clone()),
        &[],
    );
    let received = f.adapter.withdraw(&total_b_tokens, &user);
    assert!(received >= deposit_amount);

    let reserve = f.pool.get_reserve(&f.usdc);
    let remaining_b_tokens = f
        .pool
        .get_positions(&f.adapter.address)
        .collateral
        .get(reserve.config.index)
        .unwrap_or(0);

    assert!(
        remaining_b_tokens <= 1,
        "full position withdraw must leave at most 1 stroop of bToken dust, got {remaining_b_tokens}"
    );
}

#[test]
fn pool_at_supply_cap_rejects_excess_deposit() {
    let cap = usdc(1_000);
    let f = RealBlendFixture::with_supply_cap(cap);
    let alice = Address::generate(&f.env);
    let bob = Address::generate(&f.env);
    f.fund_usdc(&alice, cap);
    f.fund_usdc(&bob, usdc(100));

    // Fill the pool right up to its supply_cap.
    let shares = f.deposit(&alice, cap);
    assert!(shares > 0);

    // Any further deposit must fail in Blend's pool contract.
    let res = f.try_deposit(&bob, usdc(100));
    assert!(
        res.is_err(),
        "deposit exceeding Blend reserve supply_cap must fail"
    );
}

#[test]
fn pool_on_ice_and_frozen_reject_deposit_and_pin_withdraw_behaviour() {
    let f = RealBlendFixture::new();
    let alice = Address::generate(&f.env);
    let bob = Address::generate(&f.env);
    f.fund_usdc(&alice, usdc(2_000));
    f.fund_usdc(&bob, usdc(500));

    let alice_shares = f.deposit(&alice, usdc(2_000));
    assert!(alice_shares > 0);

    // --- On-Ice (status 2 / AdminOnIce): Blend v2 blocks borrowing, allows supply and withdraw ---
    f.set_pool_status(POOL_STATUS_ADMIN_ON_ICE);
    let bob_shares = f.deposit(&bob, usdc(100));
    assert!(
        bob_shares > 0,
        "Blend v2 On-Ice status allows supply_collateral (only borrowing is blocked)"
    );
    let withdrawn_on_ice = f.withdraw(&alice, alice_shares / 2);
    assert_eq!(
        withdrawn_on_ice,
        usdc(1_000),
        "withdraw must succeed when Blend pool is On-Ice"
    );

    // --- Frozen (status 4 / AdminFrozen): Blend v2 blocks supply_collateral, while withdraw remains allowed ---
    f.set_pool_status(POOL_STATUS_ADMIN_FROZEN);
    assert!(
        f.try_deposit(&bob, usdc(100)).is_err(),
        "deposit must fail when Blend pool is Frozen"
    );
    let withdrawn_frozen = f.withdraw(&alice, alice_shares / 2);
    assert_eq!(
        withdrawn_frozen,
        usdc(1_000),
        "withdraw remains allowed when Blend pool is Frozen"
    );
}

#[test]
fn utilisation_at_limit_reports_free_usdc_and_returns_adapter_liquidity_insufficient() {
    let f = RealBlendFixture::new();
    let user = Address::generate(&f.env);
    let deposit_amount = usdc(10_000);
    f.fund_usdc(&user, deposit_amount);

    let shares = f.deposit(&user, deposit_amount);

    // Borrow 90% of the pool's USDC (max_util is 95%), leaving 1,000 USDC free.
    f.borrow_usdc(usdc(20_000), usdc(9_000));

    let free_usdc = f.usdc_balance(&f.pool.address);
    assert_eq!(free_usdc, usdc(1_000));
    assert_eq!(
        f.adapter.available_liquidity(),
        free_usdc,
        "adapter.available_liquidity() must equal the pool's free USDC balance"
    );

    // Attempting to withdraw the full position (10,000 USDC > 1,000 USDC free)
    // must be rejected by the vault with AdapterLiquidityInsufficient.
    let err = f.try_withdraw(&user, shares);
    assert_eq!(
        err,
        Err(Ok(VaultError::AdapterLiquidityInsufficient)),
        "vault must return AdapterLiquidityInsufficient when pool utilisation limits liquidity"
    );
}
