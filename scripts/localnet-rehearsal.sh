#!/usr/bin/env bash
# shellcheck shell=bash
#
# Localnet deploy rehearsal (#1621).
#
# Starts stellar/quickstart in --local mode, funds fresh identities, deploys a
# test USDC SAC and two mock Blend pools/adapters (the second gives the smoke
# test a distinct, valid migration target), runs the shared deploy_vault_stack
# with localnet network flags, then runs scripts/localnet-smoke.ts.
#
# The rehearsal never touches packages/shared/deployed-contracts.json: the
# manifest write goes to $MANIFEST_OUT only (deployed-contracts.localnet.json
# by default), and this script's exit trap removes that file. The workflow also
# asserts the checked-in manifest is unchanged.
#
# Usage: bash scripts/localnet-rehearsal.sh
#
# Requires: docker, stellar CLI, cargo (wasm32v1-none), node, and the repo's
# node_modules (for tsx and @stellar/stellar-sdk).

set -euo pipefail

REPO_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

STELLAR_IMAGE="${STELLAR_IMAGE:-stellar/quickstart:latest}"
RPC_PORT="${RPC_PORT:-8000}"
NETWORK_PASS="${NETWORK_PASS:-Standalone Network ; February 2017}"
RPC_URL="${RPC_URL:-http://localhost:${RPC_PORT}/soroban/rpc}"
FRIENDBOT_URL="${RPC_URL%/soroban/rpc}/friendbot"
MANIFEST_OUT="${MANIFEST_OUT:-${REPO_ROOT}/packages/shared/deployed-contracts.localnet.json}"
WORK_DIR=$(mktemp -d)
CONTAINER_NAME="meridian-localnet-rehearsal-$$"

cleanup() {
  echo ""
  echo "--- Stopping localnet container ---"
  docker stop "$CONTAINER_NAME" 2>/dev/null || true
  docker rm "$CONTAINER_NAME" 2>/dev/null || true
  rm -f "$MANIFEST_OUT"
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

# Runs node against the repo's @stellar/stellar-sdk to create a fresh
# keypair; prints "secret<TAB>public". Keypair.random() needs no entropy
# plumbing and yields well-formed S.../G... credentials for the CLI.
new_keypair() {
  node -e '
    const sdk = require("@stellar/stellar-sdk");
    const kp = sdk.Keypair.random();
    process.stdout.write(kp.secret() + "\t" + kp.publicKey());
  '
}

# Friendbot comes up after the RPC reports healthy, so funding retries with
# a growing delay until it answers.
fund() {
  local address="$1"
  local attempt delay=2
  for attempt in $(seq 1 10); do
    if curl -sf "${FRIENDBOT_URL}?addr=${address}" >/dev/null; then
      return 0
    fi
    echo "Friendbot not ready (attempt ${attempt}/10), retrying in ${delay}s..." >&2
    sleep "$delay"
    if [ "$delay" -lt 15 ]; then
      delay=$((delay * 2))
    fi
  done
  echo "ERROR: friendbot did not fund ${address}." >&2
  exit 1
}

# Captures a stellar CLI invocation's combined output in $LAST_INVOKE_OUTPUT
# and returns its exit status, so callers can grep either stream.
run_stellar() {
  local out
  out=$(mktemp)
  if "$@" >"$out" 2>&1; then
    LAST_INVOKE_OUTPUT=$(cat "$out")
    rm -f "$out"
    return 0
  fi
  LAST_INVOKE_OUTPUT=$(cat "$out")
  rm -f "$out"
  return 1
}

contract_id_from_invoke() {
  printf '%s\n' "$LAST_INVOKE_OUTPUT" |
    grep -oE '^C[A-Z2-7]{55}$' | tail -n 1
}

hash64_from_invoke() {
  printf '%s\n' "$LAST_INVOKE_OUTPUT" |
    grep -oE '^[0-9a-f]{64}$' | tail -n 1
}

# ---------------------------------------------------------------------------
# Start quickstart and wait for RPC
# ---------------------------------------------------------------------------

echo "=== Starting stellar/quickstart (${STELLAR_IMAGE}) ==="
docker run -d \
  --name "$CONTAINER_NAME" \
  -p "${RPC_PORT}:8000" \
  "$STELLAR_IMAGE" \
  --local \
  --enable-soroban-rpc

echo "Waiting for localnet RPC..."
for _ in $(seq 1 60); do
  if curl -sf "$RPC_URL" -X POST \
      -H 'Content-Type: application/json' \
      -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' \
      >/dev/null 2>&1; then
    echo "Localnet is up."
    break
  fi
  sleep 2
done

if ! curl -sf "$RPC_URL" -X POST \
    -H 'Content-Type: application/json' \
    -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' \
    >/dev/null 2>&1; then
  echo "ERROR: localnet RPC did not become ready in time." >&2
  docker logs "$CONTAINER_NAME" >&2 || true
  exit 1
fi

STELLAR_NETWORK_FLAGS=(--rpc-url "$RPC_URL" --network-passphrase "$NETWORK_PASS")

# ---------------------------------------------------------------------------
# Identities
# ---------------------------------------------------------------------------

echo ""
echo "=== Creating and funding identities ==="

DEPLOYER_PAIR=$(new_keypair)
ADMIN_PAIR=$(new_keypair)
USDC_ISSUER_PAIR=$(new_keypair)
DEPLOYER_SECRET=${DEPLOYER_PAIR%%$'\t'*}
DEPLOYER_ADDRESS=${DEPLOYER_PAIR##*$'\t'}
ADMIN_SECRET=${ADMIN_PAIR%%$'\t'*}
ADMIN_ADDRESS=${ADMIN_PAIR##*$'\t'}
USDC_ISSUER_SECRET=${USDC_ISSUER_PAIR%%$'\t'*}
USDC_ISSUER_ADDRESS=${USDC_ISSUER_PAIR##*$'\t'}

# Secrets never reach the transcript; addresses do.
echo "Funding deployer: $DEPLOYER_ADDRESS"
fund "$DEPLOYER_ADDRESS"
echo "Funding admin:    $ADMIN_ADDRESS"
fund "$ADMIN_ADDRESS"
echo "Funding issuer:   $USDC_ISSUER_ADDRESS"
fund "$USDC_ISSUER_ADDRESS"

# ---------------------------------------------------------------------------
# Test USDC SAC
# ---------------------------------------------------------------------------

echo ""
echo "=== Deploying test USDC SAC ==="

if ! run_stellar stellar contract asset deploy \
  "${STELLAR_NETWORK_FLAGS[@]}" \
  --source "$USDC_ISSUER_SECRET" \
  --asset "USDC:${USDC_ISSUER_ADDRESS}"; then
  echo "ERROR: failed to deploy the test USDC SAC." >&2
  printf '%s\n' "$LAST_INVOKE_OUTPUT" >&2
  exit 1
fi
USDC_ID=$(contract_id_from_invoke)
if [ -z "$USDC_ID" ]; then
  echo "ERROR: stellar CLI returned no USDC contract id." >&2
  printf '%s\n' "$LAST_INVOKE_OUTPUT" >&2
  exit 1
fi
echo "Test USDC: $USDC_ID"

# ---------------------------------------------------------------------------
# Fund the admin with test USDC
# ---------------------------------------------------------------------------

echo ""
echo "=== Funding admin with test USDC ==="

# A classic-asset SAC only moves balances for accounts that trust the issuer,
# so the admin opens a USDC trustline before the issuer mints to it.
if ! run_stellar stellar tx new change-trust \
  "${STELLAR_NETWORK_FLAGS[@]}" \
  --source "$ADMIN_SECRET" \
  --line "USDC:${USDC_ISSUER_ADDRESS}"; then
  echo "ERROR: failed to create the admin USDC trustline." >&2
  printf '%s\n' "$LAST_INVOKE_OUTPUT" >&2
  exit 1
fi

if ! run_stellar stellar contract invoke \
  "${STELLAR_NETWORK_FLAGS[@]}" \
  --source "$USDC_ISSUER_SECRET" \
  --id "$USDC_ID" \
  --send yes \
  -- mint --to "$ADMIN_ADDRESS" --amount 10000000; then
  echo "ERROR: failed to mint test USDC to the admin." >&2
  printf '%s\n' "$LAST_INVOKE_OUTPUT" >&2
  exit 1
fi
echo "Admin funded with 10000000 stroops of test USDC."

# ---------------------------------------------------------------------------
# Mock Blend pool WASM + two deployed instances
# ---------------------------------------------------------------------------

echo ""
echo "=== Building contract WASMs (mock pool + blend adapter) ==="
(cd "$REPO_ROOT/packages/contracts" &&
  cargo build --release -p meridian-mock-blend-pool -p meridian-blend-adapter \
    --target wasm32v1-none --locked)

MOCK_POOL_WASM="$REPO_ROOT/packages/contracts/target/wasm32v1-none/release/meridian_mock_blend_pool.wasm"
if [ ! -f "$MOCK_POOL_WASM" ]; then
  echo "ERROR: mock pool WASM missing after build: $MOCK_POOL_WASM" >&2
  exit 1
fi

echo "Uploading mock pool WASM..."
if ! run_stellar stellar contract upload \
  "${STELLAR_NETWORK_FLAGS[@]}" \
  --source "$DEPLOYER_SECRET" \
  --wasm "$MOCK_POOL_WASM"; then
  echo "ERROR: mock pool WASM upload failed." >&2
  printf '%s\n' "$LAST_INVOKE_OUTPUT" >&2
  exit 1
fi
MOCK_POOL_HASH=$(hash64_from_invoke)
if [ -z "$MOCK_POOL_HASH" ]; then
  echo "ERROR: stellar CLI returned no WASM hash for the mock pool." >&2
  printf '%s\n' "$LAST_INVOKE_OUTPUT" >&2
  exit 1
fi

deploy_mock_pool() {
  local name="$1"
  local id
  if ! run_stellar stellar contract deploy \
    "${STELLAR_NETWORK_FLAGS[@]}" \
    --source "$DEPLOYER_SECRET" \
    --wasm-hash "$MOCK_POOL_HASH"; then
    echo "ERROR: failed to deploy mock pool ${name}." >&2
    printf '%s\n' "$LAST_INVOKE_OUTPUT" >&2
    exit 1
  fi
  id=$(contract_id_from_invoke)
  if [ -z "$id" ]; then
    echo "ERROR: stellar CLI returned no contract id for mock pool ${name}." >&2
    printf '%s\n' "$LAST_INVOKE_OUTPUT" >&2
    exit 1
  fi
  if ! run_stellar stellar contract invoke \
    "${STELLAR_NETWORK_FLAGS[@]}" \
    --source "$DEPLOYER_SECRET" \
    --id "$id" \
    -- initialize; then
    echo "ERROR: failed to initialize mock pool ${name} (${id})." >&2
    printf '%s\n' "$LAST_INVOKE_OUTPUT" >&2
    exit 1
  fi
  printf '%s' "$id"
}

BLEND_POOL_ID=$(deploy_mock_pool primary)
echo "Primary mock Blend pool: $BLEND_POOL_ID"
SECONDARY_POOL_ID=$(deploy_mock_pool secondary)
echo "Secondary mock Blend pool: $SECONDARY_POOL_ID"

# ---------------------------------------------------------------------------
# Secondary adapter (the smoke test's migration target)
# ---------------------------------------------------------------------------

SECONDARY_ADAPTER_WASM="$REPO_ROOT/packages/contracts/target/wasm32v1-none/release/meridian_blend_adapter.wasm"
if [ ! -f "$SECONDARY_ADAPTER_WASM" ]; then
  echo "ERROR: blend-adapter WASM missing: $SECONDARY_ADAPTER_WASM" >&2
  exit 1
fi

if ! run_stellar stellar contract upload \
  "${STELLAR_NETWORK_FLAGS[@]}" \
  --source "$DEPLOYER_SECRET" \
  --wasm "$SECONDARY_ADAPTER_WASM"; then
  echo "ERROR: blend-adapter WASM upload failed." >&2
  printf '%s\n' "$LAST_INVOKE_OUTPUT" >&2
  exit 1
fi
SECONDARY_ADAPTER_HASH=$(hash64_from_invoke)
if [ -z "$SECONDARY_ADAPTER_HASH" ]; then
  echo "ERROR: stellar CLI returned no WASM hash for the blend adapter." >&2
  printf '%s\n' "$LAST_INVOKE_OUTPUT" >&2
  exit 1
fi

# Precompute the vault address exactly as the stack library does, so the
# secondary adapter can be wired to it before the vault exists. Reuse the
# stack's own salt pipeline: a fixed random salt for this run.
VAULT_SALT=$(openssl rand -hex 32)
SECONDARY_ADAPTER_SALT=$(openssl rand -hex 32)
VAULT_ID=$(stellar contract id wasm "${STELLAR_NETWORK_FLAGS[@]}" \
  --source-account "$ADMIN_ADDRESS" --salt "$VAULT_SALT")

if ! run_stellar stellar contract deploy \
  "${STELLAR_NETWORK_FLAGS[@]}" \
  --source "$DEPLOYER_SECRET" \
  --wasm-hash "$SECONDARY_ADAPTER_HASH" \
  --salt "$SECONDARY_ADAPTER_SALT" \
  -- --vault "$VAULT_ID" --pool "$SECONDARY_POOL_ID" --usdc "$USDC_ID"; then
  echo "ERROR: failed to deploy the secondary adapter." >&2
  printf '%s\n' "$LAST_INVOKE_OUTPUT" >&2
  exit 1
fi
SECONDARY_ADAPTER_ID=$(contract_id_from_invoke)
if [ -z "$SECONDARY_ADAPTER_ID" ]; then
  echo "ERROR: stellar CLI returned no contract id for the secondary adapter." >&2
  printf '%s\n' "$LAST_INVOKE_OUTPUT" >&2
  exit 1
fi
echo "Secondary adapter: $SECONDARY_ADAPTER_ID"

# ---------------------------------------------------------------------------
# Vault stack via the shared library (sourced in this shell so
# STELLAR_NETWORK_FLAGS as an array survives)
# ---------------------------------------------------------------------------

echo ""
echo "=== Running deploy_vault_stack ==="

export MANIFEST_OUT
export DEPLOYMENT_NETWORK=localnet
export DEPLOYER="$DEPLOYER_SECRET"
export DEPLOYER_ADDRESS
export ADMIN_ADDRESS
export ADMIN_KEY="$ADMIN_SECRET"
export TREASURY_ADDRESS="$ADMIN_ADDRESS"
export USDC_ID
export BLEND_POOL_ID
export VAULT_SALT
# shellcheck source=scripts/lib/deploy-vault-stack.sh
source "$REPO_ROOT/scripts/lib/deploy-vault-stack.sh"
deploy_vault_stack

# ---------------------------------------------------------------------------
# Smoke test
# ---------------------------------------------------------------------------

echo ""
echo "=== Running localnet smoke test ==="

MANIFEST_OUT="$MANIFEST_OUT" \
RPC_URL="$RPC_URL" \
NETWORK_PASS="$NETWORK_PASS" \
TARGET_ADAPTER_ID="$SECONDARY_ADAPTER_ID" \
  "$REPO_ROOT/node_modules/.bin/tsx" "$REPO_ROOT/scripts/localnet-smoke.ts"

echo ""
echo "=== Rehearsal complete ==="
