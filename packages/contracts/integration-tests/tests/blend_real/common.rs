//! Shared fixture: real Blend v2 contracts (pool factory, pool, backstop,
//! emitter, comet LP, SEP-40 mock oracle) wired to the real Meridian vault,
//! mUSDC token, and Blend adapter.

#![allow(clippy::zero_prefixed_literal, clippy::inconsistent_digit_grouping)]

use meridian_blend_adapter::{MeridianBlendAdapter, MeridianBlendAdapterClient};
use meridian_musdc_token::MusdcToken;
use meridian_vault::{MeridianVault, MeridianVaultClient};
use soroban_sdk::{
    testutils::{Address as _, BytesN as _, Ledger as _, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    vec, Address, BytesN, Env, IntoVal, String, Symbol, Val, Vec,
};

#[allow(clippy::too_many_arguments)]
pub mod pool_factory {
    soroban_sdk::contractimport!(file = "fixtures/blend-v2/pool_factory.wasm");
}

#[allow(clippy::too_many_arguments)]
pub mod pool {
    soroban_sdk::contractimport!(file = "fixtures/blend-v2/pool.wasm");
}

#[allow(clippy::too_many_arguments)]
pub mod backstop {
    soroban_sdk::contractimport!(file = "fixtures/blend-v2/backstop.wasm");
}

#[allow(clippy::too_many_arguments)]
pub mod emitter {
    soroban_sdk::contractimport!(file = "fixtures/blend-v2/emitter.wasm");
}

#[allow(clippy::too_many_arguments)]
pub mod comet {
    soroban_sdk::contractimport!(file = "fixtures/blend-v2/comet.wasm");
}

#[allow(clippy::too_many_arguments)]
pub mod oracle {
    soroban_sdk::contractimport!(file = "fixtures/blend-v2/mock_sep_40_oracle.wasm");
}

/// One USDC in stroops (7 decimals).
pub const USDC_UNIT: i128 = 10_000_000;

pub const fn usdc(n: i128) -> i128 {
    n * USDC_UNIT
}

/// Ledger time every fixture starts at.
pub const START_TIME: u64 = 1_700_000_000;

/// Blend v2 pool status values (from blend-contracts-v2/pool/src/constants.rs).
/// Admin-settable statuses are even (0=AdminActive, 2=AdminOnIce, 4=AdminFrozen);
/// protocol-managed statuses are odd (1=Active, 3=OnIce, 5=Frozen).
pub const POOL_STATUS_ACTIVE: u32 = 1;
pub const POOL_STATUS_ADMIN_ON_ICE: u32 = 2;
pub const POOL_STATUS_ON_ICE: u32 = 3;
pub const POOL_STATUS_ADMIN_FROZEN: u32 = 4;

/// Blend v2 RequestType values.
pub const REQUEST_SUPPLY_COLLATERAL: u32 = 2;
pub const REQUEST_BORROW: u32 = 4;
pub const REQUEST_REPAY: u32 = 5;

/// Default USDC reserve config matching Blend v2's standard 7-decimal setup.
pub fn default_usdc_reserve_config(supply_cap: i128) -> pool::ReserveConfig {
    pool::ReserveConfig {
        decimals: 7,
        c_factor: 0_7500000,
        l_factor: 0_7500000,
        util: 0_7500000,
        max_util: 0_9500000,
        r_base: 0_0100000,
        r_one: 0_0500000,
        r_two: 0_5000000,
        r_three: 1_5000000,
        reactivity: 0_0000020,
        index: 0,
        supply_cap,
        enabled: true,
    }
}

#[allow(dead_code)]
pub struct RealBlendFixture {
    pub env: Env,
    pub deployer: Address,
    pub admin: Address,
    pub treasury: Address,
    pub usdc_issuer: Address,
    pub usdc: Address,
    pub collateral_token: Address,
    pub pool: pool::Client<'static>,
    pub adapter: MeridianBlendAdapterClient<'static>,
    pub musdc: Address,
    pub vault: MeridianVaultClient<'static>,
}

impl RealBlendFixture {
    /// Deploys a real Blend v2 pool through the factory, configures a USDC
    /// reserve (plus a secondary collateral reserve so borrowers can borrow
    /// USDC and drive interest/utilisation), sets emissions to zero and oracle
    /// prices to $1.00, and wires the real vault, mUSDC, and Blend adapter.
    pub fn new() -> Self {
        Self::with_supply_cap(100_000_000 * USDC_UNIT)
    }

    pub fn with_supply_cap(usdc_supply_cap: i128) -> Self {
        let env = Env::default();
        env.cost_estimate().budget().reset_unlimited();
        env.mock_all_auths();
        env.ledger().with_mut(|li| {
            li.timestamp = START_TIME;
            li.sequence_number = 10_000;
            li.min_persistent_entry_ttl = 10_000_000;
            li.min_temp_entry_ttl = 10_000_000;
            li.max_entry_ttl = 20_000_000;
        });

        let deployer = Address::generate(&env);
        let admin = Address::generate(&env);
        let treasury = Address::generate(&env);
        let usdc_issuer = deployer.clone();

        let blnd = env
            .register_stellar_asset_contract_v2(deployer.clone())
            .address();
        let usdc = env
            .register_stellar_asset_contract_v2(usdc_issuer.clone())
            .address();
        let collateral_token = env
            .register_stellar_asset_contract_v2(deployer.clone())
            .address();

        // 1. Deploy Blend v2 core contracts (emitter, comet LP, backstop, pool_factory).
        let emitter_id = env.register(emitter::WASM, ());
        let backstop_id = Address::generate(&env);
        let pool_factory_id = Address::generate(&env);
        let comet_id = env.register(comet::WASM, ());

        let blnd_sac = StellarAssetClient::new(&env, &blnd);
        let usdc_sac = StellarAssetClient::new(&env, &usdc);
        blnd_sac.mint(&deployer, &(1_000_0000000 * 2001));
        usdc_sac.mint(&deployer, &(25_0000000 * 2001));

        let comet_client = comet::Client::new(&env, &comet_id);
        comet_client.init(
            &deployer,
            &vec![&env, blnd.clone(), usdc.clone()],
            &vec![&env, 0_8000000, 0_2000000],
            &vec![&env, 1_000_0000000, 25_0000000],
            &0_0030000,
        );
        comet_client.join_pool(
            &199_900_0000000,
            &vec![&env, 1_000_0000000 * 2000, 25_0000000 * 2000],
            &deployer,
        );

        blnd_sac.set_admin(&emitter_id);
        let emitter_client = emitter::Client::new(&env, &emitter_id);
        emitter_client.initialize(&blnd, &backstop_id, &comet_id);

        env.register_at(
            &backstop_id,
            backstop::WASM,
            (
                comet_id.clone(),
                emitter_id.clone(),
                blnd.clone(),
                usdc.clone(),
                pool_factory_id.clone(),
                Vec::<(Address, i128)>::new(&env),
            ),
        );
        let backstop_client = backstop::Client::new(&env, &backstop_id);

        let pool_hash = env.deployer().upload_contract_wasm(pool::WASM);
        env.register_at(
            &pool_factory_id,
            pool_factory::WASM,
            (pool_factory::PoolInitMeta {
                backstop: backstop_id.clone(),
                blnd_id: blnd.clone(),
                pool_hash,
            },),
        );
        let pool_factory_client = pool_factory::Client::new(&env, &pool_factory_id);

        // 2. Deploy and configure the SEP-40 mock oracle ($1.00 for both assets).
        let oracle_id = env.register(oracle::WASM, ());
        let oracle_client = oracle::Client::new(&env, &oracle_id);
        oracle_client.set_data(
            &deployer,
            &oracle::Asset::Other(Symbol::new(&env, "USD")),
            &vec![
                &env,
                oracle::Asset::Stellar(usdc.clone()),
                oracle::Asset::Stellar(collateral_token.clone()),
            ],
            &7_u32,
            &300_u32,
        );
        oracle_client.set_price_stable(&vec![&env, 1_0000000_i128, 1_0000000_i128]);

        // 3. Deploy the Blend pool through the factory.
        let pool_id = pool_factory_client.deploy(
            &deployer,
            &String::from_str(&env, "Meridian Test Pool"),
            &BytesN::<32>::random(&env),
            &oracle_id,
            &0_1000000_u32, // 10% backstop take rate
            &4_u32,         // max positions
            &1_0000000_i128,
        );
        let pool_client = pool::Client::new(&env, &pool_id);

        // 4. Configure USDC reserve (index 0) and collateral reserve (index 1).
        let usdc_config = default_usdc_reserve_config(usdc_supply_cap);
        pool_client.queue_set_reserve(&usdc, &usdc_config);
        pool_client.set_reserve(&usdc);

        let mut collateral_config = default_usdc_reserve_config(100_000_000 * USDC_UNIT);
        collateral_config.index = 1;
        pool_client.queue_set_reserve(&collateral_token, &collateral_config);
        pool_client.set_reserve(&collateral_token);

        // 5. Explicitly set emissions to zero (empty emission metadata).
        pool_client.set_emissions_config(&vec![&env]);

        // 6. Fund backstop and activate the pool.
        backstop_client.deposit(&deployer, &pool_id, &50_000_0000000);
        pool_client.set_status(&POOL_STATUS_ON_ICE);
        let status = pool_client.update_status();
        assert_eq!(status, POOL_STATUS_ACTIVE, "Blend pool must become active");

        // 7. Register real Meridian vault, mUSDC, and Blend adapter.
        let vault_id = Address::generate(&env);
        let musdc_id = Address::generate(&env);
        let adapter_id = env.register(
            MeridianBlendAdapter,
            (vault_id.clone(), pool_id.clone(), usdc.clone()),
        );
        env.register_at(
            &musdc_id,
            MusdcToken,
            (
                vault_id.clone(),
                7_u32,
                String::from_str(&env, "Meridian USDC"),
                String::from_str(&env, "mUSDC"),
            ),
        );
        env.register_at(
            &vault_id,
            MeridianVault,
            (
                admin.clone(),
                usdc.clone(),
                musdc_id.clone(),
                adapter_id.clone(),
                treasury.clone(),
            ),
        );

        // Enforcing auth mode for all test operations.
        env.set_auths(&[]);

        let adapter = MeridianBlendAdapterClient::new(&env, &adapter_id);
        let vault = MeridianVaultClient::new(&env, &vault_id);

        Self {
            env,
            deployer,
            admin,
            treasury,
            usdc_issuer,
            usdc,
            collateral_token,
            pool: pool_client,
            adapter,
            musdc: musdc_id,
            vault,
        }
    }

    pub fn usdc_client(&self) -> TokenClient<'_> {
        TokenClient::new(&self.env, &self.usdc)
    }

    pub fn musdc_client(&self) -> TokenClient<'_> {
        TokenClient::new(&self.env, &self.musdc)
    }

    pub fn usdc_balance(&self, who: &Address) -> i128 {
        self.usdc_client().balance(who)
    }

    pub fn musdc_balance(&self, who: &Address) -> i128 {
        self.musdc_client().balance(who)
    }

    pub fn authorize(
        &self,
        who: &Address,
        contract: &Address,
        fn_name: &str,
        args: impl IntoVal<Env, Vec<Val>>,
        sub_invokes: &[MockAuthInvoke],
    ) {
        self.env.mock_auths(&[MockAuth {
            address: who,
            invoke: &MockAuthInvoke {
                contract,
                fn_name,
                args: args.into_val(&self.env),
                sub_invokes,
            },
        }]);
    }

    pub fn fund_usdc(&self, who: &Address, amount: i128) {
        self.authorize(
            &self.usdc_issuer,
            &self.usdc,
            "mint",
            (who.clone(), amount),
            &[],
        );
        StellarAssetClient::new(&self.env, &self.usdc).mint(who, &amount);
    }

    pub fn deposit(&self, user: &Address, amount: i128) -> i128 {
        self.authorize(
            user,
            &self.vault.address,
            "deposit",
            (user.clone(), amount, 0_i128),
            &[MockAuthInvoke {
                contract: &self.usdc,
                fn_name: "transfer",
                args: (user.clone(), self.adapter.address.clone(), amount).into_val(&self.env),
                sub_invokes: &[],
            }],
        );
        self.vault.deposit(user, &amount, &0_i128)
    }

    pub fn try_deposit(
        &self,
        user: &Address,
        amount: i128,
    ) -> Result<
        Result<i128, soroban_sdk::Error>,
        Result<meridian_vault::ContractError, soroban_sdk::InvokeError>,
    > {
        self.authorize(
            user,
            &self.vault.address,
            "deposit",
            (user.clone(), amount, 0_i128),
            &[MockAuthInvoke {
                contract: &self.usdc,
                fn_name: "transfer",
                args: (user.clone(), self.adapter.address.clone(), amount).into_val(&self.env),
                sub_invokes: &[],
            }],
        );
        self.vault.try_deposit(user, &amount, &0_i128)
    }

    pub fn withdraw(&self, user: &Address, shares: i128) -> i128 {
        self.authorize(
            user,
            &self.vault.address,
            "withdraw",
            (user.clone(), shares, 0_i128),
            &[MockAuthInvoke {
                contract: &self.musdc,
                fn_name: "burn",
                args: (user.clone(), shares).into_val(&self.env),
                sub_invokes: &[],
            }],
        );
        self.vault.withdraw(user, &shares, &0_i128)
    }

    pub fn try_withdraw(
        &self,
        user: &Address,
        shares: i128,
    ) -> Result<
        Result<i128, soroban_sdk::Error>,
        Result<meridian_vault::ContractError, soroban_sdk::InvokeError>,
    > {
        self.authorize(
            user,
            &self.vault.address,
            "withdraw",
            (user.clone(), shares, 0_i128),
            &[MockAuthInvoke {
                contract: &self.musdc,
                fn_name: "burn",
                args: (user.clone(), shares).into_val(&self.env),
                sub_invokes: &[],
            }],
        );
        self.vault.try_withdraw(user, &shares, &0_i128)
    }

    /// Advances both ledger sequence number and timestamp (5 seconds per ledger).
    pub fn advance_time_and_ledgers(&self, seconds: u64) {
        let ledgers = (seconds / 5).max(1) as u32;
        self.env.ledger().with_mut(|li| {
            li.timestamp += seconds;
            li.sequence_number += ledgers;
        });
    }

    /// Has a third-party borrower supply `collateral_amount` of the secondary
    /// collateral token and borrow `borrow_usdc` from the Blend pool, creating
    /// real utilisation and driving `b_rate` accrual over time.
    pub fn borrow_usdc(&self, collateral_amount: i128, borrow_usdc: i128) -> Address {
        let borrower = Address::generate(&self.env);
        self.env.mock_all_auths();
        StellarAssetClient::new(&self.env, &self.collateral_token)
            .mint(&borrower, &collateral_amount);
        self.pool.submit(
            &borrower,
            &borrower,
            &borrower,
            &vec![
                &self.env,
                pool::Request {
                    request_type: REQUEST_SUPPLY_COLLATERAL,
                    address: self.collateral_token.clone(),
                    amount: collateral_amount,
                },
                pool::Request {
                    request_type: REQUEST_BORROW,
                    address: self.usdc.clone(),
                    amount: borrow_usdc,
                },
            ],
        );
        self.env.set_auths(&[]);
        borrower
    }

    /// Repays a borrower's USDC debt in full (mints extra USDC to cover accrued
    /// interest; Blend caps the actual repayment at the borrower's debt).
    pub fn repay_usdc(&self, borrower: &Address, max_repay: i128) {
        self.env.mock_all_auths();
        StellarAssetClient::new(&self.env, &self.usdc).mint(borrower, &max_repay);
        self.pool.submit(
            borrower,
            borrower,
            borrower,
            &vec![
                &self.env,
                pool::Request {
                    request_type: REQUEST_REPAY,
                    address: self.usdc.clone(),
                    amount: max_repay,
                },
            ],
        );
        self.env.set_auths(&[]);
    }

    /// Sets the Blend pool's status as the pool admin (`deployer`).
    pub fn set_pool_status(&self, status: u32) {
        self.env.mock_all_auths();
        self.pool.set_status(&status);
        self.env.set_auths(&[]);
    }
}
