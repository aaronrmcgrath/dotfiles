# API tools: api_call and api_manage

Two tools share `~/.pi/agent/api-allowlist.json`:

- `api_call`: calls a configured service.
- `api_manage`: lists, adds, and removes services. `add` and `remove` ask you to confirm.

Secrets live in the OS keychain (preferred) or an env var. The config file holds lookup pointers only.

## Add an API

### With api_manage (recommended)

Ask pi to add the service, or call `api_manage` with `action: "add"`. You are asked to confirm the summary before anything is written.

### By hand

Edit `~/.pi/agent/api-allowlist.json`. Example, keychain auth:

```json
{
  "services": {
    "openrouter": {
      "baseUrl": "https://openrouter.ai/api/v1",
      "allowedMethods": ["GET", "POST"],
      "auth": { "keychain": { "service": "openrouter" } },
      "timeoutMs": 15000,
      "maxBytes": 16384
    }
  }
}
```

Example, env var auth:

```json
{
  "services": {
    "example": {
      "baseUrl": "https://api.example.com/v1",
      "allowedMethods": ["GET"],
      "auth": { "envVar": "EXAMPLE_API_KEY", "header": "Authorization", "prefix": "Bearer " }
    }
  }
}
```

Example, no auth: `"auth": { "none": true }`, or omit `auth`.

## Store a key in the keychain

Use placeholders. Run it in your own terminal, not in a pi session, and type or paste the key when prompted:

```
secret-tool store --label='<label>' service <service-name>
```

- `<service-name>` must match `auth.keychain.service` in the config.
- Add `account <account-name>` after `<service-name>` only if the config sets `keychain.account`.
- The `openrouter` entry uses `service=openrouter`.

Check that the entry exists without printing the value:

```
secret-tool search --all service <service-name>
```

Do not run `secret-tool lookup` in a command whose output is shown to the model.

## Methods

| Method | Status |
|---|---|
| GET | Supported. Default when `allowedMethods` is omitted. |
| POST, PUT, PATCH | Supported. JSON `body` is sent with `Content-Type: application/json`. Must be listed in `allowedMethods`. |
| DELETE | Not implemented. Refused before any request, even if listed. `api_manage` refuses it at add time. |

## Auth rules

- Exactly one source per service: `keychain`, `envVar`, or `none`. A service with both is rejected.
- Legacy `authEnv`, `authHeader`, `authPrefix` keys still work. Do not combine them with `auth`.
- Keychain lookups run `secret-tool lookup service <name> [account <acct>]` through `execFile`, with a 3 s timeout. A failure names the service, never the value.
- The header is built in memory and sent once. It is never returned, logged, or written to disk.

## OAuth

`oauth` in an entry is metadata only: `authorizeUrl`, `tokenUrl`, `redirectUri`, `scopes`. Nothing runs the OAuth flow. Validation: URLs must be https. `redirectUri` may also be http on localhost.

## Secret rejection

`api_manage` rejects any field that looks like a secret: `sk-`, `sk_`, `ghp_`, `xox*`, `AKIA...`, a 32+ character base64 or hex run, or `Bearer `. The error says to store the value in the keychain and pass a pointer. A long URL path segment can also trip the 32-character rule. That is a deliberate fail-closed trade-off.

## Security rules

- Never paste a key into a pi message, a config file, notes, or a test.
- `api_manage list` shows name, base URL, methods, and auth type. It does not show pointers beyond the service name, or env var names.
- Unknown services are refused. Traversal and absolute paths are refused. Redirects are not followed.
- The config file is written with mode `0600` through a temp file and rename.

## Remove a service

Use `api_manage` with `action: "remove"` and confirm. Or delete the key from `services` in `api-allowlist.json` by hand. To delete the keychain entry:

```
secret-tool clear service <service-name>
```

## api_manage schema

| Param | Actions | Rule |
|---|---|---|
| `action` | all | `list`, `add`, `remove` |
| `name` | add, remove | `^[a-z][a-z0-9_-]{0,39}$` |
| `baseUrl` | add | http(s), no credentials, no query or fragment |
| `allowedMethods` | add | subset of GET, POST, PUT, PATCH |
| `auth` | add | `{ type: "none" \| "keychain" \| "envVar", service?, account?, envVar?, header?, prefix? }` |
| `oauth` | add | metadata only, see above |
| `timeoutMs` | add | default 15000, max 60000 |
| `maxBytes` | add | default 16384, max 1048576 |
| `notes` | add | max 500 characters, secret check applies |

## Tests

- `tests/api-secrets.test.mjs`: keychain args, failure messages, source rules, header injection. Uses a stubbed lookup. Never calls the real `secret-tool`.
- `tests/api-manage.test.mjs`: validation rules, add and remove logic, list output, confirm gate, file mode, round trip on a temp file.
- `tests/api-call.test.mjs`: methods, JSON bodies, DELETE refusal with zero requests, GET default, against a local HTTP mock.
