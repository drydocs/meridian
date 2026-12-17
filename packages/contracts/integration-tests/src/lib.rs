#![no_std]

//! Cross-contract integration tests for Meridian.
//!
//! This crate ships no contract code. Everything lives under `tests/`, where
//! the real `MeridianVault`, `MusdcToken` and `MeridianBlendAdapter` are
//! registered together against a controllable mock Blend pool and driven with
//! enforcing (not blanket-mocked) authorization.
//!
//! Why a separate crate: the vault's unit tests stand in `MockMusdc` /
//! `MockAdapter`, and the mUSDC tests stand in a `MockVault`, so no other test
//! exercises the real contracts' wiring, authorization trees and the mUSDC
//! transfer callback into the vault together.

#[cfg(test)]
mod fixture_hashes {
    extern crate std;

    use soroban_sdk::{Bytes, Env};
    use std::format;
    use std::string::String;

    const PINNED_WASMS: &[(&str, &[u8], &str)] = &[
        (
            "backstop.wasm",
            include_bytes!("../fixtures/blend-v2/backstop.wasm"),
            "c1f4502a757e25c611f5a159bc1ab0eef64085adac6c68123dca66e87faffbc2",
        ),
        (
            "comet.wasm",
            include_bytes!("../fixtures/blend-v2/comet.wasm"),
            "5d721fa580714291f6846fc01738e86d70acb47e449ea75312e272a0f7436dd8",
        ),
        (
            "emitter.wasm",
            include_bytes!("../fixtures/blend-v2/emitter.wasm"),
            "438a5528cff17ede6fe515f095c43c5f15727af17d006971485e52462e7e7b89",
        ),
        (
            "mock_sep_40_oracle.wasm",
            include_bytes!("../fixtures/blend-v2/mock_sep_40_oracle.wasm"),
            "0cfd00e90b3c78d00c38b32dac43648b71d58eb675b707d5f69b06368424fa2d",
        ),
        (
            "pool.wasm",
            include_bytes!("../fixtures/blend-v2/pool.wasm"),
            "a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e",
        ),
        (
            "pool_factory.wasm",
            include_bytes!("../fixtures/blend-v2/pool_factory.wasm"),
            "31328050548831f63d2b72e37bcfd0bb7371b7907135755dbe09ed434d755ca9",
        ),
    ];

    fn sha256_hex(env: &Env, bytes: &[u8]) -> String {
        let digest = env.crypto().sha256(&Bytes::from_slice(env, bytes));
        let mut out = String::with_capacity(64);
        for byte in digest.to_array() {
            out.push_str(&format!("{byte:02x}"));
        }
        out
    }

    #[test]
    fn blend_v2_fixture_hashes_match_pinned_sha256() {
        let env = Env::default();
        for (name, bytes, expected) in PINNED_WASMS {
            let actual = sha256_hex(&env, bytes);
            assert_eq!(
                actual, *expected,
                "vendored Blend v2 fixture `{name}` SHA-256 mismatch"
            );
        }
    }
}
