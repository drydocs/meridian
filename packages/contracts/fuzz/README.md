# Vault fuzz targets

A cargo-fuzz workspace for the vault entry points. It drives the real `MeridianVault`, `MusdcToken` and `MeridianBlendAdapter` against the controllable mock Blend pool from the cross-contract integration tests (`../integration-tests/tests/integration/common.rs`, included by path rather than copied).

Every input first runs up to 12 arbitrary setup operations (fund, deposit, withdraw, transfer, yield, ledger jumps, begin a migration), so the vault holds deposits, yield and migration state. It then calls the target entry point with arbitrary arguments: addresses (users, admin, treasury, strangers, the vault, the adapter, the tokens), amounts biased toward zero, negative values and `i128` limits, and candidate adapters.

The invariant: a call either succeeds or fails with a typed error. A host abort (a panic, an arithmetic overflow, a failed `unwrap`) panics the harness, which libFuzzer records as a crash.

## Targets

| Target                 | Entry point                      |
| ---------------------- | -------------------------------- |
| `fuzz_deposit`         | `MeridianVault::deposit`         |
| `fuzz_withdraw`        | `MeridianVault::withdraw`        |
| `fuzz_on_transfer`     | `MeridianVault::on_transfer`     |
| `fuzz_set_adapter`     | `MeridianVault::set_adapter`     |
| `fuzz_begin_migration` | `MeridianVault::begin_migration` |
| `fuzz_migrate_adapter` | `MeridianVault::migrate_adapter` |

Authorization is mocked for every call, because the integration tests cover the authorization trees. `on_transfer` can only be called by the mUSDC contract, so the harness maps its arguments into what the token can send (non-negative balances and a transfer that does not exceed the sender's balance) instead of testing a caller that cannot exist.

## Running

cargo-fuzz needs a nightly compiler and runs on Linux and macOS.

```sh
cargo install cargo-fuzz

# From packages/contracts. +nightly overrides the toolchain pinned in rust-toolchain.toml.
cargo +nightly fuzz run fuzz_deposit -- -max_total_time=60

# Reproduce a crash that the nightly workflow uploaded.
cargo +nightly fuzz run fuzz_deposit fuzz/artifacts/fuzz_deposit/crash-<hash>
```

The libFuzzer driver is behind the default `libfuzzer` feature. The harness and its tests build without it, on stable and on any platform:

```sh
cd packages/contracts/fuzz
cargo test --locked --no-default-features
```

That runs the harness unit tests and a deterministic sweep (`tests/sweep.rs`) that feeds pseudo-random bytes through the same inputs and entry points, so an entry point that starts aborting fails `cargo test` too.

`Cargo.lock` is committed, so a run resolves the same dependency versions every time. Update it with `cargo update` inside this directory and commit the result.

## Corpus

`corpus/<target>/` holds seed inputs that cargo-fuzz restores on every run. The seeds are byte strings that decode to complete inputs; cargo-fuzz grows the corpus from them locally.

## CI

`.github/workflows/contracts-fuzz.yml` runs each target for five minutes every night and on demand, and uploads any crash from `fuzz/artifacts/<target>/`. The contract CI job runs the stable harness tests above on every change to `packages/contracts`.
