use crate::fixture::{rate_with_yield_bps, Fixture, USDC_UNIT};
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
    OnTransfer,
    SetAdapter,
    BeginMigration,
    MigrateAdapter,
}

/// A state-building operation run before the entry point.
#[derive(Debug, Clone, Arbitrary)]
pub enum Setup {
    Fund { user: u8, units: u32 },
    Deposit { user: u8, units: u32 },
    Withdraw { user: u8, shares: u32 },
    Transfer { from: u8, to: u8, shares: u32 },
    Yield { bps: u16 },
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
    amount: Amount,
    min_out: Amount,
    sender_before: Amount,
    receiver_before: Amount,
    target: Target,
    slippage_bps: u32,
    ledgers_before: u32,
}

/// Fails the run when a call aborted instead of returning a typed error.
pub fn check<T: Debug, C: Debug, E: Debug>(
    label: &str,
    result: Result<Result<T, C>, Result<E, InvokeError>>,
) {
    match result {
        Ok(Ok(_)) => {}
        // A typed contract error returned by the vault.
        Err(Ok(_)) => {}
        // A typed error raised by another contract (token, adapter, pool).
        Err(Err(InvokeError::Contract(_))) => {}
        Ok(Err(conversion)) => {
            panic!("{label}: result did not convert to its return type: {conversion:?}")
        }
        Err(Err(InvokeError::Abort)) => {
            panic!("{label}: aborted instead of returning a typed contract error")
        }
    }
}

struct World {
    fx: Fixture,
    users: Vec<Address>,
    stranger: Address,
}

impl World {
    fn new() -> Self {
        let fx = Fixture::new();
        let users = (0..USERS).map(|_| Address::generate(&fx.env)).collect();
        let stranger = Address::generate(&fx.env);
        World {
            fx,
            users,
            stranger,
        }
    }

    fn user(&self, index: u8) -> Address {
        self.users[usize::from(index) % USERS].clone()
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

    fn setup(&self, step: &Setup) {
        let fx = &self.fx;
        self.authorize_all();
        match step {
            Setup::Fund { user, units } => {
                StellarAssetClient::new(&fx.env, &fx.usdc)
                    .mint(&self.user(*user), &(i128::from(*units) * USDC_UNIT));
            }
            Setup::Deposit { user, units } => check(
                "setup deposit",
                fx.vault.try_deposit(
                    &self.user(*user),
                    &(i128::from(*units) * USDC_UNIT),
                    &0_i128,
                ),
            ),
            Setup::Withdraw { user, shares } => check(
                "setup withdraw",
                fx.vault.try_withdraw(
                    &self.user(*user),
                    &(i128::from(*shares) * USDC_UNIT),
                    &0_i128,
                ),
            ),
            Setup::Transfer { from, to, shares } => check(
                "setup transfer",
                fx.musdc_token().try_transfer(
                    &self.user(*from),
                    &self.user(*to),
                    &(i128::from(*shares) * USDC_UNIT),
                ),
            ),
            Setup::Yield { bps } => {
                fx.simulate_yield(rate_with_yield_bps(i128::from(*bps)));
                self.authorize_all();
            }
            Setup::Advance { ledgers } => fx.advance_ledgers(*ledgers % MAX_LEDGER_JUMP),
            Setup::BeginMigration => {
                let venue = fx.new_venue();
                check(
                    "setup begin_migration",
                    fx.vault
                        .try_begin_migration(&fx.admin, &venue.adapter.address),
                );
            }
        }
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
    let world = World::new();
    for step in input.setup.iter().take(MAX_SETUP) {
        world.setup(step);
    }
    let fx = &world.fx;
    world.authorize_all();
    fx.advance_ledgers(input.ledgers_before % MAX_LEDGER_JUMP);

    let who = world.address(&input.who);
    let amount = input.amount.value();
    let min_out = input.min_out.value();

    match entry {
        Entry::Deposit => check("deposit", fx.vault.try_deposit(&who, &amount, &min_out)),
        Entry::Withdraw => check("withdraw", fx.vault.try_withdraw(&who, &amount, &min_out)),
        Entry::OnTransfer => {
            let (moved, sender_before, receiver_before) = transfer_arguments(input);
            check(
                "on_transfer",
                fx.vault.try_on_transfer(
                    &who,
                    &world.address(&input.other),
                    &moved,
                    &sender_before,
                    &receiver_before,
                ),
            )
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
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn setup_reaches_an_initialized_vault_with_a_deposit() {
        let world = World::new();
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
        let world = World::new();
        world.setup(&Setup::Fund { user: 1, units: 10 });
        world.setup(&Setup::Deposit { user: 1, units: 10 });
        world.setup(&Setup::Yield { bps: 500 });
        world.setup(&Setup::BeginMigration);

        world.fx.venue.adapter.refresh();
        assert!(world.fx.venue.adapter.total_assets() > 10 * USDC_UNIT);
    }

    #[test]
    fn check_accepts_success_and_typed_errors() {
        check::<(), (), ()>("ok", Ok(Ok(())));
        check::<(), (), u32>("vault error", Err(Ok(7)));
        check::<(), (), u32>("token error", Err(Err(InvokeError::Contract(10))));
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
