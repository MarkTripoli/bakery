set -u
N=c1916-pg; P=55916
docker rm -fv $N >/dev/null 2>&1 || true
docker run -d --name $N -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=bakery-ci-postgres -p 127.0.0.1:$P:5432 postgres:16-alpine -c fsync=off -c synchronous_commit=off -c full_page_writes=off >/dev/null
for i in $(seq 1 90); do docker exec $N psql -h 127.0.0.1 -U postgres -d postgres -Atqc "select 1" >/dev/null 2>&1 && break; sleep 2; done
q(){ docker exec $N psql -h 127.0.0.1 -U postgres -d postgres -Atqc "$1" >/dev/null; }
q "CREATE ROLE bakery LOGIN PASSWORD 'bakery-ci-bakery'"; q "CREATE ROLE bakery_app LOGIN PASSWORD 'bakery-ci-app'"; q "CREATE DATABASE bakery OWNER bakery"; q "GRANT CONNECT ON DATABASE bakery TO bakery_app"
E=$(mktemp -d)
export DATABASE_URL=postgres://bakery:bakery-ci-bakery@127.0.0.1:$P/bakery BAKERY_APP_DATABASE_URL=postgres://bakery_app:bakery-ci-app@127.0.0.1:$P/bakery BAKERY_ADMIN_DATABASE_URL=postgres://postgres:bakery-ci-postgres@127.0.0.1:$P/bakery BAKERY_TEST_DATABASE_ALLOW_REMOTE_RESET=1 BAKERY_TEST_DATABASE_RESET_CONFIRMATION=RESET_BAKERY_TEST_DATABASE BETTER_AUTH_SECRET=$(head -c 36 /dev/urandom | base64) BAKERY_CODEX_AUTH_SOURCE_DIR=$E CODEX_HOME=$E
pnpm test:integration "$@"; rc=$?
docker rm -fv $N >/dev/null 2>&1
exit $rc
