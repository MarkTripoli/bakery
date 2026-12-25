# Worktree dev stack

How to bring up the API, a database and the web app from one git worktree, run a
browser spec against them, and tear everything down. CI does the same thing in
the `full / web shell browser` job of `.github/workflows/ci.yml`; this is that
recipe for a laptop or a shared host.

Use it when a check needs a real server: a Playwright case with
`BAKERY_REAL_API=1`, an auth flow, or a request the fixtures do not stub. On a
shared host keep to the host's limit on concurrent stacks, start only one, and
tear it down the moment you have the evidence.

## 1. Names, ports and scratch files

Everything below is derived from the worktree, so two worktrees on one host
never share a container, a port or a file. Run all six steps in one shell, from
the worktree root.

```bash
STACK="bakery-dev-$(basename "$PWD" | tr -c 'A-Za-z0-9\n' -)"   # e.g. bakery-dev-rig-559-recovery
SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/$STACK.XXXXXX")"          # logs and the API pid
read PG WEB SERVER < <(node -e 'const n=require("net");const s=[1,2,3].map(()=>n.createServer());let p=[],i=0;const next=()=>i<3?s[i].listen(0,"127.0.0.1",()=>{p.push(s[i].address().port);i++;next()}):(console.log(p.join(" ")),s.forEach(x=>x.close()));next()')
```

Never use the fixed ports 5173 or 8000: another stack or a leaked dev server may
hold them. The three sockets stay open until all three ports are read, so they differ.

## 2. A database

Any PostgreSQL 18. A throwaway container named for the worktree:

```bash
docker run -d --name "$STACK-pg" -e POSTGRES_USER=postgres \
  -e POSTGRES_PASSWORD=bakery-ci-postgres -p "127.0.0.1:$PG:5432" postgres:18-alpine@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71
until docker exec "$STACK-pg" psql -U postgres -Atqc 'select 1' >/dev/null 2>&1; do sleep 1; done
docker exec "$STACK-pg" psql -U postgres -Atq \
  -c "CREATE ROLE bakery LOGIN PASSWORD 'bakery-ci-bakery'" \
  -c "CREATE ROLE bakery_app LOGIN PASSWORD 'bakery-ci-app'" \
  -c "CREATE DATABASE bakery OWNER bakery" \
  -c "GRANT CONNECT ON DATABASE bakery TO bakery_app"
```

## 3. Environment

```bash
export BAKERY_ENV=test BAKERY_SERVER_HOST=127.0.0.1
export BAKERY_WEB_PORT=$WEB BAKERY_SERVER_PORT=$SERVER
export BAKERY_PUBLIC_BASE_URL=http://127.0.0.1:$WEB
export BETTER_AUTH_SECRET=$(head -c 48 /dev/zero | tr '\0' x)
export DATABASE_URL=postgres://bakery:bakery-ci-bakery@127.0.0.1:$PG/bakery
export BAKERY_APP_DATABASE_URL=postgres://bakery_app:bakery-ci-app@127.0.0.1:$PG/bakery
```

## 4. Migrate, start the API, seed the admin

From the worktree root (run `pnpm install --frozen-lockfile` first in a fresh worktree):

```bash
pnpm migrate
(cd apps/server && exec bash scripts/run-main.sh > "$SCRATCH/server.log" 2>&1) &
echo $! > "$SCRATCH/server.pid"
for i in $(seq 1 90); do curl -fsS "http://127.0.0.1:$SERVER/health/ready" >/dev/null && break; sleep 1; done
WEB_AUTH_SEED_PASSWORD=Browser-Admin-Passw0rd-1 node --import ./scripts/node-test/register.mjs \
  tests/helpers/web-auth-seed.ts browser-admin@example.test
```

### Owner maintenance: storage purges

An Admin "Delete forever" of a record-area file only queues a request; the
bytes are cleared by the `storage-purges` task, which connects with
`DATABASE_URL` as the database owner (the API holds only the runtime role).

- Schedule: the `storage-purges` service in `infra/compose.yaml` runs it
  every 600 seconds after `migrate` succeeds. The server image runs it once
  with `bash infra/railway/server-entrypoint.sh storage-purges`, for an
  external cron.
- By hand, after section 3's exports: `pnpm --filter @bakery/server storage-purges`.
  It prints `{"completed":N,"versionsPurged":M}`. Run as any role other than
  the owner it fails with AUTH_FORBIDDEN and changes nothing.

The `trace-retention` task removes Inngest workflow traces older than
`BAKERY_TRACE_RETENTION_DAYS` (default 7) from the `inngest` database, using
`BAKERY_INNGEST_DATABASE_URL`. The `trace-retention` service in
`infra/compose.yaml` runs it every six hours; `bash infra/railway/server-entrypoint.sh trace-retention`
runs it once. It prints `rowsDeleted`, `tablesTrimmed`, `traceBytesRemaining`
and `databaseBytes`, which is the size report. It skips with zeros while a
backup, restore or update holds the installation.

The `agent-releases` task reads each coding agent's latest release from npm and
stores it, so a machine page can offer Update. It connects with `DATABASE_URL`
as the database owner.

- Schedule: the `agent-releases` service in `infra/compose.yaml` runs it every
  six hours after `migrate` succeeds. The server image runs it once with
  `bash infra/railway/server-entrypoint.sh agent-releases`, for an external cron.
- By hand: `pnpm --filter @bakery/server agent-releases`. It prints
  `{"checked":N,"recorded":M}`. An agent npm cannot answer for keeps its last
  recorded version.

## 5. Run a browser spec

Playwright starts the Vite dev server itself (`pnpm dev` on `$BAKERY_WEB_PORT`).
Chromium must be installed once (`pnpm exec playwright install chromium`).

```bash
BAKERY_REAL_API=1 pnpm --dir apps/web exec playwright test tests/shell.spec.ts \
  -g "/settings/security renders one h1" --project=desktop --reporter=line --workers=1
```

A failing case leaves `artifacts/ui-baseline/test-results/<case>/` with
`error-context.md` (the page snapshot) and `trace.zip`. The trace's network
files (`0-trace.network`, `1-trace.network`) list every request with its
status, which shows an endpoint a fixture forgot to stub (it reaches the real API
with no session cookie and answers 401).

### Evidence stills

When a change touches visible UI (a path under `apps/web/src` that is not a
test, story or `.d.ts` file), the check step runs the changed specs with
`BAKERY_STILLS_DIR` set to `artifacts/ui-baseline/stills` in the worktree. The
directory is emptied first. `apps/web/tests/helpers/stills.ts` writes
`<name>-<desktop|phone>-<light|dark>.png` there, and `playwright.config.ts`
sizes the `desktop` project 1440x900 and the `mobile` project 390x844 while the
variable is set. The check output lists each PNG with its sha256 at the head
commit. By hand: `BAKERY_STILLS_DIR=$PWD/artifacts/ui-baseline/stills` before the
command in section 5.

The PNGs are hosted on the orphan branch `pr-evidence` under
`pr-<PR number>/<short head sha>/` (a new commit, never a force-push, never
`main`). The PR description's Evidence section links each one as a
`raw.githubusercontent.com` URL pinned to the full sha of that `pr-evidence`
commit; `stillsEvidenceSection` in
`apps/server/src/modules/delivery/pr-evidence-stills.ts` builds it.

### Image thumbnails and video posters

The probe makes a thumbnail for each image it describes, by running
`/usr/bin/vips` inside the same systemd unit that measures the file, and a
poster for each mp4, quicktime or webm video, by running `/usr/bin/ffmpeg` the
same way. Install both once on a host that runs the probe (Debian and Ubuntu:
`sudo apt-get install libvips-tools ffmpeg`; the server image already has
them). Without it, or where
`systemd-run --user` is unavailable, `GET /v1/storage/files/{id}/thumbnail`
answers 404 and the file listing reports `thumbnailState` as `pending` until the
probe answers, then `none`. Nothing decodes an image inside the server process.

## 6. Tear down

The API is started with `exec`, and `run-main.sh` itself execs the exec boundary
launcher that runs `node`, so the pid in the file is that launcher. Backgrounding
the whole `cd ... && bash ...` list instead would record a subshell and leave
`node` running after the kill.

```bash
kill "$(cat "$SCRATCH/server.pid")" 2>/dev/null
docker rm -fv "$STACK-pg"
rm -rf "$SCRATCH"
```

Check that nothing of yours survives: `pgrep -af 'src/main.ts|vite --host'`. A
Vite dev server left on a fixed port by a killed run makes the next run's web
server fail to start.

## The full compose stack

For the worker, Inngest and Redis as well (recovery and end-to-end proofs), start
the compose stack with one command from the worktree root:

```bash
scripts/dev-stack.sh up                       # postgres, redis, inngest, server
scripts/dev-stack.sh up dispatcher worker     # the same plus any services named
set -a; . "$(scripts/dev-stack.sh env)"; set +a
WEB_AUTH_SEED_PASSWORD=Browser-Admin-Passw0rd-1 node --import ./scripts/node-test/register.mjs \
  tests/helpers/web-auth-seed.ts browser-admin@example.test
BAKERY_REAL_API=1 pnpm --dir apps/web exec playwright test tests/shell.spec.ts \
  -g "/settings/security renders one h1" --project=desktop --reporter=line --workers=2
scripts/dev-stack.sh down
```

`up` names the compose project after the worktree (`bakery-dev-<folder>`, or
`BAKERY_STACK_PROJECT`), picks free ports for Postgres, Inngest, the API and the
web server, writes them with a fresh `BETTER_AUTH_SECRET` and both database URLs
to an env file (kept only while the project has a running container), runs the server as `id -u`:`id -g`, adds the AppArmor overlay
when the host needs it (next section), and waits until `/health/ready` answers
200. On a failure it prints the migrate and server logs. `down` removes the
containers, the volumes and the env file. The same commands work through
`bin/desktop-run cmd` and `bin/agx32-run cmd`.

Every container that mounts the worktree must be able to read it, so the
worktree and its parents need at least `0755`: `migrate` runs as uid 1000, and a
`0700` folder owned by another uid fails with "Cannot find module". With
compose directly, set `BAKERY_SERVER_UID` and `BAKERY_SERVER_GID` to `id -u`
and `id -g` on a host whose user is not uid 1000.

If the default Docker socket is denied, look for a rootless engine in the user
session (`systemctl --user cat <engine>.service`) and set `DOCKER_HOST`; see
`learnings/ephemeral-worktree-stack.xml`.

### When Redis stalls on a slow disk

A slow disk can stop Redis from answering for several seconds. Inngest then
exited with `error leasing partition: i/o timeout`, and no workflow step could
start until it was back (#2442). `infra/compose.yaml` therefore adds
`write_timeout=70s` to the address Inngest gets in `--redis-uri`, so Inngest
waits for Redis instead of exiting. 70 seconds is above the longest freeze seen,
56 seconds. A longer silence can still stop Inngest, and a Redis that has hung
for good is noticed later than before.

Raising the timeout is the smallest change and keeps what Redis writes to disk
as it was. The alternatives were not chosen:

- A faster restart: Inngest would still stop.
- Snapshots only (`--appendonly no`): a Redis crash could lose queued work.
- No persistence, or `/data` in memory: a normal restart would lose queued runs.

Redis durability is unchanged. A power cut can lose about 1 second of queued
work, or about 2 seconds or more when the disk is slow, both today and with this
change. A normal restart loses nothing. The figures are estimates from general
Redis behaviour with `--appendfsync everysec`, not measurements of this stack.

The production stack does not change.

### Hosts that restrict user namespaces (Ubuntu 24.04 and later)

When `/proc/sys/kernel/apparmor_restrict_unprivileged_userns` reads `1`, the
server's exec boundary cannot start and the server exits 70. Install the profile
under `/etc/apparmor.d` and load it (and again after it changes), then add the
overlay to every compose command for that host:

```bash
sudo install -m 0644 infra/exec-boundary/apparmor/bakery-server /etc/apparmor.d/bakery-server
sudo apparmor_parser -r -W /etc/apparmor.d/bakery-server
docker compose --project-name <project> -f infra/compose.yaml -f infra/compose.apparmor.yaml up -d --wait server
```

The profile allows user namespaces and the mounts the boundary makes, for the
server container only. Docker refuses to start the container if the profile is
not loaded. `scripts/dev-stack.sh up` checks for the profile before it builds
anything and stops with `STACK_APPARMOR_PROFILE_MISSING` and the two `sudo`
lines above; loading it is the one step per host that needs root.
