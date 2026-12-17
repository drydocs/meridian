//! Deterministic sweep of the fuzz harness on stable Rust.
//!
//! cargo-fuzz explores far more inputs, but only runs nightly on Linux. This
//! sweep feeds pseudo-random bytes through the same `Arbitrary` input and
//! entry points, so a regression that makes an entry point abort fails
//! `cargo test` as well.

use arbitrary::{Arbitrary, Unstructured};
use meridian_contracts_fuzz::{run, Entry, Input};

const ENTRIES: [Entry; 17] = [
    Entry::Deposit,
    Entry::Withdraw,
    Entry::WithdrawAssets,
    Entry::OnTransfer,
    Entry::SetAdapter,
    Entry::BeginMigration,
    Entry::CancelMigration,
    Entry::MigrateAdapter,
    Entry::RescueToken,
    Entry::SyncTotalShares,
    Entry::SetCap,
    Entry::ExtendTtl,
    Entry::TokenTransfer,
    Entry::TokenTransferFrom,
    Entry::TokenBurn,
    Entry::TokenApprove,
    Entry::AdminHandover,
];

fn bytes(seed: u64, len: usize) -> Vec<u8> {
    let mut state = seed | 1;
    (0..len)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state >> 24) as u8
        })
        .collect()
}

#[test]
fn every_entry_point_returns_typed_errors_on_pseudo_random_input() {
    let mut executed = 0;
    for (index, entry) in ENTRIES.iter().enumerate() {
        for round in 0..150_u64 {
            let data = bytes(round * 7919 + index as u64 + 1, 512);
            let Ok(input) = Input::arbitrary(&mut Unstructured::new(&data)) else {
                continue;
            };
            run(&input, *entry);
            executed += 1;
        }
    }
    assert!(executed > 400, "only {executed} inputs decoded");
}
