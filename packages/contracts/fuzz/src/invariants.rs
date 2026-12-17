//! Post-call accounting invariants for the fuzz harness.
//!
//! Every setup step and every target call is followed by [`assert_invariants`],
//! whether the call succeeded or returned a typed error. Failed calls are also
//! checked against a pre-call [`Snapshot`] so a reverted operation cannot leave
//! partial state behind.

use crate::harness::World;
use meridian_vault::{AdapterClient, Health, VaultConfig, ADPT_SH, OFFSET};

/// Observable vault state captured before a call so a failed call can be
/// asserted to have had no effect.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Snapshot {
    pub config: VaultConfig,
    pub health: Health,
    pub usdc_balances: Vec<i128>,
    pub musdc_balances: Vec<i128>,
}

impl Snapshot {
    pub fn capture(world: &World) -> Self {
        let fx = &world.fx;
        let holders = world.known_holders();
        let usdc_balances = holders.iter().map(|h| fx.usdc_balance(h)).collect();
        let musdc_balances = holders.iter().map(|h| fx.musdc_balance(h)).collect();
        Self {
            config: fx.vault.get_config(),
            health: fx.vault.get_health(),
            usdc_balances,
            musdc_balances,
        }
    }
}

/// Asserts that a failed call left `get_config`, `get_health`, and all known
/// USDC/mUSDC balances unchanged.
pub fn assert_unchanged_after_failure(label: &str, before: &Snapshot, world: &World) {
    let after = Snapshot::capture(world);
    assert_eq!(
        before.config, after.config,
        "{label}: get_config changed after a failed call"
    );
    assert_eq!(
        before.health, after.health,
        "{label}: get_health changed after a failed call"
    );
    assert_eq!(
        before.usdc_balances, after.usdc_balances,
        "{label}: USDC balances changed after a failed call"
    );
    assert_eq!(
        before.musdc_balances, after.musdc_balances,
        "{label}: mUSDC balances changed after a failed call"
    );
}

/// Asserts that the virtual-offset share price did not decrease after a
/// successful deposit.
pub fn assert_share_price_did_not_drop(
    label: &str,
    assets_before: i128,
    shares_before: i128,
    assets_after: i128,
    shares_after: i128,
) {
    let old_assets = assets_before + OFFSET;
    let old_shares = shares_before + OFFSET;
    let new_assets = assets_after + OFFSET;
    let new_shares = shares_after + OFFSET;

    let ok = new_assets
        .checked_mul(old_shares)
        .zip(old_assets.checked_mul(new_shares))
        .is_some_and(|(new_value, old_value)| new_value >= old_value);

    assert!(
        ok,
        "{label}: share price dropped after deposit (before: {assets_before}/{shares_before}, after: {assets_after}/{shares_after})"
    );
}

/// Checks all post-call vault accounting invariants on `world`.
///
/// Panics with a descriptive message if any invariant is violated.
pub fn assert_invariants(world: &World) {
    let fx = &world.fx;

    // 1. Live vault total shares must match mUSDC total supply, and unless a
    //    direct holder burn just occurred, the diagnostic counter must not
    //    drift from live supply.
    let total_shares = fx.vault.get_total_shares();
    let musdc_supply = fx.musdc_admin().total_supply();
    assert_eq!(
        total_shares, musdc_supply,
        "mUSDC supply mismatch: vault.get_total_shares()={total_shares}, musdc.total_supply()={musdc_supply}"
    );
    let health = fx.vault.get_health();
    if !world.allow_supply_mismatch {
        assert!(
            !health.total_shares_mismatch,
            "vault diagnostic share counter drifted: cached={}, live={}",
            health.total_shares, health.musdc_supply
        );
    }

    // 2. Vault's ADPT_SH counter must equal the active adapter's total_shares().
    let stored_adapter_shares: i128 = fx.env.as_contract(&fx.vault.address, || {
        fx.env.storage().instance().get(&ADPT_SH).unwrap_or(0)
    });
    let active_adapter = fx.vault.get_adapter();
    let adapter_reported_shares = AdapterClient::new(&fx.env, &active_adapter).total_shares();
    assert_eq!(
        stored_adapter_shares, adapter_reported_shares,
        "ADPT_SH mismatch: vault counter={stored_adapter_shares}, adapter.total_shares()={adapter_reported_shares}"
    );
    assert!(
        !health.adapter_shares_mismatch,
        "get_health().adapter_shares_mismatch is true: cached={}, reported={}",
        health.adapter_shares, health.adapter_reported_shares
    );

    // 3. Vault must not hold idle USDC between calls.
    let vault_usdc = fx.usdc_balance(&fx.vault.address);
    assert_eq!(
        vault_usdc, 0,
        "vault holds idle USDC between calls: {vault_usdc}"
    );

    // 4. Sum of get_principal over all known holders (including treasury) must
    //    not exceed the sum of net deposits.
    let sum_principal: i128 = world
        .known_holders()
        .iter()
        .map(|holder| fx.vault.get_principal(holder))
        .sum();
    assert!(
        sum_principal <= world.net_deposits,
        "sum of principals ({sum_principal}) exceeds net deposits ({})",
        world.net_deposits
    );

    // 5. Converting all shares to assets must not exceed total_assets.
    let total_assets = fx.vault.get_total_assets();
    let converted = fx.vault.convert_to_assets(&total_shares);
    assert!(
        converted <= total_assets,
        "convert_to_assets({total_shares})={converted} exceeds total_assets={total_assets}"
    );
}
