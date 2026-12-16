//! Cross-contract integration tests for the real `MeridianVault` +
//! `MusdcToken` + `MeridianDefindexAdapter` against `MockDefindexVault`,
//! driven under enforcing authorization.

use crate::common::{price_with_yield_bps, usdc, Fixture, START_TIME};
use meridian_vault::ContractError;
use soroban_sdk::{
    testutils::{Address as _, MockAuthInvoke},
    Address, IntoVal,
};

fn report_benchmark(env: &soroban_sdk::Env, name: &str) {
    let estimate = env.cost_estimate();
    let resources = estimate.resources();
    let memory_bytes = estimate.budget().memory_bytes_cost();
    let fee_stroops = estimate.fee().total;
    println!(
        "SOROBAN_BENCHMARK|{}|{}|{}|{}",
        name, resources.instructions, memory_bytes, fee_stroops
    );
}

#[test]
fn defindex_deposit_and_withdraw_at_flat_price() {
    let f = Fixture::new_defindex();
    let alice = Address::generate(&f.env);
    f.fund(&alice, usdc(1_000));

    let shares = f.deposit(&alice, usdc(100));
    assert_eq!(shares, usdc(100));

    // USDC moved from Alice -> adapter -> MockDefindexVault.
    assert_eq!(f.usdc_balance(&alice), usdc(900));
    assert_eq!(f.usdc_balance(f.venue.adapter_address()), 0);
    assert_eq!(f.usdc_balance(f.venue.pool_address()), usdc(100));

    // Adapter holds 100 dfTokens valued at 100 USDC.
    assert_eq!(f.venue.total_shares(), usdc(100));
    assert_eq!(f.venue.total_assets(), usdc(100));
    assert_eq!(f.vault.get_total_assets(), usdc(100));
    assert_eq!(f.musdc_balance(&alice), usdc(100));
    assert_eq!(f.vault.get_principal(&alice), usdc(100));
    assert_eq!(f.vault.get_entry_time(&alice), START_TIME);

    // Adapter enforced the 10 bps slippage floor on deposit.
    assert_eq!(
        f.venue.defindex_vault().last_deposit_min(),
        usdc(100) * 9_990 / 10_000
    );

    // Full withdrawal at flat price: no fee, full principal returned.
    let net_out = f.withdraw(&alice, usdc(100));
    assert_eq!(net_out, usdc(100));
    assert_eq!(f.usdc_balance(&alice), usdc(1_000));
    assert_eq!(f.usdc_balance(f.venue.pool_address()), 0);
    assert_eq!(f.venue.total_shares(), 0);
    assert_eq!(f.musdc_balance(&alice), 0);
    assert_eq!(f.musdc_balance(&f.treasury), 0);

    // Adapter enforced the 10 bps slippage floor on withdraw.
    assert_eq!(
        f.venue.defindex_vault().last_withdraw_min(),
        usdc(100) * 9_990 / 10_000
    );
}

#[test]
fn defindex_deposit_and_withdraw_at_raised_price_with_fee_and_treasury_shares() {
    let f = Fixture::new_defindex();
    let alice = Address::generate(&f.env);
    f.fund(&alice, usdc(1_000));

    f.deposit(&alice, usdc(100));
    // 10% yield: 100 USDC -> 110 USDC.
    f.simulate_yield(price_with_yield_bps(1_000));
    assert_eq!(f.vault.get_total_assets(), usdc(110));

    // Performance fee is 10% of the 10 USDC gain = 1 USDC, minted as treasury shares.
    let net_out = f.withdraw(&alice, usdc(100));
    assert_eq!(net_out, usdc(109));
    assert_eq!(f.usdc_balance(&alice), usdc(1_009));
    assert_eq!(f.musdc_balance(&alice), 0);

    // Treasury received fee shares worth ~1 USDC (within 1 stroop of virtual-offset rounding).
    let treasury_shares = f.musdc_balance(&f.treasury);
    assert!(treasury_shares > 0);
    let treasury_pos = f.vault.get_position(&f.treasury);
    assert!(treasury_pos >= usdc(1) - 1 && treasury_pos <= usdc(1));
    let total_assets_left = f.vault.get_total_assets();
    assert!(total_assets_left >= usdc(1) - 1 && total_assets_left <= usdc(1));
}

#[test]
fn defindex_withdraw_assets_at_flat_and_raised_price() {
    let f = Fixture::new_defindex();
    let alice = Address::generate(&f.env);
    f.fund(&alice, usdc(1_000));

    f.deposit(&alice, usdc(100));

    // Partial exact-asset withdrawal at flat price.
    let out_flat = f.withdraw_assets(&alice, usdc(40), usdc(40));
    assert_eq!(out_flat, usdc(40));
    assert_eq!(f.musdc_balance(&alice), usdc(60));
    assert_eq!(f.vault.get_principal(&alice), usdc(60));

    // Raise price by 20%: remaining 60 shares are worth 72 USDC (12 USDC gain).
    f.simulate_yield(price_with_yield_bps(2_000));
    assert_eq!(f.vault.get_total_assets(), usdc(72));

    // Exact-asset withdrawal of 35 USDC at raised price charges performance fee
    // and delivers at least the requested 35 USDC net.
    let max_shares = f.musdc_balance(&alice);
    let out_raised = f.withdraw_assets(&alice, usdc(35), max_shares);
    assert!(out_raised >= usdc(35));
    assert!(f.musdc_balance(&f.treasury) > 0);
}

#[test]
fn defindex_preview_withdraw_equals_actual_result() {
    let f = Fixture::new_defindex();
    let alice = Address::generate(&f.env);
    f.fund(&alice, usdc(1_000));

    f.deposit(&alice, usdc(100));

    // Flat price preview vs actual.
    let preview_flat = f.vault.preview_withdraw(&alice, &usdc(40));
    let actual_flat = f.withdraw(&alice, usdc(40));
    assert_eq!(preview_flat.assets_out, actual_flat);

    // Raised price (15% yield) preview vs actual.
    f.simulate_yield(price_with_yield_bps(1_500));
    let remaining = f.musdc_balance(&alice);
    let preview_raised = f.vault.preview_withdraw(&alice, &remaining);
    let actual_raised = f.withdraw(&alice, remaining);
    assert_eq!(preview_raised.assets_out, actual_raised);
}

#[test]
fn defindex_available_liquidity_capped_gives_adapter_liquidity_insufficient() {
    let f = Fixture::new_defindex();
    let alice = Address::generate(&f.env);
    let sink = Address::generate(&f.env);
    f.fund(&alice, usdc(1_000));

    f.deposit(&alice, usdc(100));
    assert_eq!(f.venue.defindex_adapter().available_liquidity(), usdc(100));

    // Cap mock vault liquidity to 40 USDC by draining 60 USDC to sink.
    f.venue.defindex_vault().set_liquidity_cap(&usdc(40), &sink);
    assert_eq!(f.venue.defindex_adapter().available_liquidity(), usdc(40));

    // Withdrawing 50 shares (> 40 USDC available) fails with AdapterLiquidityInsufficient.
    f.authorize(
        &alice,
        &f.vault.address,
        "withdraw",
        (alice.clone(), usdc(50), 0_i128),
        &[MockAuthInvoke {
            contract: &f.musdc,
            fn_name: "burn",
            args: (alice.clone(), usdc(50)).into_val(&f.env),
            sub_invokes: &[],
        }],
    );
    assert_eq!(
        f.vault.try_withdraw(&alice, &usdc(50), &0_i128),
        Err(Ok(ContractError::AdapterLiquidityInsufficient))
    );

    // Withdrawing within the 40 USDC cap succeeds.
    assert_eq!(f.withdraw(&alice, usdc(40)), usdc(40));
    assert_eq!(f.venue.defindex_adapter().available_liquidity(), 0);
}

#[test]
fn defindex_get_health_reports_zero_last_accrual_ledger_and_fresh_flags() {
    let f = Fixture::new_defindex();
    let alice = Address::generate(&f.env);
    f.fund(&alice, usdc(1_000));
    f.deposit(&alice, usdc(100));

    // DeFindex prices live on every read and reports constant 0 for last_accrual_ledger.
    assert_eq!(f.venue.defindex_adapter().last_accrual_ledger(), 0);

    let health = f.vault.get_health();
    assert_eq!(health.last_accrual_ledger, 0);
    assert!(!health.last_accrual_ledger_stale);
    assert_eq!(health.cached_assets, usdc(100));
    assert_eq!(health.live_assets, usdc(100));
    assert!(!health.live_assets_stale);
    assert!(!health.musdc_supply_stale);
    assert!(!health.total_shares_mismatch);
    assert!(!health.adapter_shares_mismatch);
    assert_eq!(health.total_shares, usdc(100));
    assert_eq!(health.musdc_supply, usdc(100));
    assert_eq!(health.adapter_shares, usdc(100));
    assert_eq!(health.adapter_reported_shares, usdc(100));
    assert!(!health.migration_active);
}

#[test]
fn defindex_partial_fill_credits_actual_value_received() {
    let f = Fixture::new_defindex();
    let alice = Address::generate(&f.env);
    f.fund(&alice, usdc(1_000));

    // Configure 90% fill ratio on the mock DeFindex vault.
    f.venue.defindex_vault().set_fill_bps(&9_000);

    // Alice sends 100 USDC, but the mock mints only 90 dfTokens worth 90 USDC.
    // The vault's value_deposit_credit must credit 90 mUSDC shares (matching
    // actual value received) while recording Alice's 100 USDC cost basis.
    let shares = f.deposit(&alice, usdc(100));
    assert_eq!(shares, usdc(90));
    assert_eq!(f.musdc_balance(&alice), usdc(90));
    assert_eq!(f.vault.get_principal(&alice), usdc(100));
    assert_eq!(f.vault.get_total_assets(), usdc(90));
    assert_eq!(f.venue.total_shares(), usdc(90));
}

#[test]
fn benchmark_vault_defindex_deposit_and_withdraw() {
    let f = Fixture::new_defindex();
    let alice = Address::generate(&f.env);
    f.fund(&alice, usdc(1_000));

    f.deposit(&alice, usdc(100));
    report_benchmark(&f.env, "vault.defindex.deposit");

    f.withdraw(&alice, usdc(50));
    report_benchmark(&f.env, "vault.defindex.withdraw");
}
