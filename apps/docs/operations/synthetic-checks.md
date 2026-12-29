# Synthetic Checks

The scheduled synthetic check exercises the live web application, API routes,
and a read-only vault deposit build every 10 minutes via
`.github/workflows/synthetic-checks.yml`. A failed workflow run serves as the
alert and notifies repository watchers.

## Checks Performed

`scripts/synthetic-check.ts` runs six checks in order, each with a 10-second
timeout, and prints one line per check with its duration:

1. **`web-html`** — `GET <web-url>` returns HTTP `200` with an HTML body
   containing `id="root"`.
2. **`web-assets`** — Every `<script src="...">` and
   `<link rel="stylesheet" href="...">` referenced by that HTML returns HTTP
   `200`.
3. **`api-health-ready`** — `GET <api-base-url>/api/v1/health/ready` returns
   HTTP `200`.
4. **`api-vaults`** — `GET <api-base-url>/api/v1/vaults` returns HTTP `200`
   with at least one vault whose `apy` is a finite number and whose `tvl` is a
   non-negative number.
5. **`api-keepers-health`** — `GET <api-base-url>/api/v1/keepers/health`
   returns HTTP `200`.
6. **`api-tx-deposit`** — `POST <api-base-url>/api/v1/tx/deposit` for the first
   vault (with `walletAddress` set to `SYNTHETIC_PUBLIC_KEY`, `amount: "1"`,
   and `riskAcknowledged: true`) returns HTTP `200` with a non-empty unsigned
   `xdr` string. Nothing is signed or submitted on-chain.

If any check fails, the script prints the failing check names last and exits
with code `1`.

## Repository Variables

Configure these GitHub repository variables for
`.github/workflows/synthetic-checks.yml`:

| Variable | Description |
| --- | --- |
| `TESTNET_WEB_URL` | Base URL of the live testnet web application |
| `TESTNET_API_BASE_URL` | Base URL of the live testnet API |
| `MAINNET_WEB_URL` | Base URL of the live mainnet web application |
| `MAINNET_API_BASE_URL` | Base URL of the live mainnet API |
| `SYNTHETIC_PUBLIC_KEY` | Stellar public key (`G...`) used for the unsigned deposit build check |

The workflow runs on a `*/10 * * * *` cron schedule and supports manual
`workflow_dispatch` runs for both `testnet` and `mainnet`.

## Running Locally

```sh
SYNTHETIC_PUBLIC_KEY="G..." \
  pnpm tsx scripts/synthetic-check.ts \
    --web-url https://testnet.example.com \
    --api-base-url https://testnet.example.com
```

You can also pass `--wallet-address <public-key>` instead of setting
`SYNTHETIC_PUBLIC_KEY`, and `--timeout-ms <ms>` to override the default
10,000 ms per-check timeout.
