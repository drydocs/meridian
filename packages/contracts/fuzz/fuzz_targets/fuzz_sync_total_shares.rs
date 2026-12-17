#![no_main]
//! Fuzz target for `MeridianVault::sync_total_shares`, run against the real vault, mUSDC and
//! Blend adapter after an arbitrary sequence of setup operations.

use libfuzzer_sys::fuzz_target;
use meridian_contracts_fuzz::{run, Entry, Input};

fuzz_target!(|input: Input| run(&input, Entry::SyncTotalShares));