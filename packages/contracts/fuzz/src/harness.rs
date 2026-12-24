use crate::fixture::{rate_with_yield_bps, Fixture, USDC_UNIT};
use crate::invariants::{
    assert_invariants, assert_share_price_did_not_drop, assert_unchanged_after_failure, Snapshot,
};
use arbitrary::Arbitrary;
use soroban_sdk::{testutils::Address as _, token::StellarAssetClient, Address, InvokeError};
use std::fmt::Debug;

const USERS: usize = 3;
/// Bounds the setup so one input stays fast.
const MAX_SETUP: usize = 12;
/// Keeps ledger jumps inside the range the fixture's entry TTLs cover.
const MAX_LEDGER_JUMP: u32 = 200_000;

/// The entry point under test.
#[derive(Debug, Clone, Copy)]
pub enum Entry {
    Deposit,
    Withdraw,
    WithdrawAssets,
    OnTransfer,
    SetAdapter,
    BeginMigration,
    CancelMigration,
    MigrateAdapter,
    RescueToken,
    SyncTotalShares,
    SetCap,
    ExtendTtl,
    TokenTransfer,
    TokenTransferFrom,
    TokenBurn,
    TokenApprove,
    AdminHandover,
}

/// A state-building operation run before the entry point.
#[derive(Debug, Clone, Arbitrary)]
pub enum Setup {
    Fund { user: u8, units: u32 },
    Deposit { user: u8, units: u32 },
    Withdraw { user: u8, shares: u32 },
    Transfer { from: u8, to: u8, shares: u32 },
    Yield { bps: u16 },
    RateDown { bps: u16 },
    Illiquid { cap: u64 },
    Advance { ledgers: u32 },
    BeginMigration,
}

/// An amount biased toward the values that break arithmetic.
#[derive(Debug, Clone, Arbitrary)]
pub enum Amount {
    Zero,
    One,
    Negative(u32),
    Units(u32),
    Stroops(u64),
    Max,
    Min,
    Raw(i128),
}

impl Amount {
    fn value(&self) -> i128 {
        match self {
            Amount::Zero => 0,
            Amount::One => 1,
            Amount::Negative(n) => -i128::from(*n) - 1,
            Amount::Units(n) => i128::from(*n) * USDC_UNIT,
            Amount::Stroops(n) => i128::from(*n),
            Amount::Max => i128::MAX,
            Amount::Min => i128::MIN,
            Amount::Raw(n) => *n,
        }
    }
}

/// An address the harness knows about, or a stranger.
#[derive(Debug, Clone, Arbitrary)]
pub enum Who {
    User(u8),
    Admin,
    Treasury,
    Stranger,
    Vault,
    Adapter,
    Usdc,
    Musdc,
}

/// A candidate adapter for the admin entry points.
#[derive(Debug, Clone, Arbitrary)]
pub enum Target {
    Current,
    FreshVenue,
    Stranger,
    Usdc,
    Vault,
}

#[derive(Debug, Clone, Arbitrary)]
pub struct Input {
    setup: Vec<Setup>,
    who: Who,
    other: Who,
    spender: Who,
    amount: Amount,
    min_out: Amount,
    sender_before: Amount,
    receiver_before: Amount,
    target: Target,
    slippage_bps: u32,
    ledgers_before: u32,
    expiration_delta: u32,
    burn_from: bool,
    accept_admin: bool,
}

/// Fails the run when a call aborted instead of returning a typed error.
/// Returns `true` if the call succeeded, `false` if it returned a typed error.
pub fn check<T: Debug, C: Debug, E: Debug>(
    label: &str,
    result: Result<Result<T, C>, Result<E, InvokeError>>,
) -> bool {
    match result {
        Ok(Ok(_)) => true,
        // A typed contract error returned by the vault.
        Err(Ok(_)) => false,
        // A typed error raised by another contract (token, adapter, pool).
        Err(Err(InvokeError::Contract(_))) => false,
        Ok(Err(conversion)) => {
            panic!("{label}: result did not convert to its return type: {conversion:?}")
        }
        Err(Err(InvokeError::Abort)) => {
            panic!("{label}: aborted instead of returning a typed contract error")
        }
    }
}

pub struct World {
    pub fx: Fixture,
    pub users: Vec<Address>,
    pub stranger: Address,
    pub net_deposits: i128,
    pub allow_supply_mismatch: bool,
}

impl World {
    pub fn new() -> Self {
        let fx = Fixture::new();
        let users = (0..USERS).map(|_| Address::generate(&fx.env)).collect();
        let stranger = Address::generate(&fx.env);
        World {
            fx,
            users,
            stranger,
            net_deposits: 0,
            allow_supply_mismatch: false,
        }
    }

    pub fn user(&self, index: u8) -> Address {
        self.users[usize::from(index) % USERS].clone()
    }

    /// All distinct addresses that can hold USDC or mUSDC in this harness.
    pub fn known_holders(&self) -> Vec<Address> {
        let mut holders = self.users.clone();
        holders.push(self.fx.treasury.clone());
        holders.push(self.fx.admin.clone());
        holders.push(self.stranger.clone());
        holders.push(self.fx.vault.address.clone());
        holders.push(self.fx.venue.adapter.address.clone());
        holders.push(self.fx.usdc.clone());
        holders.push(self.fx.musdc.clone());
        holders
    }

    fn address(&self, who: &Who) -> Address {
        match who {
            Who::User(i) => self.user(*i),
            Who::Admin => self.fx.admin.clone(),
            Who::Treasury => self.fx.treasury.clone(),
            Who::Stranger => self.stranger.clone(),
            Who::Vault => self.fx.vault.address.clone(),
            Who::Adapter => self.fx.venue.adapter.address.clone(),
            Who::Usdc => self.fx.usdc.clone(),
            Who::Musdc => self.fx.musdc.clone(),
        }
    }

    fn target(&self, target: &Target) -> Address {
        match target {
            Target::Current => self.fx.venue.adapter.address.clone(),
            Target::FreshVenue => self.fx.new_venue().adapter.address.clone(),
            Target::Stranger => self.stranger.clone(),
            Target::Usdc => self.fx.usdc.clone(),
            Target::Vault => self.fx.vault.address.clone(),
        }
    }

    /// The harness fuzzes the vault's logic. Authorization trees are covered by
    /// the integration tests, so every call here is authorized.
    fn authorize_all(&self) {
        self.fx.env.mock_all_auths();
    }

    fn setup(&mut self, step: &Setup) {
        self.authorize_all();
        match step {
            Setup::Fund { user, units } => {
                let target = self.user(*user);
                StellarAssetClient::new(&self.fx.env, &self.fx.usdc)
                    .mint(&target, &(i128::from(*units) * USDC_UNIT));
            }
            Setup::Deposit { user, units } => {
                let target = self.user(*user);
                let amount = i128::from(*units) * USDC_UNIT;
                let before = Snapshot::capture(self);
                let assets_before = before.health.live_assets;
                let shares_before = self.fx.vault.get_total_shares();
                let ok = check(
                    "setup deposit",
                    self.fx.vault.try_deposit(&target, &amount, &0_i128),
                );
                if ok {
                    self.net_deposits = self.net_deposits.saturating_add(amount);
                    let assets_after = self.fx.vault.get_total_assets();
                    let shares_after = self.fx.vault.get_total_shares();
                    assert_share_price_did_not_drop(
                        "setup deposit",
                        assets_before,
                        shares_before,
                        assets_after,
                        shares_after,
                    );
                } else {
                    assert_unchanged_after_failure("setup deposit", &before, self);
                }
            }
            Setup::Withdraw { user, shares } => {
                let target = self.user(*user);
                let before = Snapshot::capture(self);
                let ok = check(
                    "setup withdraw",
                    self.fx.vault.try_withdraw(
                        &target,
                        &(i128::from(*shares) * USDC_UNIT),
                        &0_i128,
                    ),
                );
                if !ok {
                    assert_unchanged_after_failure("setup withdraw", &before, self);
                }
            }
            Setup::Transfer { from, to, shares } => {
                let from_addr = self.user(*from);
                let to_addr = self.user(*to);
                let before = Snapshot::capture(self);
                let ok = check(
                    "setup transfer",
                    self.fx.musdc_token().try_transfer(
                        &from_addr,
                        &to_addr,
                        &(i128::from(*shares) * USDC_UNIT),
                    ),
                );
                if !ok {
                    assert_unchanged_after_failure("setup transfer", &before, self);
                }
            }
            Setup::Yield { bps } => {
                self.fx.simulate_yield(rate_with_yield_bps(i128::from(*bps)));
                self.authorize_all();
            }
            Setup::RateDown { bps } => {
                let current = self.fx.venue.pool.rate();
                let drop_bps = i128::from(*bps).min(9_999);
                let new_rate = (current * (10_000 - drop_bps) / 10_000).max(1);
                self.fx.simulate_yield(new_rate);
                self.authorize_all();
            }
            Setup::Illiquid { cap } => {
                let cap = i128::from(*cap);
                let pool = self.fx.venue.pool.address.clone();
                let balance = self.fx.usdc_balance(&pool);
                if balance > cap {
                    let drain = balance - cap;
                    self.fx
                        .usdc_client()
                        .transfer(&pool, &self.stranger, &drain);
                }
            }
            Setup::Advance { ledgers } => {
                self.fx.advance_ledgers(*ledgers % MAX_LEDGER_JUMP);
            }
            Setup::BeginMigration => {
                let venue = self.fx.new_venue();
                let before = Snapshot::capture(self);
                let ok = check(
                    "setup begin_migration",
                    fx.vault
                        .try_begin_migration(&fx.admin, &venue.adapter.address),
                );
                if !ok {
                    assert_unchanged_after_failure("setup begin_migration", &before, self);
                }
            }
        }
        assert_invariants(self);
    }
}

/// The arguments mUSDC can send to `on_transfer`.
///
/// Only the mUSDC contract can call it, and the token reports balances that
/// are non-negative, a transfer that does not exceed the sender's balance, and
/// a receiver balance that stays within the token's supply. Arguments outside
/// that domain cannot reach the vault through the token, so the harness maps
/// the arbitrary values into it instead of testing a caller that does not exist.
fn transfer_arguments(input: &Input) -> (i128, i128, i128) {
    let sender_before = input.sender_before.value().saturating_abs();
    let moved = if sender_before == 0 {
        0
    } else {
        let range = sender_before as u128 + 1;
        (input.amount.value().unsigned_abs() % range) as i128
    };
    let headroom = (i128::MAX - sender_before) as u128 + 1;
    let receiver_before = (input.receiver_before.value().unsigned_abs() % headroom) as i128;
    (moved, sender_before, receiver_before)
}

/// Builds a vault from the input's setup, then calls `entry` with its arguments.
pub fn run(input: &Input, entry: Entry) {
    let mut world = World::new();
    for step in input.setup.iter().take(MAX_SETUP) {
        world.setup(step);
    }
    world.authorize_all();
    world.fx.advance_ledgers(input.ledgers_before % MAX_LEDGER_JUMP);

    let who = world.address(&input.who);
    let other = world.address(&input.other);
    let spender = world.address(&input.spender);
    let amount = input.amount.value();
    let min_out = input.min_out.value();

    let before = Snapshot::capture(&world);

    match entry {
        Entry::Deposit => {
            let assets_before = before.health.live_assets;
            let shares_before = world.fx.vault.get_total_shares();
            let ok = check(
                "deposit",
                world.fx.vault.try_deposit(&who, &amount, &min_out),
            );
            if ok {
                world.net_deposits = world.net_deposits.saturating_add(amount);
                let assets_after = world.fx.vault.get_total_assets();
                let shares_after = world.fx.vault.get_total_shares();
                assert_share_price_did_not_drop(
                    "deposit",
                    assets_before,
                    shares_before,
                    assets_after,
                    shares_after,
                );
            } else {
                assert_unchanged_after_failure("deposit", &before, &world);
            }
        }
        Entry::Withdraw => {
            let ok = check(
                "withdraw",
                world.fx.vault.try_withdraw(&who, &amount, &min_out),
            );
            if !ok {
                assert_unchanged_after_failure("withdraw", &before, &world);
            }
        }
        Entry::WithdrawAssets => {
            let ok = check(
                "withdraw_assets",
                world.fx.vault.try_withdraw_assets(&who, &amount, &min_out),
            );
            if !ok {
                assert_unchanged_after_failure("withdraw_assets", &before, &world);
            }
        }
        Entry::OnTransfer => {
            let (moved, sender_before, receiver_before) = transfer_arguments(input);
            let ok = check(
                "on_transfer",
                world.fx.vault.try_on_transfer(
                    &who,
                    &other,
                    &moved,
                    &sender_before,
                    &receiver_before,
                ),
            );
            if !ok {
                assert_unchanged_after_failure("on_transfer", &before, &world);
            }
        }
        Entry::SetAdapter => {
            let target = world.target(&input.target);
            let ok = check("set_adapter", world.fx.vault.try_set_adapter(&target));
            if !ok {
                assert_unchanged_after_failure("set_adapter", &before, &world);
            }
        }
        Entry::BeginMigration => {
            let target = world.target(&input.target);
            let ok = check(
                "begin_migration",
                world.fx.vault.try_begin_migration(&target),
            );
            if !ok {
                assert_unchanged_after_failure("begin_migration", &before, &world);
            }
        }
        Entry::CancelMigration => {
            let ok = check("cancel_migration", world.fx.vault.try_cancel_migration());
            if !ok {
                assert_unchanged_after_failure("cancel_migration", &before, &world);
            }
        }
        Entry::MigrateAdapter => {
            let target = world.target(&input.target);
            let ok = check(
                "migrate_adapter",
                world
                    .fx
                    .vault
                    .try_migrate_adapter(&target, &input.slippage_bps),
            );
            if !ok {
                assert_unchanged_after_failure("migrate_adapter", &before, &world);
            }
        }
        Entry::RescueToken => {
            let ok = check(
                "rescue_token",
                world.fx.vault.try_rescue_token(&who, &other, &amount),
            );
            if !ok {
                assert_unchanged_after_failure("rescue_token", &before, &world);
            }
        }
        Entry::SyncTotalShares => {
            let ok = check(
                "sync_total_shares",
                world.fx.vault.try_sync_total_shares(),
            );
            if ok {
                world.allow_supply_mismatch = false;
            } else {
                assert_unchanged_after_failure("sync_total_shares", &before, &world);
            }
        }
        Entry::SetCap => {
            let ok = check(
                "set_total_deposit_cap",
                world.fx.vault.try_set_total_deposit_cap(&amount),
            );
            if !ok {
                assert_unchanged_after_failure("set_total_deposit_cap", &before, &world);
            }
        }
        Entry::ExtendTtl => {
            let ok = check(
                "extend_position_ttl",
                world.fx.vault.try_extend_position_ttl(&who),
            );
            if !ok {
                assert_unchanged_after_failure("extend_position_ttl", &before, &world);
            }
        }
        Entry::TokenTransfer => {
            let ok = check(
                "token transfer",
                world.fx.musdc_token().try_transfer(&who, &other, &amount),
            );
            if !ok {
                assert_unchanged_after_failure("token transfer", &before, &world);
            }
        }
        Entry::TokenTransferFrom => {
            let ok = check(
                "token transfer_from",
                world
                    .fx
                    .musdc_token()
                    .try_transfer_from(&spender, &who, &other, &amount),
            );
            if !ok {
                assert_unchanged_after_failure("token transfer_from", &before, &world);
            }
        }
        Entry::TokenBurn => {
            let ok = if input.burn_from {
                check(
                    "token burn_from",
                    world
                        .fx
                        .musdc_token()
                        .try_burn_from(&spender, &who, &amount),
                )
            } else {
                check("token burn", world.fx.musdc_token().try_burn(&who, &amount))
            };
            if ok {
                // Direct holder burns reduce mUSDC total_supply without notifying
                // the vault's diagnostic TOTAL_SH counter until sync_total_shares.
                world.allow_supply_mismatch = true;
            } else {
                assert_unchanged_after_failure("token burn", &before, &world);
            }
        }
        Entry::TokenApprove => {
            let expiration = world
                .fx
                .env
                .ledger()
                .sequence()
                .saturating_add(input.expiration_delta % MAX_LEDGER_JUMP);
            let ok = check(
                "token approve",
                world
                    .fx
                    .musdc_token()
                    .try_approve(&who, &spender, &amount, &expiration),
            );
            if !ok {
                assert_unchanged_after_failure("token approve", &before, &world);
            }
        }
        Entry::AdminHandover => {
            let ok = if input.accept_admin {
                check("accept_admin", world.fx.vault.try_accept_admin())
            } else {
                check("transfer_admin", world.fx.vault.try_transfer_admin(&who))
            };
            if !ok {
                assert_unchanged_after_failure("admin handover", &before, &world);
            }
        }
        Entry::SetAdapter => check(
            "set_adapter",
            fx.vault.try_set_adapter(&world.target(&input.target)),
        ),
        Entry::BeginMigration => check(
            "begin_migration",
            fx.vault
                .try_begin_migration(&fx.admin, &world.target(&input.target)),
        ),
        Entry::MigrateAdapter => check(
            "migrate_adapter",
            fx.vault.try_migrate_adapter(
                &fx.admin,
                &world.target(&input.target),
                &input.slippage_bps,
            ),
        ),
    }

    assert_invariants(&world);
}

#[cfg(test)]
mod tests {
    use super::*;
    use meridian_vault::ADPT_SH;

    #[test]
    fn setup_reaches_an_initialized_vault_with_a_deposit() {
        let mut world = World::new();
        world.setup(&Setup::Fund {
            user: 0,
            units: 100,
        });
        world.setup(&Setup::Deposit { user: 0, units: 60 });

        let user = world.user(0);
        assert_eq!(world.fx.vault.get_total_shares(), 60 * USDC_UNIT);
        assert_eq!(world.fx.musdc_balance(&user), 60 * USDC_UNIT);
        assert_eq!(world.fx.usdc_balance(&user), 40 * USDC_UNIT);
    }

    #[test]
    fn setup_builds_yield_and_a_pending_migration() {
        let mut world = World::new();
        world.setup(&Setup::Fund { user: 1, units: 10 });
        world.setup(&Setup::Deposit { user: 1, units: 10 });
        world.setup(&Setup::Yield { bps: 500 });
        world.setup(&Setup::BeginMigration);

        world.fx.venue.adapter.refresh();
        assert!(world.fx.venue.adapter.total_assets() > 10 * USDC_UNIT);
    }

    #[test]
    fn setup_supports_rate_down_and_illiquidity() {
        let mut world = World::new();
        world.setup(&Setup::Fund { user: 0, units: 50 });
        world.setup(&Setup::Deposit { user: 0, units: 50 });
        world.setup(&Setup::RateDown { bps: 500 });
        world.fx.venue.adapter.refresh();
        assert!(world.fx.venue.adapter.total_assets() < 50 * USDC_UNIT);

        world.setup(&Setup::Illiquid {
            cap: (10 * USDC_UNIT) as u64,
        });
        assert_eq!(
            world.fx.vault.available_liquidity(),
            10 * USDC_UNIT
        );
    }

    #[test]
    #[should_panic(expected = "ADPT_SH mismatch")]
    fn invariant_checker_detects_a_skipped_adapter_shares_update() {
        let mut world = World::new();
        world.setup(&Setup::Fund {
            user: 0,
            units: 100,
        });
        world.setup(&Setup::Deposit {
            user: 0,
            units: 100,
        });

        // Simulate an accounting bug that skips updating ADPT_SH.
        world.fx.env.as_contract(&world.fx.vault.address, || {
            world.fx.env.storage().instance().set(&ADPT_SH, &0_i128);
        });

        assert_invariants(&world);
    }

    #[test]
    fn check_accepts_success_and_typed_errors() {
        assert!(check::<(), (), ()>("ok", Ok(Ok(()))));
        assert!(!check::<(), (), u32>("vault error", Err(Ok(7))));
        assert!(!check::<(), (), u32>(
            "token error",
            Err(Err(InvokeError::Contract(10)))
        ));
    }

    #[test]
    #[should_panic(expected = "aborted instead of returning a typed contract error")]
    fn check_fails_on_a_host_abort() {
        check::<(), (), u32>("abort", Err(Err(InvokeError::Abort)));
    }

    #[test]
    #[should_panic(expected = "did not convert")]
    fn check_fails_on_a_conversion_error() {
        check::<(), &str, u32>("conversion", Ok(Err("bad value")));
    }
}
