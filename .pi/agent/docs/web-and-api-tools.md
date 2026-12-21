# Web guard and scoped API tools

Two extensions in `~/.pi/agent/extensions/`. Tests live in `~/.pi/agent/tests/`. Run them with `~/.pi/agent/tests/run.sh`.

| Extension | Adds | Purpose |
|---|---|---|
| `web-guard.ts` | `tool_call` hook on `fetch_content` | Blocks private targets, enforces robots.txt, rate-limits per host |
| `api-call.ts` | `api_call` tool | Calls only allowlisted API services, with credentials injected from env |

## web-guard: what it checks

Runs before every `fetch_content` call. Checks the `url` field and every entry in `urls`. The first failing URL blocks the whole call.

Checks, in order:

1. **Scheme and literal host.** Only `http:` and `https:`. Blocks `localhost`, `*.localhost`, `*.local`, and literal IPs in `127/8`, `10/8`, `172.16/12`, `192.168/16`, `169.254/16`, `0/8`, `::1`, `fc00::/7`, `fe80::/10`, and `::ffff:` mapped private IPv4.
2. **robots.txt.** Fetches `<origin>/robots.txt` (3s timeout). Applies only the `User-agent: *` group, with longest-match `Allow`/`Disallow` (ties go to Allow). Cached per origin for 10 minutes. A 404 or unreachable file allows the request.
3. **Rate limit.** At most one request per hostname every 2000ms. Only consumed once robots.txt allows the URL.

Block messages start with `web-guard blocked:` and include the retry time when rate-limited.

### Guidance to the model

On every run, `web-guard` appends one line to the system prompt's `promptGuidelines` (via `before_agent_start`): after a block, do not retry the same target through bash (`curl`, `wget`). Report it and ask the user. This is guidance only. `guard.ts` does not block bash network access, so the model can still run `curl` if it ignores the guideline.

### What it does not check

- **Redirects and DNS.** A public hostname that resolves to a private IP, or redirects to one, is not caught here. `fetch_content` (pi-web-access) does that: it validates the resolved address and every redirect hop. Do not weaken or remove its SSRF layer.
- **Robots for redirect targets.** Only the requested origin's robots.txt is checked.

### Configuration

None. Constants are in `web-guard.ts`: `ROBOTS_TTL_MS`, `ROBOTS_TIMEOUT_MS`, `HOST_MIN_GAP_MS` (2000).

## api_call: scoped API tool

Calls one pre-approved service at a time. Not for public web. Use `fetch_content` for that. Methods, keychain auth, and `api_manage` are in `docs/api-tools.md`.

### Setup

Create `~/.pi/agent/api-allowlist.json`. It is read on every call, so edits apply without a reload. If it is missing, the tool returns a setup message.

```json
{
  "services": {
    "example": {
      "baseUrl": "https://api.example.com/v1",
      "allowedMethods": ["GET"],
      "authEnv": "EXAMPLE_API_KEY",
      "authHeader": "Authorization",
      "authPrefix": "Bearer ",
      "timeoutMs": 15000,
      "maxBytes": 16384
    }
  }
}
```

| Field | Required | Default | Notes |
|---|---|---|---|
| `baseUrl` | yes | | `http(s)` URL. Requests stay under its origin and path prefix. |
| `allowedMethods` | no | `["GET"]` | Case-insensitive. GET, POST, PUT, PATCH. DELETE is not implemented and is refused before any request. |
| `auth` | no | | `{ "keychain": { "service", "account?" } }`, `{ "envVar": "NAME" }`, or `{ "none": true }`. Preferred over `authEnv`. |
| `authEnv` | no | | Legacy. Name of the env var holding the secret. Read at request time. |
| `authHeader` | no | `Authorization` | |
| `authPrefix` | no | `Bearer ` | Prepended to the secret. |
| `timeoutMs` | no | `15000` | |
| `maxBytes` | no | `16384` | Response body is cut at this size and marked `[truncated]`. |

Set the secret in the environment that starts pi, for example `export EXAMPLE_API_KEY=...`. The config file holds only the variable name, never the value.

### Tool call

```
api_call({ service, method?, path, query?, body? })
```

- `path` is relative to `baseUrl`, for example `/items/42`.
- `query` is a string map, added as query parameters.
- `body` is JSON, sent for POST, PUT, and PATCH.

Output starts with `HTTP <status> <METHOD> <path>`, followed by the body.

### Security rules

- Unknown services are refused. Lookup uses own properties only, so names like `constructor` are not matched.
- Absolute URLs, protocol-relative paths (`//host`), and `..` segments are refused.
- The resolved URL must stay under the `baseUrl` origin and path prefix.
- Redirects are not followed, so the auth header cannot be sent to another host.
- The secret is never included in errors or output. Missing-env errors name the variable only.

### Known limits

- If the upstream API echoes the auth header in its response body, the secret reaches the model. Use keys that cannot be echoed, or keep `maxBytes` small.
- `authEnv` and `authHeader` come from your config and are trusted. Do not point them at a variable you would not want sent to that `baseUrl`.

## Tests

- `tests/web-guard.test.mjs`: host and IP classification, robots parsing and matching, robots fallback and caching, rate-limit ordering, no-bypass guideline injection.
- `tests/api-call.test.mjs`: config validation, URL and method checks, and end-to-end calls against a local HTTP mock (auth injection, no secret leak, body, truncation, timeout, no redirect follow, prototype-key lookup).
- `tests/api-secrets.test.mjs` and `tests/api-manage.test.mjs`: see `docs/api-tools.md`.

Both load the extension from a temp directory with the stub packages in `tests/stubs/`, so the `typebox` and pi-package imports resolve without the real runtime.
