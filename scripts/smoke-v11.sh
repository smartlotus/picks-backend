#!/usr/bin/env bash
# Smoke test for picks-backend v1.1 hardening. Exercises the new flows
# against a running server (local Composer dev or the deployed URL):
#   health/ready -> pairing-code gate -> pairing join -> single-use code ->
#   devices -> revoke -> push per-change errors + camelCase regression ->
#   admin 404 without token -> security headers -> account deletion.
# Usage: BASE_URL=http://localhost:3000 bash scripts/smoke-v11.sh
# Creates throwaway users under v11-smoke@picks.ccwu.cc and deletes the
# account at the end, so the database is left clean. Safe to re-run, but
# note the per-email register limit (10/hour): do not run it more than
# twice in an hour against the same server.
set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:3000}"
BASE_URL="${BASE_URL%/}"
EMAIL="v11-smoke@picks.ccwu.cc"

fail() { echo "FAIL: $*" >&2; exit 1; }

# check <description> <expected HTTP code> <actual HTTP code>
check() {
  if [ "$2" != "$3" ]; then fail "$1: expected HTTP $2, got $3"; fi
  echo "ok: $1 ($3)"
}

# json <python expression on d> — reads JSON from stdin, prints the value.
json() { python3 -c 'import json,sys; d=json.load(sys.stdin); print('"$1"')'; }

# http_post <path> [token] <json body> — sets BODY and CODE.
http_post() {
  local path="$1" token="$2" data="$3"
  local raw
  if [ -n "$token" ]; then
    raw=$(curl -sS -X POST "$BASE_URL$path" -H "Authorization: Bearer $token" \
      -H 'Content-Type: application/json' -d "$data" -w '\n%{http_code}')
  else
    raw=$(curl -sS -X POST "$BASE_URL$path" \
      -H 'Content-Type: application/json' -d "$data" -w '\n%{http_code}')
  fi
  CODE="${raw##*$'\n'}"
  BODY="${raw%$'\n'*}"
}

# http_get <path> [token] — sets BODY and CODE.
http_get() {
  local path="$1" token="${2:-}"
  local raw
  if [ -n "$token" ]; then
    raw=$(curl -sS "$BASE_URL$path" -H "Authorization: Bearer $token" -w '\n%{http_code}')
  else
    raw=$(curl -sS "$BASE_URL$path" -w '\n%{http_code}')
  fi
  CODE="${raw##*$'\n'}"
  BODY="${raw%$'\n'*}"
}

echo "== GET /health/ready =="
http_get "/health/ready"
check "health/ready" 200 "$CODE"
[ "$(echo "$BODY" | json "d['db']")" = "ok" ] || fail "health/ready db != ok: $BODY"
echo "ok: health/ready db=ok"

echo "== POST /v1/auth/register (device A, new email) =="
http_post "/v1/auth/register" "" \
  "{\"email\":\"$EMAIL\",\"deviceId\":\"v11-device-a\",\"deviceName\":\"smoke-a\",\"app\":\"pickbank\"}"
check "register device A" 201 "$CODE"
TOKEN_A=$(echo "$BODY" | json "d['token']")
USER_ID=$(echo "$BODY" | json "d['userId']")
[ -n "$TOKEN_A" ] || fail "no token for device A"

echo "== POST /v1/auth/register (same email, no pairing code) =="
http_post "/v1/auth/register" "" \
  "{\"email\":\"$EMAIL\",\"deviceId\":\"v11-device-b\",\"deviceName\":\"smoke-b\",\"app\":\"pickbank\"}"
check "register without pairing code is refused" 401 "$CODE"
[ "$(echo "$BODY" | json "d['error']['code']")" = "pairing_required" ] \
  || fail "expected pairing_required, got: $BODY"
echo "ok: pairing_required"

echo "== POST /v1/auth/register (same email, wrong pairing code) =="
http_post "/v1/auth/register" "" \
  "{\"email\":\"$EMAIL\",\"deviceId\":\"v11-device-b\",\"deviceName\":\"smoke-b\",\"app\":\"pickbank\",\"pairingCode\":\"000000\"}"
check "register with wrong pairing code is refused" 401 "$CODE"
[ "$(echo "$BODY" | json "d['error']['code']")" = "invalid_pairing_code" ] \
  || fail "expected invalid_pairing_code, got: $BODY"
echo "ok: invalid_pairing_code"

echo "== POST /v1/auth/pairing-code (device A) =="
http_post "/v1/auth/pairing-code" "$TOKEN_A" '{}'
check "pairing-code issue" 200 "$CODE"
PAIR_CODE=$(echo "$BODY" | json "d['code']")
[ "${#PAIR_CODE}" = 6 ] || fail "pairing code is not 6 digits: $BODY"
echo "ok: pairing code issued"

echo "== POST /v1/auth/register (same email, pairing code, device B) =="
http_post "/v1/auth/register" "" \
  "{\"email\":\"$EMAIL\",\"deviceId\":\"v11-device-b\",\"deviceName\":\"smoke-b\",\"app\":\"pickbank\",\"pairingCode\":\"$PAIR_CODE\"}"
check "register with pairing code joins the account" 201 "$CODE"
TOKEN_B=$(echo "$BODY" | json "d['token']")
[ "$(echo "$BODY" | json "d['userId']")" = "$USER_ID" ] \
  || fail "device B joined a different user"
echo "ok: device B joined the same user"

echo "== POST /v1/auth/register (same pairing code again: single-use) =="
http_post "/v1/auth/register" "" \
  "{\"email\":\"$EMAIL\",\"deviceId\":\"v11-device-c\",\"deviceName\":\"smoke-c\",\"app\":\"pickbank\",\"pairingCode\":\"$PAIR_CODE\"}"
check "reused pairing code is refused" 401 "$CODE"
echo "ok: pairing code is single-use"

echo "== GET /v1/auth/devices (device A) =="
http_get "/v1/auth/devices" "$TOKEN_A"
check "devices list" 200 "$CODE"
DEV_COUNT=$(echo "$BODY" | json "len(d['devices'])")
[ "$DEV_COUNT" = "2" ] || fail "expected 2 devices, got: $BODY"
TOKEN_B_ID=$(echo "$BODY" | python3 -c \
  'import json,sys; d=json.load(sys.stdin); print([x["id"] for x in d["devices"] if x["deviceId"]=="v11-device-b"][0])')
echo "ok: 2 devices listed"

echo "== POST /v1/sync/push (valid + bad + camelCase) =="
http_post "/v1/sync/push" "$TOKEN_A" \
  '{"app":"pickbank","changes":[
    {"collection":"transactions","recordId":"v11-tx-1","data":{"id":"v11-tx-1","amountCents":100,"type":0},"version":1},
    {"collection":"nope","recordId":"v11-bad-1","data":{},"version":1},
    {"collection":"categoryLimits","recordId":"v11-cl-1","data":{"id":"v11-cl-1","monthlyLimitCents":50000},"version":1}
  ]}'
check "mixed push is accepted" 200 "$CODE"
[ "$(echo "$BODY" | json "sorted(d['accepted'])")" = "['v11-cl-1', 'v11-tx-1']" ] \
  || fail "accepted mismatch: $BODY"
[ "$(echo "$BODY" | json "len(d['errors'])")" = "1" ] \
  || fail "expected 1 per-change error: $BODY"
echo "ok: bad change reported, valid changes (incl. camelCase categoryLimits) accepted"

echo "== POST /v1/auth/revoke (device B, from device A) =="
http_post "/v1/auth/revoke" "$TOKEN_A" "{\"tokenId\":\"$TOKEN_B_ID\"}"
check "revoke device B" 200 "$CODE"
http_get "/v1/auth/devices" "$TOKEN_A"
[ "$(echo "$BODY" | json "len(d['devices'])")" = "1" ] \
  || fail "expected 1 device after revoke: $BODY"
echo "ok: device B revoked"

echo "== POST /v1/sync/pull (revoked token B) =="
http_post "/v1/sync/pull" "$TOKEN_B" '{"app":"pickbank"}'
check "revoked token is refused" 401 "$CODE"
echo "ok: revoked token gets 401"

echo "== GET /v1/admin/stats (no token / wrong token) =="
http_get "/v1/admin/stats"
check "admin stats without token is hidden" 404 "$CODE"
http_get "/v1/admin/stats" "definitely-not-the-admin-token"
check "admin stats with wrong token is hidden" 404 "$CODE"
echo "ok: admin routes hidden without ADMIN_TOKEN"
echo "(Admin happy path needs ADMIN_TOKEN set on the server; verify it in the console.)"

echo "== Security headers on /health =="
HEADERS=$(curl -sS -D - -o /dev/null "$BASE_URL/health")
echo "$HEADERS" | grep -qi "x-content-type-options: nosniff" \
  || fail "missing X-Content-Type-Options: nosniff"
echo "$HEADERS" | grep -qi "x-frame-options: DENY" \
  || fail "missing X-Frame-Options: DENY"
echo "ok: security headers present"

echo "== DELETE /v1/auth/account (device A) =="
CODE=$(curl -sS -o /tmp/v11-delete-body.json -w '%{http_code}' -X DELETE \
  "$BASE_URL/v1/auth/account" -H "Authorization: Bearer $TOKEN_A")
check "account deletion" 200 "$CODE"
http_post "/v1/sync/pull" "$TOKEN_A" '{"app":"pickbank"}'
check "deleted account token is refused" 401 "$CODE"
echo "ok: account deleted, token dead"

echo "SMOKE V1.1 OK"
