#!/usr/bin/env bash
# Starts this server on an empty database and runs contracts/live.mjs on it.
#   PGPASSWORD=... PGURL=postgres://user@127.0.0.1:5432/an_empty_test_database server/test-live.sh
# The database must be empty and made for this: the schema is loaded into it.
set -euo pipefail
cd "$(dirname "$0")"
: "${PGURL:?Set PGURL to an empty test database}"
psql "$PGURL" -v ON_ERROR_STOP=1 -q -f schema.sql
for m in migrations/*.sql; do psql "$PGURL" -v ON_ERROR_STOP=1 -q -f "$m"; done
export PORT="${PORT:-3911}" DATABASE_URL="$PGURL" OPENAI_API_KEY= ANTHROPIC_API_KEY=
node --import tsx index.ts & server=$!
trap 'kill $server 2>/dev/null || true' EXIT
for _ in $(seq 50); do curl -sf "localhost:$PORT/health" >/dev/null && break; sleep 0.2; done
token() {
  curl -sf "localhost:$PORT/v1/auth/signup" -H 'Content-Type: application/json' \
    -d "{\"email\":\"$1@example.com\",\"password\":\"made-up-password\",\"name\":\"$1\",\"org_name\":\"$1 test\"}" |
    node -pe 'const r = JSON.parse(require("fs").readFileSync(0)); typeof r.token === "string" ? r.token : r.token.raw ?? r.api_token'
}
MNUERON_TEST_TOKEN_A=$(token alice) MNUERON_TEST_TOKEN_B=$(token bob) MNUERON_TEST_URL="http://localhost:$PORT" node ../contracts/live.mjs
