//! Pause semantics and the cross-contract authorization boundaries between
//! the real vault, mUSDC and adapter.

use crate::common::{usdc, Fixture};
use meridian_vault::ContractError;
use soroban_sdk::{
    testutils::{Address as _, MockAuthInvoke},
    Address, IntoVal,
};

#[test]
fn pause_blocks_deposits_but_never_withdrawals_or_transfers() {
    let f = Fixture::new();
    let alice = Address::generate(&f.env);
    let bob = Address::generate(&f.env);
    f.fund(&alice, usdc(1_000));
    f.fund(&bob, usdc(1_000));
    f.deposit(&alice, usdc(100));

    f.authorize_admin("set_paused", (f.admin.clone(), true));
    f.vault.set_paused(&f.admin, &true);
    assert!(f.vault.is_paused());

    // New deposits are refused with the typed error.
    f.authorize(
        &bob,
        &f.vault.address,
        "deposit",
        (bob.clone(), usdc(10), 0_i128),
        &[MockAuthInvoke {
            contract: &f.usdc,
            fn_name: "transfer",
            args: (bob.clone(), f.venue.adapter_address().clone(), usdc(10)).into_val(&f.env),
            sub_invokes: &[],
        }],
    );
    assert_eq!(
        f.vault.try_deposit(&bob, &usdc(10), &0),
        Err(Ok(ContractError::DepositsPaused))
    );
    assert_eq!(f.usdc_balance(&bob), usdc(1_000));

    // mUSDC transfers (and the vault callback) still work while paused...
    f.transfer(&alice, &bob, usdc(30));
    assert_eq!(f.vault.get_principal(&bob), usdc(30));

    // ...and so does exiting: a pause can never trap funds.
    assert_eq!(f.withdraw(&alice, usdc(70)), usdc(70));
    assert_eq!(f.withdraw(&bob, usdc(30)), usdc(30));
}

#[test]
fn unpausing_reopens_deposits() {
    let f = Fixture::new();
    let alice = Address::generate(&f.env);
    f.fund(&alice, usdc(100));

    f.authorize_admin("set_paused", (f.admin.clone(), true));
    f.vault.set_paused(&f.admin, &true);
    f.authorize_admin("set_paused", (f.admin.clone(), false));
    f.vault.set_paused(&f.admin, &false);

    assert!(!f.vault.is_paused());
    assert_eq!(f.deposit(&alice, usdc(100)), usdc(100));
}

#[test]
fn only_the_admin_can_pause() {
    let f = Fixture::new();
    let mallory = Address::generate(&f.env);

    f.authorize(
        &mallory,
        &f.vault.address,
        "set_paused",
        (mallory.clone(), true),
        &[],
    );
    assert!(f.vault.try_set_paused(&mallory, &true).is_err());
    assert!(!f.vault.is_paused());
}

#[test]
fn a_deposit_without_the_callers_signature_is_rejected() {
    let f = Fixture::new();
    let alice = Address::generate(&f.env);
    f.fund(&alice, usdc(100));

    // `Fixture::new` leaves the environment enforcing: no signature, no deposit.
    assert!(f.vault.try_deposit(&alice, &usdc(100), &0).is_err());
    assert_eq!(f.usdc_balance(&alice), usdc(100));
    assert_eq!(f.vault.get_total_shares(), 0);
}

#[test]
fn a_deposit_that_omits_the_usdc_transfer_authorization_is_rejected() {
    let f = Fixture::new();
    let alice = Address::generate(&f.env);
    f.fund(&alice, usdc(100));

    // Alice authorizes `vault.deposit` but not the USDC pull beneath it, which
    // is a separate node in the real authorization tree.
    f.authorize(
        &alice,
        &f.vault.address,
        "deposit",
        (alice.clone(), usdc(100), 0_i128),
        &[],
    );
    assert!(f.vault.try_deposit(&alice, &usdc(100), &0).is_err());
    assert_eq!(f.usdc_balance(&alice), usdc(100));
    assert_eq!(f.venue.blend_pool().collateral(), 0);
}

#[test]
fn only_the_vault_can_mint_musdc() {
    let f = Fixture::new();
    let mallory = Address::generate(&f.env);

    // The token's admin is, structurally, the vault contract.
    assert_eq!(f.musdc_admin().admin(), f.vault.address);

    f.authorize(
        &mallory,
        &f.musdc,
        "mint",
        (mallory.clone(), usdc(1_000_000)),
        &[],
    );
    assert!(f
        .musdc_admin()
        .try_mint(&mallory, &usdc(1_000_000))
        .is_err());
    assert_eq!(f.musdc_balance(&mallory), 0);
    assert_eq!(f.musdc_admin().total_supply(), 0);
}

#[test]
fn only_musdc_can_invoke_the_vault_transfer_callback() {
    let f = Fixture::new();
    let alice = Address::generate(&f.env);
    let mallory = Address::generate(&f.env);
    f.fund(&alice, usdc(100));
    f.deposit(&alice, usdc(100));

    // Mallory calls `on_transfer` directly to try to move Alice's cost basis
    // to herself without any real transfer. mUSDC did not call, so its
    // authorization is absent.
    f.authorize(
        &mallory,
        &f.vault.address,
        "on_transfer",
        (alice.clone(), mallory.clone(), usdc(100), usdc(100), 0_i128),
        &[],
    );
    assert!(f
        .vault
        .try_on_transfer(&alice, &mallory, &usdc(100), &usdc(100), &0)
        .is_err());
    assert_eq!(f.vault.get_principal(&alice), usdc(100));
    assert_eq!(f.vault.get_principal(&mallory), 0);
}

#[test]
fn only_the_vault_can_drive_the_adapter() {
    let f = Fixture::new();
    let mallory = Address::generate(&f.env);
    f.fund(&mallory, usdc(100));

    // Funds sitting on the adapter must not be spendable by anyone but the
    // vault, whose authorization `require_vault_auth` checks.
    f.authorize(
        &mallory,
        f.venue.adapter_address(),
        "withdraw",
        (usdc(1), mallory.clone()),
        &[],
    );
    assert!(f
        .venue
        .blend_adapter()
        .try_withdraw(&usdc(1), &mallory)
        .is_err());

    f.authorize(
        &mallory,
        f.venue.adapter_address(),
        "deposit",
        (usdc(1),),
        &[],
    );
    assert!(f.venue.blend_adapter().try_deposit(&usdc(1)).is_err());
}

#[test]
fn operator_can_pause_but_cannot_unpause_or_call_admin_only_methods() {
    let f = Fixture::new();
    let operator = Address::generate(&f.env);
    let other = Address::generate(&f.env);

    f.authorize_admin("set_operator", (operator.clone(),));
    f.vault.set_operator(&operator);

    // Operator can pause.
    f.authorize(
        &operator,
        &f.vault.address,
        "set_paused",
        (operator.clone(), true),
        &[],
    );
    f.vault.set_paused(&operator, &true);
    assert!(f.vault.is_paused());

    // Operator cannot unpause.
    f.authorize(
        &operator,
        &f.vault.address,
        "set_paused",
        (operator.clone(), false),
        &[],
    );
    assert!(f.vault.try_set_paused(&operator, &false).is_err());
    assert!(f.vault.is_paused());

    // Operator cannot transfer admin or change operator.
    f.authorize(
        &operator,
        &f.vault.address,
        "transfer_admin",
        (other.clone(),),
        &[],
    );
    assert!(f.vault.try_transfer_admin(&other).is_err());

    f.authorize(
        &operator,
        &f.vault.address,
        "set_operator",
        (other.clone(),),
        &[],
    );
    assert!(f.vault.try_set_operator(&other).is_err());

    // Admin can still unpause and clear operator immediately.
    f.authorize_admin("set_paused", (f.admin.clone(), false));
    f.vault.set_paused(&f.admin, &false);
    assert!(!f.vault.is_paused());

    f.authorize_admin("clear_operator", ());
    f.vault.clear_operator();
    assert_eq!(f.vault.get_operator(), None);
}
