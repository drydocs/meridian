#!/usr/bin/env bash
set -euo pipefail

# Deploy a fresh BlendAdapter or DefindexAdapter for an already-live coordinator
# vault, verify its on-chain wiring (get_vault, get_usdc, get_pool), and record
# the new adapter in packages/shared/deployed-contracts.json.
#
# Usage:
#   ADAPTER=blend VAULT_ID=<live vault> DEPLOYER=<key> [NETWORK=testnet|mainnet] bash scripts/redeploy-adapter.sh
#   ADAPTER=defindex DEFINDEX_VAULT_ID=<defindex vault> VAULT_ID=<live vault> DEPLOYER=<key> [NETWORK=testnet|mainnet] bash scripts/redeploy-adapter.sh

ADAPTER="${ADAPTER:-}"
if [ "$ADAPTER" != "blend" ] && [ "$ADAPTER" != "defindex" ]; then
  echo "ERROR: ADAPTER must be 'blend' or 'defindex' (got '${ADAPTER:-<unset>}')." >&2
  exit 1
fi

NETWORK="${NETWORK:-testnet}"
if [ "$NETWORK" != "testnet" ] && [ "$NETWORK" != "mainnet" ]; then
  echo "ERROR: NETWORK must be 'testnet' or 'mainnet' (got '$NETWORK')." >&2
  exit 1
fi

if [ "$NETWORK" = "mainnet" ] && ((BASH_VERSINFO[0] < 4)); then
  echo "ERROR: mainnet adapter deploys require bash 4 or newer (found $BASH_VERSION)." >&2
  exit 1
fi

: "${DEPLOYER:?DEPLOYER env var required (Stellar secret key)}"
: "${VAULT_ID:?VAULT_ID env var required (the live vault this adapter serves)}"

if [ "$NETWORK" = "mainnet" ]; then
  USDC_ID="${USDC_ID:-CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75}"
  declare -A ALLOWED_BLEND_POOL_IDS=(
    ["CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD"]="Blend mainnet USDC pool (Fixed V2)"
  )
  # Add verified mainnet DeFindex vault addresses here before running a mainnet
  # DeFindex adapter deploy, mirroring ALLOWED_BLEND_POOL_IDS in deploy-mainnet.sh.
  declare -A ALLOWED_DEFINDEX_VAULT_IDS=()
else
  USDC_ID="${USDC_ID:-CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU}"
fi

if [ "$ADAPTER" = "blend" ]; then
  if [ "$NETWORK" = "mainnet" ]; then
    BLEND_POOL_ID="${BLEND_POOL_ID:-CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD}"
    if [ -z "${ALLOWED_BLEND_POOL_IDS[$BLEND_POOL_ID]:-}" ]; then
      echo "ERROR: BLEND_POOL_ID=$BLEND_POOL_ID is not in the mainnet allow-list." >&2
      for id in "${!ALLOWED_BLEND_POOL_IDS[@]}"; do
        echo "  $id (${ALLOWED_BLEND_POOL_IDS[$id]})" >&2
      done
      exit 1
    fi
  else
    BLEND_POOL_ID="${BLEND_POOL_ID:-CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF}"
  fi
  TARGET_POOL_ID="$BLEND_POOL_ID"
  TARGET_POOL_LABEL="BLEND_POOL_ID"
  WASM_ADAPTER="target/wasm32v1-none/release/meridian_blend_adapter.wasm"
else
  : "${DEFINDEX_VAULT_ID:?DEFINDEX_VAULT_ID env var required when ADAPTER=defindex}"
  if [ "$NETWORK" = "mainnet" ]; then
    if [ -z "${ALLOWED_DEFINDEX_VAULT_IDS[$DEFINDEX_VAULT_ID]:-}" ]; then
      echo "ERROR: DEFINDEX_VAULT_ID=$DEFINDEX_VAULT_ID is not in the mainnet allow-list." >&2
      if [ "${#ALLOWED_DEFINDEX_VAULT_IDS[@]}" -eq 0 ]; then
        echo "The allow-list is currently empty: add the verified mainnet DeFindex vault address to ALLOWED_DEFINDEX_VAULT_IDS in scripts/redeploy-adapter.sh first." >&2
      else
        echo "Allowed:" >&2
        for id in "${!ALLOWED_DEFINDEX_VAULT_IDS[@]}"; do
          echo "  $id (${ALLOWED_DEFINDEX_VAULT_IDS[$id]})" >&2
        done
      fi
      exit 1
    fi
  fi
  TARGET_POOL_ID="$DEFINDEX_VAULT_ID"
  TARGET_POOL_LABEL="DEFINDEX_VAULT_ID"
  WASM_ADAPTER="target/wasm32v1-none/release/meridian_defindex_adapter.wasm"
fi

if [ "$NETWORK" = "mainnet" ]; then
  echo "About to build and deploy a new $ADAPTER adapter to MAINNET with:"
  echo "  VAULT_ID:           $VAULT_ID"
  echo "  $TARGET_POOL_LABEL: $TARGET_POOL_ID"
  echo "  USDC_ID:            $USDC_ID"
  echo ""
  echo "This submits real transactions against real funds and cannot be undone:"
  echo "adapters have no in-place upgrade path."
  echo ""
  CONFIRMATION=""
  read -r -p "Type MAINNET to confirm and proceed: " CONFIRMATION || true
  if [ "$CONFIRMATION" != "MAINNET" ]; then
    echo "Confirmation not given. Aborting without submitting anything." >&2
    exit 1
  fi
fi

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REPRODUCIBLE_MANIFEST="${REPRODUCIBLE_BUILD_MANIFEST:-$REPO_ROOT/packages/contracts/target/reproducible-build.json}"

cd "$REPO_ROOT/packages/contracts"
if [ -z "${SKIP_BUILD:-}" ]; then
  echo "Building $ADAPTER-adapter for $NETWORK (twice, verifying reproducibility)..."
  "$REPO_ROOT/node_modules/.bin/tsx" "$REPO_ROOT/scripts/verify-reproducible-build.ts" \
    --build --manifest "$REPRODUCIBLE_MANIFEST"
else
  echo "Skipping build (SKIP_BUILD set); verifying WASM against $REPRODUCIBLE_MANIFEST..."
  "$REPO_ROOT/node_modules/.bin/tsx" "$REPO_ROOT/scripts/verify-reproducible-build.ts" \
    --no-build --manifest "$REPRODUCIBLE_MANIFEST"
fi

echo "Uploading $ADAPTER-adapter WASM..."
ADAPTER_HASH=$(stellar contract upload \
  --network "$NETWORK" \
  --source "$DEPLOYER" \
  --wasm "$WASM_ADAPTER")
echo "$ADAPTER-adapter WASM hash: $ADAPTER_HASH"

ADAPTER_SALT="${ADAPTER_SALT:-$(openssl rand -hex 32)}"
echo "ADAPTER_SALT: $ADAPTER_SALT"

deploy_adapter() {
  local stderr_file
  local output
  local contract_id
  local transaction_hash
  stderr_file=$(mktemp)
  if ! output=$(stellar contract deploy \
    --network "$NETWORK" \
    --source "$DEPLOYER" \
    --wasm-hash "$ADAPTER_HASH" \
    --salt "$ADAPTER_SALT" \
    -- "$@" 2>"$stderr_file"); then
    cat "$stderr_file" >&2
    rm -f "$stderr_file"
    return 1
  fi

  cat "$stderr_file" >&2
  contract_id=$(printf '%s\n' "$output" | sed -nE '/^C[A-Z2-7]{55}$/p' | tail -n 1)
  transaction_hash=$(
    {
      printf '%s\n' "$output"
      cat "$stderr_file"
    } | sed -nE 's#.*\/tx\/([0-9a-fA-F]{64}).*#\1#p' | tail -n 1 | tr '[:upper:]' '[:lower:]'
  )
  rm -f "$stderr_file"
  if [ -z "$contract_id" ] || [ -z "$transaction_hash" ]; then
    echo "ERROR: stellar-cli did not return a contract ID and deployment transaction hash." >&2
    return 1
  fi
  printf '%s|%s\n' "$contract_id" "$transaction_hash"
}

echo "Deploying new $ADAPTER adapter (vault=$VAULT_ID, $TARGET_POOL_LABEL=$TARGET_POOL_ID, usdc=$USDC_ID)..."
if [ "$ADAPTER" = "blend" ]; then
  DEPLOY_RESULT=$(deploy_adapter --vault "$VAULT_ID" --pool "$BLEND_POOL_ID" --usdc "$USDC_ID")
else
  DEPLOY_RESULT=$(deploy_adapter --vault "$VAULT_ID" --defindex-vault "$DEFINDEX_VAULT_ID" --usdc "$USDC_ID")
fi
IFS='|' read -r ADAPTER_ID ADAPTER_TX <<< "$DEPLOY_RESULT"
echo "new $ADAPTER adapter contract ID: $ADAPTER_ID"
echo "deployment transaction: $ADAPTER_TX"

echo "Verifying deployed adapter wiring (get_vault, get_usdc, get_pool)..."
ACTUAL_VAULT=$(stellar contract invoke --network "$NETWORK" --source "$DEPLOYER" --id "$ADAPTER_ID" -- get_vault 2>&1 | tr -d '[:space:]"\r')
ACTUAL_USDC=$(stellar contract invoke --network "$NETWORK" --source "$DEPLOYER" --id "$ADAPTER_ID" -- get_usdc 2>&1 | tr -d '[:space:]"\r')
ACTUAL_POOL=$(stellar contract invoke --network "$NETWORK" --source "$DEPLOYER" --id "$ADAPTER_ID" -- get_pool 2>&1 | tr -d '[:space:]"\r')

if [[ "$ACTUAL_VAULT" != *"$VAULT_ID"* ]]; then
  echo "ERROR: adapter get_vault mismatch: expected $VAULT_ID, got $ACTUAL_VAULT." >&2
  exit 1
fi
if [[ "$ACTUAL_USDC" != *"$USDC_ID"* ]]; then
  echo "ERROR: adapter get_usdc mismatch: expected $USDC_ID, got $ACTUAL_USDC." >&2
  exit 1
fi
if [[ "$ACTUAL_POOL" != *"$TARGET_POOL_ID"* ]]; then
  echo "ERROR: adapter get_pool mismatch: expected $TARGET_POOL_ID, got $ACTUAL_POOL." >&2
  exit 1
fi
echo "Verified on-chain adapter wiring: vault=$VAULT_ID, usdc=$USDC_ID, pool=$TARGET_POOL_ID"

echo "Recording $ADAPTER adapter in packages/shared/deployed-contracts.json..."
if [ "$ADAPTER" = "blend" ]; then
  "$REPO_ROOT/node_modules/.bin/tsx" "$REPO_ROOT/scripts/write-deployment-manifest.ts" \
    --network "$NETWORK" \
    --record-adapter \
    --vault-address "$VAULT_ID" \
    --usdc "$USDC_ID" \
    --blend-address "$ADAPTER_ID" \
    --blend-hash "$ADAPTER_HASH" \
    --blend-salt "$ADAPTER_SALT" \
    --blend-tx "$ADAPTER_TX" \
    --blend-pool "$BLEND_POOL_ID"
else
  "$REPO_ROOT/node_modules/.bin/tsx" "$REPO_ROOT/scripts/write-deployment-manifest.ts" \
    --network "$NETWORK" \
    --record-adapter \
    --vault-address "$VAULT_ID" \
    --usdc "$USDC_ID" \
    --defindex-address "$ADAPTER_ID" \
    --defindex-hash "$ADAPTER_HASH" \
    --defindex-salt "$ADAPTER_SALT" \
    --defindex-tx "$ADAPTER_TX" \
    --defindex-vault "$DEFINDEX_VAULT_ID"
fi

echo ""
echo "New $ADAPTER adapter deployed and recorded at: $ADAPTER_ID"
echo "It is NOT yet live. The vault ($VAULT_ID) still points at its old adapter."
echo ""
echo "If the vault has depositors, run migrate_adapter (requires vault admin):"
echo ""
echo "  stellar contract invoke \\"
echo "    --network $NETWORK \\"
echo "    --source \$DEPLOYER \\"
echo "    --id $VAULT_ID \\"
echo "    -- migrate_adapter --new-adapter $ADAPTER_ID --max-slippage-bps 100"
echo ""
echo "If it has no depositors yet (get_total_shares == 0), run set_adapter:"
echo ""
echo "  stellar contract invoke \\"
echo "    --network $NETWORK \\"
echo "    --source \$DEPLOYER \\"
echo "    --id $VAULT_ID \\"
echo "    -- set_adapter --new-adapter $ADAPTER_ID"
echo ""
echo "After the cutover transaction succeeds, update expectedState.activeAdapter"
echo "and adapterHistory in the deployment manifest:"
echo ""
echo "  pnpm write:deployment-manifest -- \\"
echo "    --network $NETWORK \\"
echo "    --set-active-adapter $ADAPTER_ID \\"
echo "    --ledger <cutover-ledger> \\"
echo "    --tx <cutover-tx-hash>"
echo ""
echo "Then verify live state against the manifest:"
echo ""
echo "  pnpm verify:contracts --live"
