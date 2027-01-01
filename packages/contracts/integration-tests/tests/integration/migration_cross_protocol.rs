//! Cross-protocol adapter migration tests: Blend <-> DeFindex through the full
//! `begin_migration` -> timelock -> `migrate_adapter` flow, under enforcing
//! authorization.

use crate::common::{price_with_yield_bps, rate_with_yield_bps, usdc, Fixture, START_TIME};
use meridian_vault::{ContractError, MIN_LEDGER_GAP};
use soroban_sdk::{testutils::Address as _, Address};

fn run_migration(f: &Fixture, target: &soroban_sdk::Address, max_slippage_bps: u32) {
    f.authorize_admin("begin_migration", (f.admin.clone(), target.clone()));
    f.vault.begin_migration(&f.admin, target);
    f.advance_ledgers(MIN_LEDGER_GAP);
    f.authorize_admin(
        "migrate_adapter",
        (f.admin.clone(), target.clone(), max_slippage_bps),
    );
    f.vault.migrate_adapter(&f.admin, target, &max_slippage_bps);
}

#[test]
fn migrate_blend_to_defindex_preserves_yield_and_holder_records() {
    let f = Fixture::new();
    let alice = Address::generate(&f.env);
    f.fund(&alice, usdc(1_000));
    f.deposit(&alice, usdc(100));

    // 5% yield on Blend: 100 -> 105 USDC.
    f.simulate_yield(rate_with_yield_bps(500));
    f.venue.blend_adapter().accrue();
    assert_eq!(f.vault.get_total_assets(), usdc(105));

    let dfx = f.new_defindex_venue();
    run_migration(&f, dfx.adapter_address(), 50);

    // Vault now points to DeFindex; Blend pool is completely drained.
    assert_eq!(f.vault.get_adapter(), *dfx.adapter_address());
    assert_eq!(f.venue.blend_pool().collateral(), 0);
    assert_eq!(f.usdc_balance(f.venue.pool_address()), 0);
    assert_eq!(f.usdc_balance(f.venue.adapter_address()), 0);

    // All 105 USDC landed in DeFindex.
    assert_eq!(f.usdc_balance(dfx.pool_address()), usdc(105));
    assert_eq!(dfx.total_shares(), usdc(105));
    assert_eq!(dfx.total_assets(), usdc(105));
    assert_eq!(f.vault.get_total_assets(), usdc(105));

    // Holder shares, principal, and entry time are untouched.
    assert_eq!(f.musdc_balance(&alice), usdc(100));
    assert_eq!(f.vault.get_total_shares(), usdc(100));
    assert_eq!(f.vault.get_principal(&alice), usdc(100));
    assert_eq!(f.vault.get_entry_time(&alice), START_TIME);

    // New deposits and withdrawals work on the DeFindex adapter.
    let bob = Address::generate(&f.env);
    f.fund(&bob, usdc(1_000));
    let bob_shares = f.deposit_into(&dfx, &bob, usdc(105));
    assert!(bob_shares >= usdc(100));
    let bob_out = f.withdraw(&bob, bob_shares);
    assert!((bob_out - usdc(105)).abs() <= 100);
}

#[test]
fn migrate_blend_to_defindex_and_back_with_yield_on_both_sides() {
    let f = Fixture::new();
    let alice = Address::generate(&f.env);
    f.fund(&alice, usdc(1_000));
    f.deposit(&alice, usdc(100));

    // Leg 1: 10% yield on Blend (100 -> 110 USDC).
    f.simulate_yield(rate_with_yield_bps(1_000));
    f.venue.blend_adapter().accrue();
    assert_eq!(f.vault.get_total_assets(), usdc(110));

    // Migrate Blend -> DeFindex.
    let dfx = f.new_defindex_venue();
    run_migration(&f, dfx.adapter_address(), 50);
    assert_eq!(f.vault.get_adapter(), *dfx.adapter_address());
    assert_eq!(dfx.total_assets(), usdc(110));

    // Leg 2: 10% yield on DeFindex (110 -> 121 USDC).
    f.simulate_yield_on(&dfx, price_with_yield_bps(1_000));
    assert_eq!(f.vault.get_total_assets(), usdc(121));

    // Migrate DeFindex -> fresh Blend venue.
    let blend2 = f.new_venue();
    run_migration(&f, blend2.adapter_address(), 50);
    assert_eq!(f.vault.get_adapter(), *blend2.adapter_address());
    assert_eq!(dfx.total_shares(), 0);
    assert_eq!(f.usdc_balance(dfx.pool_address()), 0);
    assert_eq!(blend2.blend_pool().collateral(), usdc(121));
    assert_eq!(f.vault.get_total_assets(), usdc(121));

    // Holder shares, principal, and entry time survived both migrations.
    assert_eq!(f.musdc_balance(&alice), usdc(100));
    assert_eq!(f.vault.get_principal(&alice), usdc(100));
    assert_eq!(f.vault.get_entry_time(&alice), START_TIME);

    // Alice withdraws: 21 USDC total gain -> 10% fee = 2.1 USDC -> 118.9 USDC net.
    let net_out = f.withdraw(&alice, usdc(100));
    assert_eq!(net_out, 118_9000000_i128);
    assert!(f.musdc_balance(&f.treasury) > 0);
}

#[test]
fn migrate_defindex_to_blend_from_defindex_fixture() {
    let f = Fixture::new_defindex();
    let alice = Address::generate(&f.env);
    f.fund(&alice, usdc(1_000));
    f.deposit(&alice, usdc(100));

    // 5% yield on DeFindex: 100 -> 105 USDC.
    f.simulate_yield(price_with_yield_bps(500));
    assert_eq!(f.vault.get_total_assets(), usdc(105));

    let blend = f.new_venue();
    run_migration(&f, blend.adapter_address(), 50);

    assert_eq!(f.vault.get_adapter(), *blend.adapter_address());
    assert_eq!(f.venue.total_shares(), 0);
    assert_eq!(f.usdc_balance(f.venue.pool_address()), 0);
    assert_eq!(blend.blend_pool().collateral(), usdc(105));
    assert_eq!(f.vault.get_total_assets(), usdc(105));
    assert_eq!(f.musdc_balance(&alice), usdc(100));
    assert_eq!(f.vault.get_principal(&alice), usdc(100));
    assert_eq!(f.vault.get_entry_time(&alice), START_TIME);
}

#[test]
fn migration_value_drift_triggered_through_defindex_mock() {
    let f = Fixture::new();
    let alice = Address::generate(&f.env);
    f.fund(&alice, usdc(1_000));
    f.deposit(&alice, usdc(100));

    let dfx = f.new_defindex_venue();
    // Simulate 10% deposit slippage on the DeFindex target (90% fill).
    dfx.defindex_vault().set_fill_bps(&9_000);

    f.authorize_admin(
        "begin_migration",
        (f.admin.clone(), dfx.adapter_address().clone()),
    );
    f.vault.begin_migration(&f.admin, dfx.adapter_address());
    f.advance_ledgers(MIN_LEDGER_GAP);

    // 50 bps max slippage cannot absorb a 10% value drop.
    f.authorize_admin(
        "migrate_adapter",
        (f.admin.clone(), dfx.adapter_address().clone(), 50_u32),
    );
    assert_eq!(
        f.vault
            .try_migrate_adapter(&f.admin, dfx.adapter_address(), &50),
        Err(Ok(ContractError::MigrationValueDrift))
    );

    // Rollback left the vault on Blend with all funds intact.
    assert_eq!(f.vault.get_adapter(), *f.venue.adapter_address());
    assert_eq!(f.vault.get_total_assets(), usdc(100));
}

#[test]
fn migration_stability_drift_triggered_through_defindex_mock() {
    let f = Fixture::new();
    let alice = Address::generate(&f.env);
    f.fund(&alice, usdc(1_000));
    f.deposit(&alice, usdc(100));

    let dfx = f.new_defindex_venue();
    // Pre-populate the target adapter with 100 dfTokens at par so the
    // begin_migration snapshot records 100 USDC.
    dfx.defindex_vault()
        .set_shares(dfx.adapter_address(), &usdc(100));

    f.authorize_admin(
        "begin_migration",
        (f.admin.clone(), dfx.adapter_address().clone()),
    );
    f.vault.begin_migration(&f.admin, dfx.adapter_address());
    assert_eq!(f.vault.get_migration_snapshot().total_assets, usdc(100));

    f.advance_ledgers(MIN_LEDGER_GAP);

    // Drain half the pre-existing balance during the cooldown so
    // new_adapter_value_before (50 USDC) drifts below the 100 USDC snapshot.
    dfx.defindex_vault()
        .set_shares(dfx.adapter_address(), &usdc(50));

    f.authorize_admin(
        "migrate_adapter",
        (f.admin.clone(), dfx.adapter_address().clone(), 50_u32),
    );
    assert_eq!(
        f.vault
            .try_migrate_adapter(&f.admin, dfx.adapter_address(), &50),
        Err(Ok(ContractError::MigrationStabilityDrift))
    );

    assert_eq!(f.vault.get_adapter(), *f.venue.adapter_address());
    assert_eq!(f.vault.get_total_assets(), usdc(100));
}

#[test]
fn set_adapter_rejects_funded_defindex_target_with_adapter_residual_position() {
    let f = Fixture::new();
    let dfx = f.new_defindex_venue();

    // Target DeFindex adapter already holds shares before set_adapter.
    dfx.defindex_vault()
        .set_shares(dfx.adapter_address(), &usdc(10));

    f.authorize_admin("set_adapter", (dfx.adapter_address().clone(),));
    assert_eq!(
        f.vault.try_set_adapter(dfx.adapter_address()),
        Err(Ok(ContractError::AdapterResidualPosition))
    );
    assert_eq!(f.vault.get_adapter(), *f.venue.adapter_address());
}
