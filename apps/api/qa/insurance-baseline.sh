#!/usr/bin/env bash
# An isolated installation per example. Never use the application's DATABASE_URL.
set -euo pipefail
cd "$(dirname "$0")/.."
pg=
pdf=
cleanup() {
  if [[ -n "$pdf" ]]; then docker stop -t 2 "$pdf" >/dev/null; fi
  if [[ -n "$pg" ]]; then docker stop -t 2 "$pg" >/dev/null; fi
}
trap cleanup EXIT
password=$(node -p 'crypto.randomUUID()')
pg=$(docker run -d --rm -e "POSTGRES_PASSWORD=$password" -p 127.0.0.1::5432 postgres:16-alpine)
pdf=$(docker run -d --rm -p 127.0.0.1::3000 gotenberg/gotenberg:8)
for attempt in {1..60}; do
  if docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then break; fi
  sleep 0.5
done
for name in ngn usd sale; do docker exec "$pg" createdb -U postgres "ins01_$name"; done
for name in setup restore; do docker exec "$pg" createdb -U postgres "ins02_$name"; done
for name in books restore; do docker exec "$pg" createdb -U postgres "ins03_$name"; done
for name in policies restore; do docker exec "$pg" createdb -U postgres "ins04_$name"; done
for name in collections restore; do docker exec "$pg" createdb -U postgres "ins05_$name"; done
for name in commission restore; do docker exec "$pg" createdb -U postgres "ins06_$name"; done
for name in transfers restore; do docker exec "$pg" createdb -U postgres "ins07_$name"; done
for name in corrections restore; do docker exec "$pg" createdb -U postgres "ins08_$name"; done
for name in reconciliation restore; do docker exec "$pg" createdb -U postgres "ins09_$name"; done
for name in delivery restore; do docker exec "$pg" createdb -U postgres "ins10_$name"; done
docker exec "$pg" createdb -U postgres ins11_reports
docker exec "$pg" createdb -U postgres demo_test
docker exec "$pg" createdb -U postgres member_limit_test
for name in general mixed fresh dump; do docker exec "$pg" createdb -U postgres "ins12_$name"; done
export INS12_PG_CONTAINER="$pg"
export INS01_POSTGRES="postgres://postgres:$password@$(docker port "$pg" 5432/tcp)"
export INS01_GOTENBERG="http://$(docker port "$pdf" 3000/tcp)"
if [[ "${1:-}" == --release ]]; then
  pnpm exec vitest run src/insurance-baseline.test.ts src/insurance-release.test.ts -t INS12
  exit
fi
pnpm exec vitest run src/member-limit.test.ts src/demo.test.ts src/insurance-baseline.test.ts src/insurance-examples.test.ts src/insurance-setup.test.ts src/insurance-books.test.ts src/insurance-policies.test.ts src/insurance-collections.test.ts src/insurance-commission.test.ts src/insurance-transfers.test.ts src/insurance-corrections.test.ts src/insurance-reconciliation.test.ts src/insurance-delivery.test.ts src/insurance-reports.test.ts src/insurance-release.test.ts
