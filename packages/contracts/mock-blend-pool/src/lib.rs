//! Deployable mock Blend pool for local network rehearsals and integration
//! tests (#1621).
//!
//! Extracted from `integration-tests/tests/integration/common.rs` so it can
//! be deployed to a real localnet via `stellar contract deploy` without
//! requiring the `testutils` feature flag that the in-file copy needs.
//!
//! The mock mirrors the real Blend pool's call shape:
//!   - `submit` pulls USDC from `from` with a real `token.transfer(from, pool, amount)`
//!     (exercising the adapter's authorize_as_current_contract pre-auth).
//!   - Withdrawals are paid out of the pool's own USDC balance.
//!   - Yield is simulated by raising the bToken rate with `set_rate`; callers
//!     must also fund the pool with the matching USDC.
//!   - `get_reserve` and `get_positions` return the shapes the blend-adapter
//!     expects.
//!
//! The integration-tests crate imports this crate as a dev-dependency instead
//! of re-defining the pool inline.
#![no_std]

#[cfg(test)]
extern crate std;

use soroban_sdk::{
    contract, contractimpl, contracttype, symbol_short, token::TokenClient, Address, Env, Map,
    Symbol, Val, Vec,
};

// The Blend wire types are redefined here rather than imported from the
// blend-adapter crate. Linking that crate into this WASM would also export
// the adapter's `__constructor` and `initialize`, which collide with this
// contract's own `initialize` and make `stellar contract deploy` demand a
// `vault` constructor argument.
const REQUEST_SUPPLY_COLLATERAL: u32 = 2;
const REQUEST_WITHDRAW_COLLATERAL: u32 = 3;
const RATE_SCALAR: i128 = 1_000_000_000_000;

#[contracttype]
#[derive(Clone)]
pub struct Request {
    pub request_type: u32,
    pub address: Address,
    pub amount: i128,
}

#[contracttype]
pub struct Positions {
    pub liabilities: Map<u32, i128>,
    pub collateral: Map<u32, i128>,
    pub supply: Map<u32, i128>,
}

#[contracttype]
pub struct ReserveConfig {
    pub index: u32,
    pub decimals: u32,
    pub c_factor: u32,
    pub l_factor: u32,
    pub util: u32,
    pub max_util: u32,
    pub r_base: u32,
    pub r_one: u32,
    pub r_two: u32,
    pub r_three: u32,
    pub reactivity: u32,
    pub supply_cap: i128,
    pub enabled: bool,
}

#[contracttype]
pub struct ReserveData {
    pub d_rate: i128,
    pub b_rate: i128,
    pub ir_mod: i128,
    pub b_supply: i128,
    pub d_supply: i128,
    pub backstop_credit: i128,
    pub last_time: u64,
}

#[contracttype]
pub struct Reserve {
    pub asset: Address,
    pub config: ReserveConfig,
    pub data: ReserveData,
    pub scalar: i128,
}

const M_RATE: Symbol = symbol_short!("M_RATE");
const M_COLLAT: Symbol = symbol_short!("M_COLLAT");

/// The adapter's reserve index in the mock pool.
pub const RESERVE_INDEX: u32 = 0;

/// One USDC in stroops (7 decimals).
pub const USDC_UNIT: i128 = 10_000_000;

/// A controllable stand-in for a Blend pool, deployable to any Stellar
/// environment via `stellar contract deploy`.
///
/// The contract mirrors the real pool's call shape so the blend-adapter's
/// authorization trees and rate math are genuinely exercised in rehearsal runs.
#[contract]
pub struct MockBlendPool;

#[contractimpl]
impl MockBlendPool {
    pub fn initialize(env: Env) {
        env.storage().instance().set(&M_RATE, &RATE_SCALAR);
        env.storage().instance().set(&M_COLLAT, &0_i128);
    }

    pub fn set_rate(env: Env, rate: i128) {
        env.storage().instance().set(&M_RATE, &rate);
    }

    pub fn rate(env: Env) -> i128 {
        env.storage().instance().get(&M_RATE).unwrap()
    }

    /// Total bTokens held as collateral.
    pub fn collateral(env: Env) -> i128 {
        env.storage().instance().get(&M_COLLAT).unwrap_or(0_i128)
    }

    pub fn submit(
        env: Env,
        from: Address,
        _spender: Address,
        to: Address,
        requests: Vec<Request>,
    ) -> Val {
        let rate: i128 = env.storage().instance().get(&M_RATE).unwrap();
        let mut collateral: i128 = env.storage().instance().get(&M_COLLAT).unwrap_or(0_i128);

        for req in requests.iter() {
            if req.request_type == REQUEST_SUPPLY_COLLATERAL {
                TokenClient::new(&env, &req.address).transfer(
                    &from,
                    &env.current_contract_address(),
                    &req.amount,
                );
                collateral += req.amount * RATE_SCALAR / rate;
            } else if req.request_type == REQUEST_WITHDRAW_COLLATERAL {
                collateral -= req.amount * RATE_SCALAR / rate;
                TokenClient::new(&env, &req.address).transfer(
                    &env.current_contract_address(),
                    &to,
                    &req.amount,
                );
            }
        }
        env.storage().instance().set(&M_COLLAT, &collateral);
        Val::VOID.into()
    }

    pub fn get_reserve(env: Env, asset: Address) -> Reserve {
        let rate: i128 = env.storage().instance().get(&M_RATE).unwrap();
        Reserve {
            asset,
            config: ReserveConfig {
                index: RESERVE_INDEX,
                decimals: 7,
                c_factor: 0,
                l_factor: 0,
                util: 0,
                max_util: 0,
                r_base: 0,
                r_one: 0,
                r_two: 0,
                r_three: 0,
                reactivity: 0,
                supply_cap: 0,
                enabled: true,
            },
            data: ReserveData {
                d_rate: rate,
                b_rate: rate,
                ir_mod: 0,
                b_supply: 0,
                d_supply: 0,
                backstop_credit: 0,
                last_time: 0,
            },
            // Deliberately NOT RATE_SCALAR: the real reserve reports
            // 10^decimals here, and the adapter must ignore it.
            scalar: USDC_UNIT,
        }
    }

    pub fn get_positions(env: Env, _address: Address) -> Positions {
        let collateral: i128 = env.storage().instance().get(&M_COLLAT).unwrap_or(0_i128);
        let mut collateral_map = Map::new(&env);
        collateral_map.set(RESERVE_INDEX, collateral);
        Positions {
            liabilities: Map::new(&env),
            collateral: collateral_map,
            supply: Map::new(&env),
        }
    }
}
