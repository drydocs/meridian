//! Controllable mock DeFindex vault for cross-contract integration tests.
//!
//! Mirrors the real DeFindex vault's call shape:
//! - `deposit` pulls USDC from `from` with a real `token.transfer` (exercising
//!   the adapter's `authorize_as_current_contract` pre-auth) and mints dfToken
//!   shares at the configured share price.
//! - `withdraw` requires `from.require_auth()` (exercising the adapter's
//!   pre-auth for burning dfTokens) and transfers USDC back to `from`.
//! - `set_price` simulates yield or loss; `set_liquidity_cap` simulates
//!   illiquidity by moving excess USDC out of the vault; `set_fill_bps`
//!   simulates partial fills / deposit slippage; `set_faulty`,
//!   `set_withdraw_amounts`, and `set_asset_amounts_per_shares` exercise
//!   malformed or misbehaving protocol responses.

use soroban_sdk::{
    contract, contractimpl, symbol_short, token::TokenClient, vec, Address, Env, Map, Symbol, Val,
    Vec,
};

/// Fixed-point scale for share prices (`1.0` USDC per dfToken).
pub const PRICE_SCALE: i128 = 10_000_000;

/// Basis-point denominator (100% = `10_000`).
pub const BPS_DENOMINATOR: i128 = 10_000;

const MDV_USDC: Symbol = symbol_short!("MDV_USDC");
const MDV_SH: Symbol = symbol_short!("MDV_SH");
const MDV_PRC: Symbol = symbol_short!("MDV_PRC");
const MDV_FILL: Symbol = symbol_short!("MDV_FILL");
const MDV_WAMT: Symbol = symbol_short!("MDV_WAMT");
const MDV_FAULTY: Symbol = symbol_short!("MDV_FT");
const MDV_AAMT: Symbol = symbol_short!("MDV_AAMT");
const MDV_DMIN: Symbol = symbol_short!("MDV_DMIN");
const MDV_WMIN: Symbol = symbol_short!("MDV_WMIN");

#[contract]
pub struct MockDefindexVault;

#[contractimpl]
impl MockDefindexVault {
    pub fn initialize(env: Env, usdc: Address) {
        env.storage().instance().set(&MDV_USDC, &usdc);
        env.storage()
            .instance()
            .set(&MDV_SH, &Map::<Address, i128>::new(&env));
        env.storage().instance().set(&MDV_PRC, &PRICE_SCALE);
        env.storage().instance().set(&MDV_FILL, &BPS_DENOMINATOR);
        env.storage().instance().set(&MDV_FAULTY, &false);
    }

    /// Sets the dfToken share price scaled by [`PRICE_SCALE`].
    pub fn set_price(env: Env, price: i128) {
        env.storage().instance().set(&MDV_PRC, &price);
    }

    /// Returns the current dfToken share price scaled by [`PRICE_SCALE`].
    pub fn price(env: Env) -> i128 {
        env.storage()
            .instance()
            .get(&MDV_PRC)
            .unwrap_or(PRICE_SCALE)
    }

    /// Sets the deposit fill ratio in basis points (default `10_000` = 100%).
    /// Values below `10_000` mint proportionally fewer shares on `deposit`,
    /// simulating a partial fill or deposit slippage.
    pub fn set_fill_bps(env: Env, fill_bps: i128) {
        env.storage().instance().set(&MDV_FILL, &fill_bps);
    }

    /// Caps the mock vault's liquid USDC balance to `cap` by transferring any
    /// excess USDC to `sink`. This directly constrains
    /// `MeridianDefindexAdapter::available_liquidity()`.
    pub fn set_liquidity_cap(env: Env, cap: i128, sink: Address) {
        let usdc: Address = env.storage().instance().get(&MDV_USDC).unwrap();
        let token = TokenClient::new(&env, &usdc);
        let self_addr = env.current_contract_address();
        let current = token.balance(&self_addr);
        if current > cap {
            token.transfer(&self_addr, &sink, &(current - cap));
        }
    }

    /// Directly sets an account's dfToken share balance (for testing residual
    /// positions or pre-existing balances during migration).
    pub fn set_shares(env: Env, who: Address, shares: i128) {
        let mut map: Map<Address, i128> = env
            .storage()
            .instance()
            .get(&MDV_SH)
            .unwrap_or_else(|| Map::new(&env));
        map.set(who, shares);
        env.storage().instance().set(&MDV_SH, &map);
    }

    /// Overrides what `withdraw()` returns, to simulate a malformed or
    /// differently-shaped response from DeFindex.
    pub fn set_withdraw_amounts(env: Env, amounts: Vec<i128>) {
        env.storage().instance().set(&MDV_WAMT, &amounts);
    }

    /// Clears any `withdraw()` return override.
    pub fn clear_withdraw_amounts(env: Env) {
        env.storage().instance().remove(&MDV_WAMT);
    }

    /// Overrides what `get_asset_amounts_per_shares()` returns, to simulate a
    /// malformed DeFindex response.
    pub fn set_asset_amounts_per_shares(env: Env, amounts: Vec<i128>) {
        env.storage().instance().set(&MDV_AAMT, &amounts);
    }

    /// Clears any `get_asset_amounts_per_shares()` override.
    pub fn clear_asset_amounts_per_shares(env: Env) {
        env.storage().instance().remove(&MDV_AAMT);
    }

    /// Enables or disables faulty mode, where `deposit()` zeroes the caller's
    /// share balance instead of crediting shares.
    pub fn set_faulty(env: Env, faulty: bool) {
        env.storage().instance().set(&MDV_FAULTY, &faulty);
    }

    /// The `amounts_min[0]` passed to the last `deposit()` call.
    pub fn last_deposit_min(env: Env) -> i128 {
        env.storage().instance().get(&MDV_DMIN).unwrap_or(0)
    }

    /// The `min_amounts_out[0]` passed to the last `withdraw()` call.
    pub fn last_withdraw_min(env: Env) -> i128 {
        env.storage().instance().get(&MDV_WMIN).unwrap_or(0)
    }

    pub fn deposit(
        env: Env,
        amounts_desired: Vec<i128>,
        amounts_min: Vec<i128>,
        from: Address,
        _invest: bool,
    ) -> Val {
        let usdc: Address = env.storage().instance().get(&MDV_USDC).unwrap();
        let amount = amounts_desired.get(0).unwrap_or(0);
        env.storage()
            .instance()
            .set(&MDV_DMIN, &amounts_min.get(0).unwrap_or(0));

        TokenClient::new(&env, &usdc).transfer(&from, &env.current_contract_address(), &amount);

        let faulty: bool = env.storage().instance().get(&MDV_FAULTY).unwrap_or(false);
        let mut map: Map<Address, i128> = env
            .storage()
            .instance()
            .get(&MDV_SH)
            .unwrap_or_else(|| Map::new(&env));

        if faulty {
            map.set(from, 0_i128);
        } else {
            let price: i128 = env
                .storage()
                .instance()
                .get(&MDV_PRC)
                .unwrap_or(PRICE_SCALE);
            let fill_bps: i128 = env
                .storage()
                .instance()
                .get(&MDV_FILL)
                .unwrap_or(BPS_DENOMINATOR);
            let effective_amount = amount * fill_bps / BPS_DENOMINATOR;
            let minted_shares = effective_amount * PRICE_SCALE / price;
            let prev = map.get(from.clone()).unwrap_or(0);
            map.set(from, prev + minted_shares);
        }

        env.storage().instance().set(&MDV_SH, &map);
        Val::VOID.into()
    }

    pub fn withdraw(
        env: Env,
        withdraw_shares: i128,
        min_amounts_out: Vec<i128>,
        from: Address,
    ) -> Vec<i128> {
        from.require_auth();
        env.storage()
            .instance()
            .set(&MDV_WMIN, &min_amounts_out.get(0).unwrap_or(0));

        let mut map: Map<Address, i128> = env
            .storage()
            .instance()
            .get(&MDV_SH)
            .unwrap_or_else(|| Map::new(&env));
        let prev = map.get(from.clone()).unwrap_or(0);
        map.set(from.clone(), prev - withdraw_shares);
        env.storage().instance().set(&MDV_SH, &map);

        let price: i128 = env
            .storage()
            .instance()
            .get(&MDV_PRC)
            .unwrap_or(PRICE_SCALE);
        let default_payout = withdraw_shares * price / PRICE_SCALE;
        let amounts: Vec<i128> = env
            .storage()
            .instance()
            .get(&MDV_WAMT)
            .unwrap_or_else(|| vec![&env, default_payout]);

        let usdc: Address = env.storage().instance().get(&MDV_USDC).unwrap();
        let payout = amounts.get(0).unwrap_or(0);
        if payout > 0 {
            TokenClient::new(&env, &usdc).transfer(&env.current_contract_address(), &from, &payout);
        }
        amounts
    }

    pub fn balance(env: Env, id: Address) -> i128 {
        let map: Map<Address, i128> = env
            .storage()
            .instance()
            .get(&MDV_SH)
            .unwrap_or_else(|| Map::new(&env));
        map.get(id).unwrap_or(0)
    }

    pub fn get_asset_amounts_per_shares(env: Env, desired_shares: i128) -> Vec<i128> {
        let amounts_override: Option<Vec<i128>> = env.storage().instance().get(&MDV_AAMT);
        match amounts_override {
            Some(amounts) => amounts,
            None => {
                let price: i128 = env
                    .storage()
                    .instance()
                    .get(&MDV_PRC)
                    .unwrap_or(PRICE_SCALE);
                vec![&env, desired_shares * price / PRICE_SCALE]
            }
        }
    }
}
