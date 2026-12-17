# Shared vault + BlendAdapter + share token deployment orchestration for
# scripts/deploy-testnet.sh and scripts/deploy-mainnet.sh (#717).
#
# Extracted because the constructor-argument wiring below has changed three
# times already for front-running fixes (#505, #550, #551): keeping two
# independent copies of it risked the mainnet script silently deploying with
# stale wiring, or failing mid-sequence with blend-adapter/share-token already
# permanently wired to the wrong vault address, the next time either
# contract's constructor changes and only one copy gets updated.
#
# Sourced, not executed directly. The caller must set these before sourcing:
#
#   STELLAR_NETWORK_FLAGS  Array of stellar-cli network flags, e.g.
#                          (--network testnet) or
#                          (--rpc-url "$RPC_URL" --network-passphrase "$NETWORK_PASSPHRASE").
#   DEPLOYMENT_NETWORK     Manifest network key: testnet or mainnet.
#   ASSET                  Optional. Underlying asset code: USDC or EURC
#                          (default: USDC). Determines the share token name
#                          and symbol (Meridian USDC / mUSDC, or Meridian EURC /
#                          mEURC) and the manifest vault key.
#   DEPLOYER               Stellar secret key/alias that funds and signs the
#                          blend-adapter/share-token deploys.
#   ADMIN_ADDRESS          Vault admin public key (G...).
#   ADMIN_KEY              Signing key for ADMIN_ADDRESS, or "" if
#                          unavailable. When empty, deploy_vault_stack still
#                          deploys blend-adapter/share-token (wired to the
#                          vault's precomputed address) but leaves the vault
#                          itself undeployed and prints the command for ADMIN's
#                          holder to run themselves, matching
#                          deploy-testnet.sh's original fallback behavior.
#                          deploy-mainnet.sh hard-requires ADMIN_KEY to be
#                          set before it ever sources this file, so that
#                          fallback is dead code there, not a mainnet-unsafe
#                          convenience reintroduced through the back door.
#   TREASURY_ADDRESS       Dedicated address that receives performance-fee
#                          shares. Constructor-fixed for this deployment.
#   ASSET_ID               Underlying asset contract address to wire the
#                          adapter and vault to. (Deprecated alias: USDC_ID,
#                          read when ASSET_ID is unset.)
#   BLEND_POOL_ID          Blend pool contract address to wire the adapter to.
#   VAULT_SALT             Optional. Reuse the salt printed by a previous
#                          failed run to resume at the same reserved vault
#                          address instead of stranding its already-deployed
#                          blend-adapter/share-token. Leave unset for a fresh
#                          deploy: a random salt is generated and printed.
#   SKIP_BUILD             Optional. Set (to any value) to skip the double
#                          build and use the WASM already present in
#                          packages/contracts/target/wasm32v1-none/release
#                          as-is. For deploying a build already verified
#                          elsewhere (e.g. downloaded from a genuine Linux CI
#                          build) without rebuilding over it locally. Still
#                          requires REPRODUCIBLE_BUILD_MANIFEST (default
#                          packages/contracts/target/reproducible-build.json)
#                          recording the SHA-256 of every artifact; every WASM
#                          is checked against it and anything absent or
#                          mismatched is refused. Without SKIP_BUILD, the WASM
#                          is built twice in clean directories and only staged
#                          for upload after both builds match (#1421).
#   DRY_RUN                Optional. Set to 1 to validate inputs, check the
#                          Blend pool reserve list, and print the deploy
#                          commands without building, uploading, deploying, or
#                          updating the manifest.
#
# After sourcing, call deploy_vault_stack. It sets VAULT_ID, BLEND_ADAPTER_ID,
# MUSDC_ID, and VAULT_INITIALIZED (1 if the vault itself was deployed this
# run, 0 if the ADMIN_KEY-empty fallback above was taken) as globals. A
# completed deployment also updates packages/shared/deployed-contracts.json.

upload() {
  stellar contract upload "${STELLAR_NETWORK_FLAGS[@]}" --source "$DEPLOYER" --wasm "$1"
}
# The second argument is a salt (pass "" for none, letting the CLI pick one),
# used by the vault deploy below to land at a precomputed address. The third
# is the signing/source identity: DEPLOYER for blend-adapter/share-token, which
# need no human auth, or ADMIN_KEY for the vault, whose constructor requires
# ADMIN's own auth. Any arguments after `--` are forwarded to
# `stellar contract deploy` as constructor arguments:
# `deploy "$hash" "" "$DEPLOYER" -- --a 1`.
deploy() {
  local hash="$1"
  local salt="$2"
  local source="$3"
  local stderr_file
  local output
  local contract_id
  local transaction_hash
  shift 3
  stderr_file=$(mktemp)
  if [ -n "$salt" ]; then
    if ! output=$(stellar contract deploy "${STELLAR_NETWORK_FLAGS[@]}" --source "$source" --wasm-hash "$hash" --salt "$salt" "$@" 2>"$stderr_file"); then
      cat "$stderr_file" >&2
      rm -f "$stderr_file"
      return 1
    fi
  else
    if ! output=$(stellar contract deploy "${STELLAR_NETWORK_FLAGS[@]}" --source "$source" --wasm-hash "$hash" "$@" 2>"$stderr_file"); then
      cat "$stderr_file" >&2
      rm -f "$stderr_file"
      return 1
    fi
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

deploy_vault_stack() {
  local repo_root
  repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
  : "${DEPLOYMENT_NETWORK:?DEPLOYMENT_NETWORK must be testnet or mainnet}"
  if [ "$DEPLOYMENT_NETWORK" != "testnet" ] && [ "$DEPLOYMENT_NETWORK" != "mainnet" ]; then
    echo "ERROR: DEPLOYMENT_NETWORK must be testnet or mainnet." >&2
    return 1
  fi

  ASSET="${ASSET:-USDC}"
  local share_name
  local share_symbol
  local asset_lower
  case "$ASSET" in
    USDC)
      share_name="Meridian USDC"
      share_symbol="mUSDC"
      asset_lower="usdc"
      ;;
    EURC)
      share_name="Meridian EURC"
      share_symbol="mEURC"
      asset_lower="eurc"
      ;;
    *)
      echo "ERROR: ASSET must be USDC or EURC (got: $ASSET)." >&2
      return 1
      ;;
  esac

  if [ -z "${ASSET_ID:-}" ] && [ -n "${USDC_ID:-}" ]; then
    ASSET_ID="$USDC_ID"
  fi
  : "${ASSET_ID:?ASSET_ID (or deprecated USDC_ID) must be set}"

  local expected_stellar_cli_version
  expected_stellar_cli_version=$(node -e '
    const fs = require("node:fs");
    const manifest = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    process.stdout.write(manifest.toolchain.stellarCli);
  ' "$repo_root/packages/shared/deployed-contracts.json")
  local stellar_version_output
  if ! stellar_version_output=$(stellar --version 2>&1); then
    echo "ERROR: unable to read the installed Stellar CLI version." >&2
    printf '%s\n' "$stellar_version_output" >&2
    return 1
  fi
  local actual_stellar_cli_version
  actual_stellar_cli_version=$(printf '%s\n' "$stellar_version_output" | sed -nE 's/^[^0-9]*([0-9]+\.[0-9]+\.[0-9]+).*/\1/p')
  if [ "$actual_stellar_cli_version" != "$expected_stellar_cli_version" ]; then
    echo "ERROR: deployment manifest requires Stellar CLI $expected_stellar_cli_version, but found: $stellar_version_output" >&2
    return 1
  fi

  if [ -z "${DRY_RUN:-}" ] && [ -n "$(git -C "$repo_root" status --porcelain --untracked-files=all -- packages/contracts)" ]; then
    echo "ERROR: packages/contracts has uncommitted changes; commit them before deployment." >&2
    return 1
  fi

  local vault_salt="${VAULT_SALT:-$(openssl rand -hex 32)}"
  local blend_adapter_salt="${BLEND_ADAPTER_SALT:-$(openssl rand -hex 32)}"
  local musdc_salt="${MUSDC_SALT:-$(openssl rand -hex 32)}"
  VAULT_ID=$(stellar contract id wasm "${STELLAR_NETWORK_FLAGS[@]}" --source-account "$ADMIN_ADDRESS" --salt "$vault_salt")
  BLEND_ADAPTER_ID=$(stellar contract id wasm "${STELLAR_NETWORK_FLAGS[@]}" --source-account "$DEPLOYER_ADDRESS" --salt "$blend_adapter_salt")
  MUSDC_ID=$(stellar contract id wasm "${STELLAR_NETWORK_FLAGS[@]}" --source-account "$DEPLOYER_ADDRESS" --salt "$musdc_salt")

  local zero_account="GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF"
  local address
  for address in "$ADMIN_ADDRESS" "$ASSET_ID" "$TREASURY_ADDRESS" "$BLEND_POOL_ID"; do
    if [[ ! "$address" =~ ^[GC][A-Z2-7]{55}$ ]] || [ "$address" = "$zero_account" ]; then
      echo "ERROR: invalid or zero deployment address: $address" >&2
      return 1
    fi
  done
  if [ "$ADMIN_ADDRESS" = "$VAULT_ID" ] || [ "$ASSET_ID" = "$VAULT_ID" ] ||
    [ "$TREASURY_ADDRESS" = "$VAULT_ID" ] || [ "$BLEND_ADAPTER_ID" = "$VAULT_ID" ] ||
    [ "$MUSDC_ID" = "$VAULT_ID" ]; then
    echo "ERROR: admin, $ASSET, $share_symbol, adapter, and treasury must not alias the vault address ($VAULT_ID)." >&2
    return 1
  fi

  # Verify the target Blend pool actually lists the asset as a reserve before
  # building or deploying any contract.
  local reserve_list
  if ! reserve_list=$(stellar contract invoke "${STELLAR_NETWORK_FLAGS[@]}" --source "$DEPLOYER" \
    --id "$BLEND_POOL_ID" -- get_reserve_list 2>&1); then
    echo "ERROR: unable to read reserve list for Blend pool $BLEND_POOL_ID (checking $ASSET $ASSET_ID): $reserve_list" >&2
    return 1
  fi
  if [[ "$reserve_list" != *"$ASSET_ID"* ]]; then
    echo "ERROR: Blend pool $BLEND_POOL_ID does not include $ASSET ($ASSET_ID) in its reserve list: $reserve_list" >&2
    return 1
  fi

  if [ -n "${DRY_RUN:-}" ]; then
    echo "DRY_RUN: asset=$ASSET asset_id=$ASSET_ID share_name=\"$share_name\" share_symbol=$share_symbol"
    echo "DRY_RUN: stellar contract deploy ${STELLAR_NETWORK_FLAGS[*]} --source $DEPLOYER --wasm-hash <blend_adapter_hash> --salt $blend_adapter_salt -- --vault $VAULT_ID --pool $BLEND_POOL_ID --usdc $ASSET_ID"
    echo "DRY_RUN: stellar contract deploy ${STELLAR_NETWORK_FLAGS[*]} --source $DEPLOYER --wasm-hash <share_token_hash> --salt $musdc_salt -- --admin $VAULT_ID --decimals 7 --name \"$share_name\" --symbol $share_symbol"
    if [ -n "$ADMIN_KEY" ]; then
      echo "DRY_RUN: stellar contract deploy ${STELLAR_NETWORK_FLAGS[*]} --source $ADMIN_KEY --wasm-hash <vault_hash> --salt $vault_salt -- --admin $ADMIN_ADDRESS --usdc $ASSET_ID --musdc $MUSDC_ID --adapter $BLEND_ADAPTER_ID --treasury $TREASURY_ADDRESS"
      VAULT_INITIALIZED=1
    else
      VAULT_INITIALIZED=0
    fi
    return 0
  fi

  cd "$repo_root/packages/contracts"
  # #1421: a normal run builds every contract twice in clean target
  # directories, refuses to continue unless both builds are byte-identical, and
  # stages the verified artifacts for upload. SKIP_BUILD keeps a caller's
  # externally verified WASM untouched, but still verifies it against the hash
  # manifest that must have been published alongside it; an artifact that is
  # missing from the manifest, or whose hash differs, is never uploaded.
  local reproducible_manifest="${REPRODUCIBLE_BUILD_MANIFEST:-$repo_root/packages/contracts/target/reproducible-build.json}"
  if [ -z "${SKIP_BUILD:-}" ]; then
    echo "Building contracts twice and verifying reproducible output..."
    "$repo_root/node_modules/.bin/tsx" "$repo_root/scripts/verify-reproducible-build.ts" \
      --build --manifest "$reproducible_manifest"
  else
    echo "Skipping build (SKIP_BUILD set); verifying WASM against $reproducible_manifest..."
    if [ ! -f "$reproducible_manifest" ]; then
      echo "ERROR: SKIP_BUILD requires the reproducible build manifest that was" >&2
      echo "published with the externally verified WASM. Set" >&2
      echo "REPRODUCIBLE_BUILD_MANIFEST to its path (default:" >&2
      echo "packages/contracts/target/reproducible-build.json); refusing to" >&2
      echo "upload artifacts that cannot be checked against a verified manifest." >&2
      return 1
    fi
    "$repo_root/node_modules/.bin/tsx" "$repo_root/scripts/verify-reproducible-build.ts" \
      --no-build --manifest "$reproducible_manifest"
  fi

  # `stellar contract build` targets wasm32v1-none, not wasm32-unknown-unknown.
  local wasm_dir="target/wasm32v1-none/release"
  local wasm_vault="$wasm_dir/meridian_vault.wasm"
  local wasm_blend_adapter="$wasm_dir/meridian_blend_adapter.wasm"
  local wasm_musdc_token="$wasm_dir/meridian_musdc_token.wasm"

  echo "Uploading vault WASM..."
  local vault_hash
  vault_hash=$(upload "$wasm_vault")
  echo "Uploading blend-adapter WASM..."
  local blend_adapter_hash
  blend_adapter_hash=$(upload "$wasm_blend_adapter")
  echo "Uploading $share_symbol token WASM..."
  local musdc_token_hash
  musdc_token_hash=$(upload "$wasm_musdc_token")

  # The vault takes admin/usdc/musdc/adapter/treasury as constructor arguments (#551,
  # same fix #505/#550 already applied to the adapters/share token), so its state
  # is set inside its own deploying transaction with no intervening ledger
  # for a front-run to land in. But blend-adapter and the share token's own
  # constructors need the vault's address, and the vault won't exist to
  # hand out an address until it is deployed. Soroban contract IDs are
  # deterministic from (network, source account, salt) alone, independent
  # of the wasm being deployed, so a random salt lets the vault's address
  # be computed up front, handed to blend-adapter/share token, and then the vault
  # is deployed to that exact same address with a matching --salt. The
  # source account used here must be ADMIN_ADDRESS, since it must match
  # whoever actually sources the vault's own deploy below.
  echo "VAULT_SALT (save this: re-run with VAULT_SALT=$vault_salt to resume at the same address if this run fails partway): $vault_salt"
  echo "BLEND_ADAPTER_SALT: $blend_adapter_salt"
  echo "MUSDC_SALT: $musdc_salt"
  echo "Reserved vault contract ID: $VAULT_ID"

  # The adapter's vault/pool/asset wiring is passed as constructor arguments,
  # so it is set inside this same CreateContract operation. There is
  # deliberately no separate initialize() step: that gap was front-runnable
  # (#505).
  echo "Deploying blend-adapter (vault=$VAULT_ID, pool=$BLEND_POOL_ID, $asset_lower=$ASSET_ID)..."
  local blend_adapter_result
  local blend_adapter_tx
  blend_adapter_result=$(deploy "$blend_adapter_hash" "$blend_adapter_salt" "$DEPLOYER" \
    -- --vault "$VAULT_ID" --pool "$BLEND_POOL_ID" --usdc "$ASSET_ID") || return 1
  IFS='|' read -r BLEND_ADAPTER_ID blend_adapter_tx <<< "$blend_adapter_result"
  echo "blend-adapter contract ID: $BLEND_ADAPTER_ID"

  # The share token (#578) is a custom SEP-41 token, not a Stellar Asset Contract:
  # it carries a transfer callback into the vault so cost basis and entry time
  # split correctly between sender and receiver on a transfer, which a bare
  # SAC has no hook to support. Its admin ($VAULT_ID) is passed as a
  # constructor argument for the same reason as blend-adapter's own wiring
  # above: initialize() has no identity to authorize against yet, so a
  # deploy-then-initialize gap would be front-runnable the same way #505's
  # adapter gap was.
  echo "Deploying $share_symbol token (admin=$VAULT_ID)..."
  local musdc_result
  local musdc_tx
  musdc_result=$(deploy "$musdc_token_hash" "$musdc_salt" "$DEPLOYER" \
    -- --admin "$VAULT_ID" --decimals 7 --name "$share_name" --symbol "$share_symbol") || return 1
  IFS='|' read -r MUSDC_ID musdc_tx <<< "$musdc_result"
  echo "$share_symbol contract ID: $MUSDC_ID"

  # Read back the deployed wiring before submitting the vault transaction.
  # This prevents a fee-spending mismatch from reaching the vault deploy.
  local adapter_asset
  local adapter_vault
  local musdc_admin
  if ! adapter_asset=$(stellar contract invoke "${STELLAR_NETWORK_FLAGS[@]}" --source "$DEPLOYER" \
    --id "$BLEND_ADAPTER_ID" -- get_usdc 2>&1 | tr -d '[:space:]"\r'); then
    echo "ERROR: unable to read the deployed adapter $ASSET binding." >&2
    return 1
  fi
  if ! adapter_vault=$(stellar contract invoke "${STELLAR_NETWORK_FLAGS[@]}" --source "$DEPLOYER" \
    --id "$BLEND_ADAPTER_ID" -- get_vault 2>&1 | tr -d '[:space:]"\r'); then
    echo "ERROR: unable to read the deployed adapter vault binding." >&2
    return 1
  fi
  if ! musdc_admin=$(stellar contract invoke "${STELLAR_NETWORK_FLAGS[@]}" --source "$DEPLOYER" \
    --id "$MUSDC_ID" -- admin 2>&1 | tr -d '[:space:]"\r'); then
    echo "ERROR: unable to read the deployed $share_symbol admin." >&2
    return 1
  fi
  if [[ "$adapter_asset" != *"$ASSET_ID"* ]]; then
    echo "ERROR: adapter $ASSET binding mismatch: expected $ASSET_ID, got $adapter_asset." >&2
    return 1
  fi
  if [[ "$adapter_vault" != *"$VAULT_ID"* ]]; then
    echo "ERROR: adapter vault binding mismatch: expected $VAULT_ID, got $adapter_vault." >&2
    return 1
  fi
  if [[ "$musdc_admin" != *"$VAULT_ID"* ]]; then
    echo "ERROR: $share_symbol admin mismatch: expected $VAULT_ID, got $musdc_admin." >&2
    return 1
  fi

  # Deploying with the same salt used to reserve VAULT_ID above lands the
  # vault at that exact address. Its constructor sets
  # admin/usdc/musdc/adapter/treasury in this same transaction and requires
  # admin.require_auth(), which Soroban only honors here for the
  # transaction's own source account, so this must be sourced by ADMIN_KEY,
  # not DEPLOYER.
  VAULT_INITIALIZED=0
  if [ -n "$ADMIN_KEY" ]; then
    echo "Deploying vault (admin=$ADMIN_ADDRESS, treasury=$TREASURY_ADDRESS, $asset_lower=$ASSET_ID, musdc=$MUSDC_ID, adapter=$BLEND_ADAPTER_ID)..."
    local actual_vault_id
    local vault_result
    local vault_tx
    vault_result=$(deploy "$vault_hash" "$vault_salt" "$ADMIN_KEY" \
      -- --admin "$ADMIN_ADDRESS" --usdc "$ASSET_ID" --musdc "$MUSDC_ID" --adapter "$BLEND_ADAPTER_ID" --treasury "$TREASURY_ADDRESS") || return 1
    IFS='|' read -r actual_vault_id vault_tx <<< "$vault_result"

    # blend-adapter and share token above were already deployed with VAULT_ID
    # baked permanently into their constructor state, and neither has an
    # in-place upgrade path. This should never fail (the same source
    # account and salt computed VAULT_ID and are used again here), but if
    # it ever did, silently trusting the precomputed address instead of
    # checking would leave both permanently wired to a vault address that
    # isn't the one actually deployed.
    if [ "$actual_vault_id" != "$VAULT_ID" ]; then
      echo "ERROR: vault deployed to $actual_vault_id, but blend-adapter and $share_symbol" >&2
      echo "were already wired to the precomputed address $VAULT_ID." >&2
      exit 1
    fi
    echo "vault contract ID: $VAULT_ID"
    VAULT_INITIALIZED=1

    "$repo_root/node_modules/.bin/tsx" "$repo_root/scripts/write-deployment-manifest.ts" \
      --network "$DEPLOYMENT_NETWORK" --asset "$ASSET" \
      --vault-address "$VAULT_ID" --vault-hash "$vault_hash" --vault-salt "$vault_salt" --vault-tx "$vault_tx" \
      --blend-address "$BLEND_ADAPTER_ID" --blend-hash "$blend_adapter_hash" --blend-salt "$blend_adapter_salt" --blend-tx "$blend_adapter_tx" \
      --musdc-address "$MUSDC_ID" --musdc-hash "$musdc_token_hash" --musdc-salt "$musdc_salt" --musdc-tx "$musdc_tx" \
      --admin "$ADMIN_ADDRESS" --treasury "$TREASURY_ADDRESS" --asset-id "$ASSET_ID" --blend-pool "$BLEND_POOL_ID"
  else
    # ADMIN is separate from DEPLOYER and ADMIN_KEY was not supplied, so
    # this run has no key that can source the vault's deploy transaction
    # and satisfy its constructor's admin.require_auth(). Unlike the old
    # deploy-then-initialize() flow, there is no claimable window: the
    # vault simply does not exist on-chain yet. Run this command as the
    # ADMIN key holder to complete the deployment, using the exact salt
    # below.
    echo ""
    echo "blend-adapter and $share_symbol are deployed and wired to the vault's reserved"
    echo "address ($VAULT_ID), but the vault itself is NOT YET DEPLOYED."
    echo ""
    echo "ADMIN ($ADMIN_ADDRESS) is separate from DEPLOYER and ADMIN_KEY was not"
    echo "set, so this run has no key that can source the vault's deploy"
    echo "transaction. Run this as the ADMIN key holder, using this exact salt"
    echo "(a different salt lands at a different address than blend-adapter and"
    echo "$share_symbol are already wired to):"
    echo ""
    echo "  stellar contract deploy ${STELLAR_NETWORK_FLAGS[*]} --source <your-ADMIN-key-or-alias> \\"
    echo "    --wasm-hash $vault_hash --salt $vault_salt \\"
    echo "    -- --admin $ADMIN_ADDRESS --usdc $ASSET_ID --musdc $MUSDC_ID --adapter $BLEND_ADAPTER_ID --treasury $TREASURY_ADDRESS"
    echo ""
  fi
}
