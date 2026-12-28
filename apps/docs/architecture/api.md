# API Layer

Meridian has two API implementations that share the same interface:

| Implementation              | Used in           | Location          |
| --------------------------- | ----------------- | ----------------- |
| Vercel serverless functions | Production        | `api/v1/`         |
| Fastify server              | Local development | `apps/api-local/` |

## Request IDs and errors

Every response includes an `X-Request-ID` header. Clients may send a
well-formed value in the same header; otherwise the API generates a UUID. The
ID is included in structured server logs so operators can match a client
failure to its request.

Responses with status `400` or higher use one stable envelope in both API
implementations:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "walletAddress: Invalid input",
    "requestId": "support-2026.11:abc"
  }
}
```

`code` is stable for the HTTP failure class (or an existing explicit code),
`message` is safe for the caller, and `requestId` is the value from the
response header. Resource-specific fields remain alongside the envelope for
backward-compatible access.

The codes, their causes and the recommended client action for each are listed
in the [API Error Reference](./api-errors.md).

## Idempotency

The transaction routes `POST /api/v1/tx/deposit`, `withdraw`, `withdraw-assets`, `add-trustline`, `set-paused`, `cancel-migration`, and `submit` accept an optional `Idempotency-Key` header, so a client can retry after a timeout without building or submitting twice. The key is 1 to 255 letters, digits, or `. _ : -`; use a fresh random value for each logical operation.

| Situation                                                      | Response                                                     |
| -------------------------------------------------------------- | ------------------------------------------------------------ |
| First request with a key                                       | Runs normally and stores a successful response for 24 hours  |
| Repeat with the same key and body                              | The stored response, without building or submitting again    |
| Same key, different body                                       | `409`                                                        |
| Same key while the first request is still running              | `409`                                                        |
| First request failed (any non-2xx response)                    | The key is released, so a retry with the same key runs again |
| Key does not match the allowed pattern                         | `400`                                                        |
| Redis unavailable, or not configured on a deployed environment | `503`; the request does not run                              |

Keys are scoped per route and per network. Requests without the header behave
as before. The store is Upstash Redis on deployed environments; local
development without Upstash credentials uses an in-memory store that is lost
on restart.

## Endpoints

The [API Reference](/api/) is generated from
[`docs/openapi.yaml`](https://github.com/drydocs/meridian/blob/main/docs/openapi.yaml).
It contains one page per OpenAPI tag and is regenerated for docs development
and builds.
