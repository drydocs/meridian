# Keeper Health & Doctor

Meridian runs four scheduled keepers via `.github/workflows/keepers.yml`. Each
keeper records a heartbeat timestamp in Upstash Redis after a clean run (zero
failures), and `GET /api/v1/keepers/health` reports whether every active keeper
is healthy.

## Keepers and Schedules

| Keeper ID   | Endpoint                         | Schedule Interval         | Overdue Threshold (`2x`) | Included in `/health`                         |
| ----------- | -------------------------------- | ------------------------- | ------------------------ | --------------------------------------------- |
| `accrual`   | `POST /api/v1/keepers/accrue`    | 15 minutes (`900000` ms)  | 30 minutes               | Always                                        |
| `migration` | `POST /api/v1/keepers/rebalance` | 60 minutes (`3600000` ms) | 2 hours                  | Always                                        |
| `alert`     | `POST /api/v1/keepers/alert`     | 5 minutes (`300000` ms)   | 10 minutes               | Only when `MERIDIAN_ALERT_WEBHOOK_URL` is set |
| `snapshot`  | `POST /api/v1/keepers/snapshot`  | 60 minutes (`3600000` ms) | 2 hours                  | Always                                        |

## Reading a Scheduled Run

Triggers that share a tick run independently: one failing endpoint does not skip
the others, and the run is marked failed if any trigger fails. The job summary
lists each trigger called on that tick with its HTTP status. A status of `000`
means no HTTP response arrived (DNS, connection or timeout). Triggers whose
schedule does not match the tick are not called and not listed.

## Overdue Rule

A keeper is reported as `healthy: true` when it has recorded at least one
heartbeat and the elapsed time since `lastSuccessMs` is at most **twice its
schedule interval** (`now - lastSuccessMs <= 2 * intervalMs`).

- A single delayed or skipped cron tick is tolerated as normal jitter.
- Missing two consecutive intervals (`> 2 * intervalMs`), or never having
  recorded a heartbeat (`lastSuccessMs: null`), marks the keeper `healthy: false`.
- A run that returns any failure does not record a heartbeat.
- When `MERIDIAN_ALERT_WEBHOOK_URL` is unset, the alert keeper returns
  `status: "disabled"`, records no heartbeat, and is omitted from
  `GET /api/v1/keepers/health` so deployments without a webhook do not show a
  stalled alert keeper.

## Keeper Doctor

Use the preflight doctor CLI or HTTP endpoint to validate keeper configuration
before a scheduled run:

```bash
pnpm keeper:doctor --keeper migration
pnpm keeper:doctor --keeper accrual
pnpm keeper:doctor --keeper alert
pnpm keeper:doctor --keeper alert --probe-webhook
pnpm keeper:doctor --keeper snapshot
```

The HTTP endpoint `GET /api/v1/keepers/doctor?keeper=<target>` (protected by
`Authorization: Bearer $CRON_SECRET`) supports all four targets and returns
`200` when all checks pass, `503` when any check is `fail` or `blocked`, and
`400` for any unknown target. Pass `?probe=webhook` with `keeper=alert` to send
a signed test webhook delivery. All secrets and tokens are redacted from check
messages and details.
