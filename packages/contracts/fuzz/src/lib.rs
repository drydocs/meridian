//! Fuzz harness for the Meridian vault entry points.
//!
//! The harness drives the real `MeridianVault`, `MusdcToken` and
//! `MeridianBlendAdapter` against the controllable mock Blend pool from the
//! cross-contract integration tests (the fixture file is shared, not copied).
//! Every input first runs an arbitrary sequence of setup operations so the
//! vault holds deposits, yield and migration state, then calls the target
//! entry point with arbitrary arguments.
//!
//! The invariant: a call either succeeds or fails with a typed contract error.
//! A host abort (a panic, an arithmetic overflow, a failed `unwrap`) is a bug
//! and panics the harness, which libFuzzer records as a crash.

// The shared fixture is a test module with helpers this harness does not use,
// and its constructor is not a `Default`.
#![allow(dead_code, clippy::new_without_default)]

#[path = "../../integration-tests/tests/integration/common.rs"]
pub mod fixture;
pub mod harness;
pub mod invariants;

pub use harness::{check, run, Entry, Input};
