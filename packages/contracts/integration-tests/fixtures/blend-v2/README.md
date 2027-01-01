# Vendored Blend v2 WASM Fixtures

Pinned WebAssembly binaries used by `packages/contracts/integration-tests/tests/blend_real/` to test the Meridian Blend adapter against the real Blend v2 protocol contracts instead of hand-written mocks.

## Upstream Releases

- **Blend v2 contracts** (`pool_factory.wasm`, `pool.wasm`, `backstop.wasm`, `emitter.wasm`, `comet.wasm`): [`blend-capital/blend-contract-sdk` `v2.22.0`](https://github.com/blend-capital/blend-contract-sdk/tree/v2.22.0/wasm) (Soroban SDK v22 / Blend Protocol v2.0.0)
- **SEP-40 Oracle mock** (`mock_sep_40_oracle.wasm`): [`script3/sep-40-oracle` `v1.2.2`](https://github.com/script3/sep-40-oracle/tree/v1.2.2/sep-40/src/testutils)

## SHA-256 Checksums

| File | SHA-256 |
| --- | --- |
| `backstop.wasm` | `c1f4502a757e25c611f5a159bc1ab0eef64085adac6c68123dca66e87faffbc2` |
| `comet.wasm` | `5d721fa580714291f6846fc01738e86d70acb47e449ea75312e272a0f7436dd8` |
| `emitter.wasm` | `438a5528cff17ede6fe515f095c43c5f15727af17d006971485e52462e7e7b89` |
| `mock_sep_40_oracle.wasm` | `0cfd00e90b3c78d00c38b32dac43648b71d58eb675b707d5f69b06368424fa2d` |
| `pool.wasm` | `a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e` |
| `pool_factory.wasm` | `31328050548831f63d2b72e37bcfd0bb7371b7907135755dbe09ed434d755ca9` |

## Verification

A unit test in `packages/contracts/integration-tests` (`blend_v2_fixture_hashes_match_pinned_sha256`) hashes every `.wasm` file above and fails if any file is missing, modified, or does not match its pinned SHA-256 digest.
