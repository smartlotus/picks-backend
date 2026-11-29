#!/usr/bin/env bash
# pg_dump backup for picks-backend. The Free tier has no automated backups
# and Prisma Postgres cannot yet restore to an earlier point in time, so
# take one after any schema change and weekly while the apps are in use.
# The iOS apps stay the primary copy of user data (local-first); this is
# the server-side safety net.
#
# Usage:
#   DATABASE_URL='postgres://...' bash scripts/backup.sh
#   # or put DATABASE_URL in .env (gitignored, never commit it) and run:
#   bash scripts/backup.sh
#
# The deployed connection string lives in the Prisma console
# (project picks-backend -> database). Backups land in backups/ (gitignored).
set -euo pipefail

cd "$(dirname "$0")/.."

if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi

: "${DATABASE_URL:?DATABASE_URL is not set — paste the connection string from the Prisma console, or add it to .env (never commit it)}"
command -v pg_dump >/dev/null || {
  echo "pg_dump not found — install the PostgreSQL client tools first" >&2
  exit 1
}

mkdir -p backups
OUT="backups/picks-backend-$(date +%F-%H%M).sql"
pg_dump "$DATABASE_URL" > "$OUT"
echo "backup written: $OUT ($(du -h "$OUT" | cut -f1))"
