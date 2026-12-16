#!/usr/bin/env bash
# shellcheck shell=bash
set -euo pipefail

# Localnet deploy rehearsal (#1621).
#
# Starts stellar/quickstart in --local mode, funds keys, deploys a test USDC
# SAC and the mock-blend-pool, runs the full deploy_vault_stack with localnet
# network flags, then runs scripts/localnet-smoke.ts to verify the deployment.
#
# Usage:
#   bash scripts/localnet-rehearsal.sh
#
# Environment variables (all optional — defaults are fine for CI):
#   STELLAR_IMAGE   Docker image for quickstart (default: stellar/quickstart:latest)
#   RPC_PORT        Local RPC port (default: 8000)
#   NETWORK_PASS    Network passphrase (default: Standalone Network ; February 2017)
#   RPC_URL         Override the RPC URL entirely
#   SKIP_BUILD      Set to skip the double-build step (useful when WASM is
#                   pre-built by the CI contracts job)

REPO_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

STELLAR_IMAGE="${STELLAR_IMAGE:-stellar/quickstart:latest}"
RPC_PORT="${RPC_PORT:-8000}"
NETWORK_PASS="${NETWORK_PASS:-Standalone Network ; February 2017}"
RPC_URL="${RPC_URL:-http://localhost:${RPC_PORT}/soroban/rpc}"
MANIFEST_OUT="${MANIFEST_OUT:-${REPO_ROOT}/packages/shared/deployed-contracts.localnet.json}"
CONTAINER_NAME="meridian-localnet-rehearsal-$$"

# ---------------------------------------------------------------------------
# Cleanup on exit
# ---------------------------------------------------------------------------

cleanup() {
  echo ""
  echo "--- Stopping localnet container ---"
  docker stop "$CONTAINER_NAME" 2>/dev/null || true
  docker rm  "$CONTAINER_NAME" 2>/dev/null || true
  # Remove the localnet manifest so it never gets committed.
  rm -f "$MANIFEST_OUT"
}
trap cleanup EXIT

# ---------------------------------------------------------------------------
# Start quickstart
# ---------------------------------------------------------------------------

echo "=== Starting stellar/quickstart ($STELLAR_IMAGE) ==="
docker run -d \
  --name "$CONTAINER_NAME" \
  -p "${RPC_PORT}:8000" \
  "$STELLAR_IMAGE" \
  --local \
  --enable-soroban-rpc

# Wait for the RPC endpoint to answer (up to 60 seconds).
echo "Waiting for localnet RPC..."
for i in $(seq 1 30); do
  if curl -sf "${RPC_URL}" -X POST \
       -H "Content-Type: application/json" \
       -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' \
       > /dev/null 2>&1; then
    echo "Localnet is up."
    break
  fi
  if [ "$i" -eq 30 ]; then
    echo "ERROR: localnet RPC did not become ready in time." >&2
    docker logs "$CONTAINER_NAME" >&2
    exit 1
  fi
  sleep 2
done

STELLAR_NETWORK_FLAGS=(--rpc-url "$RPC_URL" --network-passphrase "$NETWORK_PASS")

# ---------------------------------------------------------------------------
# Fund keys
# ---------------------------------------------------------------------------

echo ""
echo "=== Generating and funding keys ==="

DEPLOYER=$(stellar keys generate --no-fund --seed-phrase "deployer localnet rehearsal one two three four five six seven eight nine" 2>/dev/null || \
           stellar keys generate deployer-rehearsal --no-fund 2>/dev/null; \
           stellar keys address deployer-rehearsal 2>/dev/null || echo "")

# Generate fresh ephemeral keys if the alias approach fails.
DEPLOYER_SECRET=$(stellar keys generate --seed-phrase "deployer localnet rehearsal one two three four five six seven eight nine" --show-secret 2>/dev/null | tail -1 || \
                  openssl rand -hex 32 | head -c 56)
ADMIN_SECRET=$(openssl rand -hex 28 | head -c 56)

# Use friendbot to fund.
fund_key() {
  local pubkey="$1"
  curl -sf "${RPC_URL%/soroban/rpc}/friendbot?addr=${pubkey}" > /dev/null
}

DEPLOYER_ADDRESS=$(stellar keys address --secret-key "$DEPLOYER_SECRET" 2>/dev/null || \
  node -e "const { Keypair } = require('@stellar/stellar-sdk'); console.log(Keypair.fromSecret(process.argv[1]).publicKey())" "$DEPLOYER_SECRET")
ADMIN_ADDRESS=$(node -e "const { Keypair } = require('@stellar/stellar-sdk'); console.log(Keypair.fromSecret(process.argv[1]).publicKey())" "$ADMIN_SECRET")

echo "Funding deployer: $DEPLOYER_ADDRESS"
fund_key "$DEPLOYER_ADDRESS"
echo "Funding admin:    $ADMIN_ADDRESS"
fund_key "$ADMIN_ADDRESS"

# ---------------------------------------------------------------------------
# Deploy test USDC SAC
# ---------------------------------------------------------------------------

echo ""
echo "=== Deploying test USDC SAC ==="
USDC_ISSUER_SECRET=$(openssl rand -hex 28 | head -c 56)
USDC_ISSUER_ADDRESS=$(node -e "const { Keypair } = require('@stellar/stellar-sdk'); console.log(Keypair.fromSecret(process.argv[1]).publicKey())" "$USDC_ISSUER_SECRET")
fund_key "$USDC_ISSUER_ADDRESS"

USDC_ID=$(stellar contract asset deploy \
  "${STELLAR_NETWORK_FLAGS[@]}" \
  --source "$USDC_ISSUER_SECRET" \
  --asset "USDC:${USDC_ISSUER_ADDRESS}" 2>&1 | grep -E "^C[A-Z2-7]{55}$" | tail -1)

if [ -z "$USDC_ID" ]; then
  echo "ERROR: failed to deploy test USDC SAC." >&2
  exit 1
fi
echo "Test USDC: $USDC_ID"

# ---------------------------------------------------------------------------
# Build and deploy mock-blend-pool
# ---------------------------------------------------------------------------

echo ""
echo "=== Building and deploying mock-blend-pool ==="
cd "$REPO_ROOT/packages/contracts"
cargo build --release -p meridian-mock-blend-pool --target wasm32v1-none --locked 2>&1
MOCK_POOL_WASM="target/wasm32v1-none/release/meridian_mock_blend_pool.wasm"

MOCK_POOL_HASH=$(stellar contract upload \
  "${STELLAR_NETWORK_FLAGS[@]}" \
  --source "$DEPLOYER_SECRET" \
  --wasm "$MOCK_POOL_WASM" 2>&1 | grep -E "^[0-9a-f]{64}$" | tail -1)

BLEND_POOL_ID=$(stellar contract deploy \
  "${STELLAR_NETWORK_FLAGS[@]}" \
  --source "$DEPLOYER_SECRET" \
  --wasm-hash "$MOCK_POOL_HASH" 2>&1 | grep -E "^C[A-Z2-7]{55}$" | tail -1)

if [ -z "$BLEND_POOL_ID" ]; then
  echo "ERROR: failed to deploy mock-blend-pool." >&2
  exit 1
fi
echo "Mock Blend pool: $BLEND_POOL_ID"

stellar contract invoke \
  "${STELLAR_NETWORK_FLAGS[@]}" \
  --source "$DEPLOYER_SECRET" \
  --id "$BLEND_POOL_ID" \
  -- initialize

# ---------------------------------------------------------------------------
# Deploy vault stack via shared library
# ---------------------------------------------------------------------------

echo ""
echo "=== Running deploy_vault_stack ==="
cd "$REPO_ROOT"

MANIFEST_OUT="$MANIFEST_OUT" \
DEPLOYMENT_NETWORK="localnet" \
STELLAR_NETWORK_FLAGS=("${STELLAR_NETWORK_FLAGS[@]}") \
DEPLOYER="$DEPLOYER_SECRET" \
DEPLOYER_ADDRESS="$DEPLOYER_ADDRESS" \
ADMIN_ADDRESS="$ADMIN_ADDRESS" \
ADMIN_KEY="$ADMIN_SECRET" \
TREASURY_ADDRESS="$ADMIN_ADDRESS" \
USDC_ID="$USDC_ID" \
BLEND_POOL_ID="$BLEND_POOL_ID" \
SKIP_BUILD="${SKIP_BUILD:-}" \
bash -c '
  source scripts/lib/deploy-vault-stack.sh
  deploy_vault_stack
'

# ---------------------------------------------------------------------------
# Smoke test
# ---------------------------------------------------------------------------

echo ""
echo "=== Running localnet smoke test ==="
MANIFEST_OUT="$MANIFEST_OUT" \
RPC_URL="$RPC_URL" \
NETWORK_PASS="$NETWORK_PASS" \
node --loader ts-node/esm scripts/localnet-smoke.ts

echo ""
echo "=== Rehearsal complete ==="
