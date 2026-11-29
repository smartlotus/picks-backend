# picks-backend

Backend for Picks (PickBank · PickPlan · Pickup) on the **Prisma Free tier**
— $0/month, no credit card. One Hono + TypeScript service with a Prisma
Postgres database, deployed with Prisma Composer to Prisma Compute.

- **Generic cloud sync** for all three iOS apps (one token = one user,
  records isolated by `userId`)
- **Feedback** intake (no login required)
- **App/site config** (key/value, scoped per app)
- **Version check** (latest / minimum supported / force update)

Live URL after deploy: printed by `npx prisma deploy`
(see [Deploy](#deploy)).

## Architecture

```
iOS apps (PickBank / PickPlan / Pickup) ─┐
website (picks.ccwu.cc) ─────────────────┤─► Hono API (src/index.ts)
                                         │   ├─ POST /v1/auth/*      token auth, pairing codes, devices
                                         │   ├─ POST /v1/sync/*      generic sync
                                         │   ├─ POST /v1/feedback    feedback
                                         │   ├─ GET  /v1/config      config
                                         │   ├─ GET  /v1/versions/*  version check
                                         │   └─ GET  /v1/admin/*     stats + feedback (ADMIN_TOKEN)
                                         ▼
                                   Prisma Postgres (Free)
                                   User · AuthToken · SyncRecord · PairingCode
                                   Feedback · AppConfig · AppVersion
```

- `module.ts` / `service.ts` / `prisma.config.ts` — Prisma Composer
  declaration (module `picks-backend`, region `us-east-1`). The database is
  a declared dependency; Composer injects the connection — there is no
  connection string in the code.
- `src/prisma/contract.prisma` — the data contract (source of truth).
  Edit it, then run `npm run contract:emit` to regenerate
  `contract.json` / `contract.d.ts`, and `npx prisma migration plan` for
  the migration.
- `src/prisma/db.ts` — Prisma ORM 8 client (uses the Composer database
  binding when deployed, `DATABASE_URL` when run directly).
- `src/prisma/seed.ts` — idempotent seed of the three `AppVersion` rows
  (PickBank 2.0.0, PickPlan 2.0.0, Pickup 1.0.0 — the `MARKETING_VERSION`s
  in the iOS repos). It only inserts, never overwrites.
- `src/lib/auth.ts` — sync tokens (random 256-bit, only the SHA-256 hash
  is stored; plaintext is shown once), pairing codes, account deletion.
- `src/lib/pairing.ts` — 6-digit pairing-code generation, format check,
  domain-separated hash (pure functions, unit-tested).
- `src/lib/defaults.ts` — config defaults, sync collection allowlist,
  limits, semver compare.
- `src/lib/rate-limit.ts` — best-effort in-memory rate limiting
  (per Compute instance, not global).

## Data model

| Model | Purpose |
|---|---|
| `User` | One row per sync identity. `email` optional + unique; device-only users have no email. |
| `AuthToken` | One row per issued token: `tokenHash` (SHA-256, unique), `deviceId/deviceName/app`, `revokedAt`. |
| `PairingCode` | One row per issued pairing code: `codeHash` (SHA-256 of the 6-digit code, unique), `expiresAt` (10 min), `usedAt` (single-use). Lets a new device join an existing email user without letting anyone who merely knows the email take the account over. |
| `SyncRecord` | One row per synced iOS record: `(userId, app, collection, recordId)` unique, `data` (jsonb — the iOS model verbatim), `version`, `deletedAt` (tombstone). |
| `Feedback` | `app`, `category`, `message` (≤2000 chars), `contactEmail?`, `status` new/reviewed/resolved, optional `userId`. |
| `AppConfig` | `key` (PK), `scope` (global/pickbank/pickplan/pickup/website), `value` (jsonb). DB rows override the code defaults in `src/lib/defaults.ts`. |
| `AppVersion` | One row per `(app, platform)`: `latestVersion`, `minSupportedVersion`, `releaseNotes`, `downloadUrl`, `forceUpdate`. |

The concrete iOS shapes per collection are documented in
[`docs/data-models.md`](docs/data-models.md) — including the important
exclusions: **never sync PickPlan `aiSettings`** (it holds the user's AI
provider API key) and **no Pickup media bytes** (metadata only).

## API reference

Base URL: `http://localhost:3000` locally, or the deployed
`https://<id>.ewr.prisma.build` URL. All responses are JSON. Errors look
like `{ "error": { "code": "bad_request", "message": "..." } }` with HTTP
400 / 401 / 404 / 413 / 429 / 500. JSON bodies are limited to 1 MB.
CORS allows `https://picks.ccwu.cc` and `localhost` only.

### `GET /` — API index

```bash
curl $BASE_URL/
# {"name":"picks-backend","version":"1.0.0","endpoints":[...]}
```

### `GET /health`

```bash
curl $BASE_URL/health
# {"ok":true,"time":"2026-11-28T...Z","version":"1.1.0"}
```

Cheap on purpose: it never touches the database, so uptime probes don't
burn Postgres operations on the Free tier.

### `GET /health/ready`

Same as `/health`, plus a real database probe:

```bash
curl $BASE_URL/health/ready
# {"ok":true,"db":"ok","latencyMs":42,"version":"1.1.0"}
```

Returns 503 with `"db":"error"` when the database does not answer.

### `POST /v1/auth/register` — get a sync token

One registration per device. With an `email`, the token attaches to the
existing user for that email; without one, a fresh user is created, so
register once and keep the token.

**Joining an existing email account needs a pairing code.** Since v1.1,
registering with an already-registered email without one is refused
(`401 pairing_required`); a wrong or expired code is refused with `401
invalid_pairing_code`. In v1.0 anyone who knew the email could register
a device and pull that user's data — the pairing code closes that hole.
Create the code on a signed-in device first (see pairing-code below),
then pass it as `pairingCode`.

```bash
curl -X POST $BASE_URL/v1/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"email":"user@example.com","deviceId":"iphone-16-001","deviceName":"iPhone 16","app":"pickbank"}'
# 201 {"token":"<shown once — save it now>","userId":"...","tokenNote":"Store this token in the iOS Keychain. ..."}
```

Rate limit: 10/hour per IP and 10/hour per email. `deviceId` is required; `email`,
`displayName`, `deviceName`, `app` are optional. To join an existing
email account from a new device, add `"pairingCode":"123456"`.

### `POST /v1/auth/pairing-code` — issue a pairing code

Requires `Authorization: Bearer <token>` from a signed-in device.
Returns a 6-digit code, valid 10 minutes, single-use; issuing a new one
drops any previous unused code. Show the code to the user and let them
type it on the new device.

```bash
curl -X POST $BASE_URL/v1/auth/pairing-code -H "Authorization: Bearer $TOKEN"
# {"code":"004213","expiresAt":"2026-11-29T...Z"}
```

Rate limit: 5/hour per user.

### `GET /v1/auth/devices` — list signed-in devices

```bash
curl $BASE_URL/v1/auth/devices -H "Authorization: Bearer $TOKEN"
# {"devices":[{"id":"...","deviceId":"iphone-16-001","deviceName":"iPhone 16","app":"pickbank","createdAt":"...","lastUsedAt":"...","current":true}]}
```

### `POST /v1/auth/revoke` — revoke one of your other devices

```bash
curl -X POST $BASE_URL/v1/auth/revoke \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"tokenId":"<id from /v1/auth/devices>"}'
# {"revoked":"<tokenId>"}
```

The token making the request cannot revoke itself — use rotate for that.
Unknown ids, or ids belonging to another user, answer 404.

### `DELETE /v1/auth/account` — delete the account

Deletes the user, all tokens, pairing codes and sync records. Feedback
rows are kept but anonymized. Irreversible — the iOS client must confirm
with the user first. Rate limit: 3/hour per user.

```bash
curl -X DELETE $BASE_URL/v1/auth/account -H "Authorization: Bearer $TOKEN"
# {"deleted":true}
```

### `POST /v1/auth/rotate` — replace a token

Requires `Authorization: Bearer <old token>`. The old token is revoked
and a new one is returned.

```bash
curl -X POST $BASE_URL/v1/auth/rotate -H "Authorization: Bearer $TOKEN"
# {"token":"<new token>","userId":"..."}
```

### `POST /v1/sync/pull` — download changes

Requires auth. `since` is an ISO date or epoch ms; omit it for a full
pull. Returns records changed since then, **including tombstones**
(`deleted: true`, `data: null`) — apply deletions locally.

```bash
curl -X POST $BASE_URL/v1/sync/pull \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"app":"pickbank","since":"2026-11-01T00:00:00.000Z"}'
# {"records":[{"collection":"transactions","recordId":"...","data":{...},"version":3,"updatedAt":"...","deleted":false}],"serverTime":"..."}
```

Optional `collection` narrows to one collection. At most 500 records per
pull — if you get exactly 500, pull again with `since` = the last
record's `updatedAt`.

### `POST /v1/sync/push` — upload changes

Requires auth. At most 200 changes per push, 64 KB of JSON per record.

```bash
curl -X POST $BASE_URL/v1/sync/push \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"app":"pickbank","changes":[{"collection":"transactions","recordId":"<uuid>","data":{"id":"<uuid>","amountCents":3500,"type":0,"categoryNameSnapshot":"餐饮"},"version":1}]}'
# {"accepted":["<uuid>"],"conflicts":[],"errors":[],"serverTime":"..."}
```

One bad change no longer aborts the whole push: it is reported per
record in `errors` (`[{collection, recordId, message}]`) and the valid
changes still apply. A malformed body, unknown app, or empty/oversized
`changes` still fails the whole request with 400.

Conflict resolution: higher `version` wins; on a version tie the newer
`updatedAt` wins (pass `updatedAt` on the change to use it); otherwise
the server wins and the server record is returned in `conflicts` — pull
it and retry. A change with `"deleted": true` writes a tombstone; the
record stays on the server as a tombstone so other devices learn of the
delete.

Allowed collections per app (`src/lib/defaults.ts`):

- pickbank: `transactions, categories, wallets, tags, budgets,
  categoryLimits, recurringRules, preferences, petState`
- pickplan: `todos, preferences, chatHistory`
- pickup: `entries, aiEntries, preferences`

### `POST /v1/feedback` — feedback, no login needed

```bash
curl -X POST $BASE_URL/v1/feedback \
  -H 'Content-Type: application/json' \
  -d '{"app":"pickbank","category":"bug","message":"Export crashes on iOS 26","contactEmail":"user@example.com"}'
# 201 {"id":"...","status":"new"}
```

`message` is 1–2000 chars; more than 3 links is rejected as spam.
Rate limit: 5/hour per IP. If an `Authorization: Bearer` token is sent
and valid, the feedback is linked to that user; otherwise it is anonymous.

### `GET /v1/config?app=<app>`

```bash
curl "$BASE_URL/v1/config?app=pickbank"
# {"app":"pickbank","config":{"support.email":"smartlotus@picks.ccwu.cc","site.url":"https://picks.ccwu.cc/","sync.enabled":true,...}}
```

Merges the `global` defaults, the app's defaults, then any `AppConfig`
rows for those scopes (DB rows win). `app` may be `pickbank`,
`pickplan`, `pickup`, `website`, or omitted (global only).

### `GET /v1/versions/:app?current=<version>`

```bash
curl "$BASE_URL/v1/versions/pickbank?current=1.5.0"
# {"app":"pickbank","platform":"ios","latestVersion":"2.0.0","minSupportedVersion":"2.0.0","releaseNotes":"PickBank 2.0.0","downloadUrl":null,"forceUpdate":false,"updateRequired":true,"publishedAt":"..."}
```

`updateRequired` is true when `current < minSupportedVersion`.
`forceUpdate` is the stored flag for that version row.

### Admin: `GET /v1/admin/stats`, `GET /v1/admin/feedback`, `POST /v1/admin/feedback/:id/status`

Read-only stats and feedback triage for the operator. All three routes
require `Authorization: Bearer <ADMIN_TOKEN>`; set `ADMIN_TOKEN` as an
environment variable on the deployed project (a long random string).
When it is not configured the routes answer 404, as if they did not
exist.

```bash
curl $BASE_URL/v1/admin/stats -H "Authorization: Bearer $ADMIN_TOKEN"
# {"users":12,"activeTokens":20,"syncRecords":3410,"feedbackByStatus":{"new":3,"reviewed":1,"resolved":5},"recordsByApp":{"pickbank":2800,"pickplan":410,"pickup":200}}

curl "$BASE_URL/v1/admin/feedback?status=new&limit=50" -H "Authorization: Bearer $ADMIN_TOKEN"
# {"feedback":[{"id":"...","app":"pickbank","category":"bug","message":"...","contactEmail":"...","status":"new","createdAt":"..."}]}

curl -X POST $BASE_URL/v1/admin/feedback/<id>/status \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"status":"reviewed"}'
# {"id":"...","status":"reviewed"}
```

`status` is `new`, `reviewed` or `resolved`; `limit` defaults to 50, max
200. Rate limit: 120/hour per IP.

## iOS integration notes

- **Token storage:** keep the sync token in the Keychain (one token per
  device, shared across the three apps — one token = one user). Never put
  it in UserDefaults or a backup file. Rotate it if it ever leaks
  (`POST /v1/auth/rotate`).
- **Joining a second device:** the first device calls
  `POST /v1/auth/pairing-code` and shows the 6-digit code; the new device
  sends it as `pairingCode` in `POST /v1/auth/register`. Registering with
  an already-registered email without a code is refused since v1.1.
- **Pull/push flow:** keep a `lastSyncAt` timestamp per app (persist it
  locally). On sync: `push` local changes since `lastSyncAt` first, then
  `pull` with `since = lastSyncAt`, apply server records (including
  tombstones), then set `lastSyncAt = serverTime` from the pull response.
  If `pull` returns 500 records, repeat with the last record's
  `updatedAt` before advancing `lastSyncAt`.
- **Versions:** bump the local record's `version` by 1 on every local
  edit; send the record's own `updatedAt` with the change so version ties
  resolve by recency. On a `conflicts` entry, take the server record.
- **Deletes:** never hard-delete locally without pushing a tombstone —
  push `{..., "deleted": true}` so other devices delete it too.
- **What not to sync:** PickPlan `aiSettings` (contains the user's AI API
  key), Pickup media bytes (photos/videos stay on-device), encrypted
  whole-database backup envelopes. See `docs/data-models.md`.
- **Timestamps:** PickBank models use epoch-ms integers, PickPlan/Pickup
  use ISO 8601 — both are preserved verbatim inside `data`; the sync
  protocol only uses its own `version`/`updatedAt`.
- **Offline first:** the server is a sync relay, not the source of truth.
  The apps must keep working fully offline and treat sync as best-effort.

## Prisma Free-tier limits (what counts)

Free plan, whole workspace (shared across all projects/databases):

| Meter | Free limit | What counts here |
|---|---|---|
| Compute requests | 1,000,000 / month | Every HTTP request to the API |
| Provisioned memory | 360 GB-hours / month | 512 MB held for a full month; the app scales to zero when idle |
| Active CPU | 4 vCPU-hours / month | Only CPU time while code runs — mostly idle time on a sync API |
| Outbound bandwidth | 10 GB / month | Response bytes sent out |
| Postgres operations | 200,000 / month | Every query (each `pull`/`push`/`feedback` is several queries) |
| Postgres storage | 2 GB | All tables; `SyncRecord.data` (jsonb) dominates |
| Databases | 50 | This project uses 1 |

Reaching a limit on Free **pauses the app until next month — it never
bills**. Keep sync batches chunked (≤200 changes/push) and don't poll:
sync on app foreground / after local edits, not on a timer.

## Backups

**The Free plan has no automated backups and Prisma Postgres cannot yet
restore to an earlier point in time.** Keep your own copies:

```bash
# From the deployed database (direct connection string from the console):
bash scripts/backup.sh
# or: DATABASE_URL='postgres://...' bash scripts/backup.sh
# Backups land in backups/ (gitignored). Never commit a real DATABASE_URL.
```

Take one after any schema change and weekly while the apps are in use.
The iOS apps remain the primary copy of user data (local-first) — a
server-side loss is recoverable by re-pushing from a device.

## Run locally

```bash
npm install
npm run dev:composer   # build + start with Composer; provisions a local Prisma Postgres
```

`npm run dev` (tsx directly) works too but needs a `DATABASE_URL` in
`.env` (see `.env.example` — never commit a real `.env`).

Smoke test against a running server:

```bash
BASE_URL=http://localhost:3000 bash scripts/smoke.sh
# v1.1 flows (pairing, devices, revoke, mixed push, admin hidden,
# security headers, account deletion):
BASE_URL=http://localhost:3000 bash scripts/smoke-v11.sh
```

Unit tests (vitest, no database needed):

```bash
npm test
```

## Deploy

The parent deploys via browser/CLI (do not deploy from here without
confirmation). From this repo, signed in to the Prisma account that owns
the `Personal workspace`:

```bash
npm run build
npx prisma deploy
```

Composer creates the `picks-backend` project in `us-east-1`, provisions
the Postgres database from `module.ts`, applies the committed migrations
in `migrations/app/`, and prints the public URL
(`https://<id>.ewr.prisma.build`). Re-deploying is safe — it applies
only the difference. After deploy, verify with:

```bash
BASE_URL=https://<id>.ewr.prisma.build bash scripts/smoke.sh
BASE_URL=https://<id>.ewr.prisma.build bash scripts/smoke-v11.sh
```

Set `ADMIN_TOKEN` in the Prisma console (project environment variables)
before relying on the admin endpoints — without it they answer 404.
Take a backup after any schema change:

```bash
bash scripts/backup.sh
```
