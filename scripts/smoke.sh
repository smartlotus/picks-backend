#!/usr/bin/env bash
# Smoke test for picks-backend. Exercises the full happy path against a
# running server (local Composer dev or the deployed URL):
#   health -> config -> versions -> register -> pull (empty) -> push one
#   test record -> pull (returns it) -> feedback.
# Usage: BASE_URL=http://localhost:3000 bash scripts/smoke.sh
# Creates one throwaway user + one test record under
# pickbank/transactions (recordId "smoke-test-record"), then deletes the
# account at the end, so the database is left clean. The email is unique
# per run: since v1.1, registering with an already-registered email needs
# a pairing code, so a fixed email would fail on the second run.
# Safe to re-run.
set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:3000}"
BASE_URL="${BASE_URL%/}"

jq_or_cat() {
  if command -v jq >/dev/null 2>&1; then jq .; else cat; fi
}

echo "== GET / =="
curl -sS "$BASE_URL/" | jq_or_cat

echo "== GET /health =="
curl -sS "$BASE_URL/health" | jq_or_cat

echo "== GET /v1/config?app=pickbank =="
curl -sS "$BASE_URL/v1/config?app=pickbank" | jq_or_cat

echo "== GET /v1/versions/pickbank?current=1.0.0 =="
curl -sS "$BASE_URL/v1/versions/pickbank?current=1.0.0" | jq_or_cat

echo "== POST /v1/auth/register =="
SMOKE_EMAIL="smoke-test-$(date +%s)@picks.ccwu.cc"
REGISTER_JSON=$(curl -sS -X POST "$BASE_URL/v1/auth/register" \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"$SMOKE_EMAIL\",\"deviceId\":\"smoke-test-device\",\"deviceName\":\"smoke-test\",\"app\":\"pickbank\"}")
echo "$REGISTER_JSON" | jq_or_cat
TOKEN=$(printf '%s' "$REGISTER_JSON" | python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])')
if [ -z "$TOKEN" ]; then echo "ERROR: no token in register response" >&2; exit 1; fi

echo "== POST /v1/sync/pull (expect empty) =="
curl -sS -X POST "$BASE_URL/v1/sync/pull" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"app":"pickbank"}' | jq_or_cat

echo "== POST /v1/sync/push (one test transaction) =="
curl -sS -X POST "$BASE_URL/v1/sync/push" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"app":"pickbank","changes":[{"collection":"transactions","recordId":"smoke-test-record","data":{"id":"smoke-test-record","amountCents":3500,"type":0,"categoryNameSnapshot":"smoke-test"},"version":1}]}' | jq_or_cat

echo "== POST /v1/sync/pull (expect the test record) =="
PULL_JSON=$(curl -sS -X POST "$BASE_URL/v1/sync/pull" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"app":"pickbank","collection":"transactions"}')
echo "$PULL_JSON" | jq_or_cat
printf '%s' "$PULL_JSON" | python3 -c 'import json,sys; d=json.load(sys.stdin); assert any(r["recordId"]=="smoke-test-record" for r in d["records"]), "test record missing from pull"; print("smoke record found in pull: OK")'

echo "== POST /v1/feedback =="
curl -sS -X POST "$BASE_URL/v1/feedback" \
  -H 'Content-Type: application/json' \
  -d '{"app":"pickbank","category":"smoke-test","message":"smoke test feedback, please ignore"}' | jq_or_cat

echo "== DELETE /v1/auth/account (clean up the throwaway user) =="
curl -sS -X DELETE "$BASE_URL/v1/auth/account" \
  -H "Authorization: Bearer $TOKEN" | jq_or_cat

echo "SMOKE OK"
