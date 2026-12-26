#!/usr/bin/env bash
set -euo pipefail

# Shell test for scripts/lib/deploy-vault-stack.sh:
# 1. ASSET=EURC dry-run passes EURC contract id to vault constructor and
#    names the share token "Meridian EURC" with symbol "mEURC".
# 2. ASSET=USDC dry-run passes USDC contract id to vault constructor and
#    names the share token "Meridian USDC" with symbol "mUSDC".
# 3. A Blend pool whose reserve list lacks the asset aborts before any
#    contract is created, naming both the pool and the asset.

REPO_ROOT=$(cd "$(dirname "$0")/.." && pwd)
TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT

USDC_ADDR="CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU"
EURC_ADDR="CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ"
POOL_ADDR="CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF"
ADMIN_ADDR="GDZX7DOZMVEZJSWPDIZCTSCAKW4LBB3UGNWYAG5YTCBL4JPMUPAWWEUD"
TREASURY_ADDR="GDZX7DOZMVEZJSWPDIZCTSCAKW4LBB3UGNWYAG5YTCBL4JPMUPAWWEUD"
DEPLOYER_ADDR="GDZX7DOZMVEZJSWPDIZCTSCAKW4LBB3UGNWYAG5YTCBL4JPMUPAWWEUD"

# Create mock stellar CLI in TMP_DIR
cat > "$TMP_DIR/stellar" << 'EOF'
#!/usr/bin/env bash
if [ "${1:-}" = "--version" ]; then
  echo "stellar 28.0.0"
  exit 0
fi
if [ "${1:-}" = "contract" ] && [ "${2:-}" = "id" ] && [ "${3:-}" = "wasm" ]; then
  # Return deterministic valid C... addresses based on salt
  for arg in "$@"; do
    case "$arg" in
      1111*) echo "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"; exit 0 ;;
      2222*) echo "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"; exit 0 ;;
      3333*) echo "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC"; exit 0 ;;
    esac
  done
  echo "CDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD"
  exit 0
fi
if [ "${1:-}" = "contract" ] && [ "${2:-}" = "invoke" ]; then
  echo "${MOCK_RESERVE_LIST:-[]}"
  exit 0
fi
echo "Unexpected stellar invocation: $*" >&2
exit 1
EOF
chmod +x "$TMP_DIR/stellar"
export PATH="$TMP_DIR:$PATH"

run_case() {
  local asset="$1"
  local asset_id="$2"
  local reserve_list="$3"
  (
    export DEPLOYMENT_NETWORK="testnet"
    export ASSET="$asset"
    export ASSET_ID="$asset_id"
    export BLEND_POOL_ID="$POOL_ADDR"
    export DEPLOYER="test-deployer"
    export DEPLOYER_ADDRESS="$DEPLOYER_ADDR"
    export ADMIN_ADDRESS="$ADMIN_ADDR"
    export ADMIN_KEY="test-admin"
    export TREASURY_ADDRESS="$TREASURY_ADDR"
    export VAULT_SALT="1111111111111111111111111111111111111111111111111111111111111111"
    export BLEND_ADAPTER_SALT="2222222222222222222222222222222222222222222222222222222222222222"
    export MUSDC_SALT="3333333333333333333333333333333333333333333333333333333333333333"
    export STELLAR_NETWORK_FLAGS=(--network testnet)
    export DRY_RUN=1
    export MOCK_RESERVE_LIST="$reserve_list"
    # shellcheck source=lib/deploy-vault-stack.sh
    source "$REPO_ROOT/scripts/lib/deploy-vault-stack.sh"
    deploy_vault_stack
  )
}

echo "Test 1: ASSET=EURC dry-run..."
eurc_out=$(run_case "EURC" "$EURC_ADDR" "[\"$USDC_ADDR\",\"$EURC_ADDR\"]")
if [[ "$eurc_out" != *"--usdc $EURC_ADDR"* ]]; then
  echo "FAIL: EURC dry-run did not pass EURC contract ID to constructor" >&2
  echo "$eurc_out" >&2
  exit 1
fi
if [[ "$eurc_out" != *'--name "Meridian EURC" --symbol mEURC'* ]]; then
  echo "FAIL: EURC dry-run did not set Meridian EURC / mEURC" >&2
  echo "$eurc_out" >&2
  exit 1
fi
echo "  PASS"

echo "Test 2: ASSET=USDC dry-run..."
usdc_out=$(run_case "USDC" "$USDC_ADDR" "[\"$USDC_ADDR\"]")
if [[ "$usdc_out" != *"--usdc $USDC_ADDR"* ]]; then
  echo "FAIL: USDC dry-run did not pass USDC contract ID to constructor" >&2
  echo "$usdc_out" >&2
  exit 1
fi
if [[ "$usdc_out" != *'--name "Meridian USDC" --symbol mUSDC'* ]]; then
  echo "FAIL: USDC dry-run did not set Meridian USDC / mUSDC" >&2
  echo "$usdc_out" >&2
  exit 1
fi
echo "  PASS"

echo "Test 3: Pool reserve list missing asset aborts before contract creation..."
if err_out=$(run_case "EURC" "$EURC_ADDR" "[\"$USDC_ADDR\"]" 2>&1); then
  echo "FAIL: expected abort when pool reserve list lacks EURC" >&2
  exit 1
fi
if [[ "$err_out" != *"$POOL_ADDR"* ]] || [[ "$err_out" != *"EURC"* ]]; then
  echo "FAIL: abort message did not name pool and asset" >&2
  echo "$err_out" >&2
  exit 1
fi
if [[ "$err_out" == *"DRY_RUN:"* ]]; then
  echo "FAIL: deploy proceeded past reserve list check" >&2
  echo "$err_out" >&2
  exit 1
fi
echo "  PASS"

echo "All deploy-vault-stack.sh tests passed."
