# Changelog

## 1.1.0 — 2026-11-29 (hardening)

### Security — fixed: anyone who knew an email could take the account over

In v1.0, `POST /v1/auth/register` with an already-registered email silently
attached the new device to that user — no proof required. Knowing an email
was enough to pull that user's entire sync data.

- Registering with an **existing** email now requires a 6-digit pairing
  code: `POST /v1/auth/pairing-code` (on a signed-in device) issues one,
  valid 10 minutes, single-use, one active code at a time; the new device
  sends it as `pairingCode`. Missing code → `401 pairing_required`, wrong
  or expired code → `401 invalid_pairing_code`. Only the SHA-256 hash is
  stored (new `PairingCode` table, migration
  `20261129T0735_add_pairing_codes`).
- The `401 pairing_required` response reveals that the email is
  registered. That is the deliberate tradeoff for closing the takeover.
- Registration is now also rate-limited per email (10/hour), not just per
  IP, so pairing-code guessing stays expensive.
- **Breaking change, narrow:** first registration with a new email and
  device-only registration are unchanged. Only joining an existing email
  account from a new device changes — the iOS client must add the pairing
  step there.

### Security — fixed: camelCase collections were silently rejected

`isValidCollectionName` only allowed lowercase, but the allowlist itself
uses camelCase (`categoryLimits`, `recurringRules`, `petState`,
`chatHistory`, `aiEntries`). In v1.0, pushing to any of those collections
failed validation even though they were allowlisted. The validator now
accepts letters of either case (still no punctuation, so no injection
shapes). Covered by a test that asserts every allowlisted collection
passes validation.

### New: device management

- `GET /v1/auth/devices` — this user's signed-in devices (unrevoked
  tokens), with `current` marking the token making the request.
- `POST /v1/auth/revoke` — revoke one of your other devices by token id.
  The current token cannot revoke itself (use rotate).
- `authenticate` now refreshes `lastUsedAt` at most once a day per token,
  so the devices list shows real last-use times without burning a
  Postgres operation per request.

### New: account deletion

- `DELETE /v1/auth/account` — deletes the user, all tokens, pairing
  codes and sync records. Feedback rows are kept but anonymized
  (`userId` → null). Irreversible; the iOS client must confirm with the
  user first. Rate-limited to 3/hour per user.

### New: admin endpoints (behind `ADMIN_TOKEN`)

- `GET /v1/admin/stats` — user/token/record counts, feedback by status,
  records by app.
- `GET /v1/admin/feedback?status=&app=&limit=` — newest first, max 200.
- `POST /v1/admin/feedback/:id/status` — set `new` / `reviewed` /
  `resolved`.
- Set `ADMIN_TOKEN` as an environment variable on the deployed project.
  When it is unset the routes answer 404, as if they did not exist; the
  token is compared in constant time and the routes are rate-limited
  (120/hour per IP).

### Robustness

- `POST /v1/sync/push` no longer aborts the whole batch on one bad
  change: bad changes are reported per record in a new `errors` array
  and the valid ones still apply. Whole-request 400s remain for a
  malformed body, unknown app, or empty/oversized `changes`.
- `GET /health/ready` — like `/health`, plus a real database probe
  (`db: "ok"` + latency, or 503). `/health` stays DB-free so uptime
  probes never burn Postgres operations.
- Security headers on every response: `X-Content-Type-Options:
  nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`,
  `Cache-Control: no-store`.

### Tests & tooling

- `npm test` (vitest): 27 unit tests over `defaults`, `pairing`,
  `rate-limit` and `auth` — including the allowlist/validator
  regression test above.
- `scripts/smoke-v11.sh`: end-to-end check of every v1.1 flow against a
  running server (pairing gate, single-use code, devices, revoke, mixed
  push, admin hidden without token, security headers, account deletion).
- `scripts/smoke.sh`: now uses a unique email per run (v1.1 pairing gate
  breaks the old fixed email on re-run) and deletes its throwaway
  account at the end.
- `scripts/backup.sh`: `pg_dump` wrapper (Free tier has no automated
  backups). Needs `DATABASE_URL` from the Prisma console; backups land
  in `backups/` (gitignored).

## 1.0.0 — 2026-11-28

- Initial release: token auth, generic sync for PickBank / PickPlan /
  Pickup, feedback, config, version check. Deployed to Prisma Compute
  (Free tier, us-east-1).
