# #1425 worker served by the Bakery server: end-to-end proof

Branch rig/1425-server-served-worker. Started at head 3fe9ccca7; fixes landed as 85917214b (pushed).
Host: Linux, Node 24.23.0. Stack: own postgres container `bk1425-pg` (postgres:18-alpine), API via
`apps/server/scripts/run-main.sh` on 127.0.0.1:36237, Vite on 127.0.0.1:38907,
BAKERY_PUBLIC_BASE_URL=http://localhost:38907, BAKERY_WORKER_BUILD_DIR=<worktree>/.worker-build,
BAKERY_SECRETS_KEY_FILE = 32 random bytes (key A), BAKERY_SECRETS_KEY_ID=proof-key-1.
Machine: privileged container `bk1425-box` (bakery-native-systemd:trixie + bubblewrap, git, iproute2, sudo,
Node 24 at /usr/bin/node), systemd as PID 1, user `dev` with sudo, on its own docker network.
The box has no DNS and no outbound internet (`getent hosts github.com` exit 2, `curl https://github.com` exit 28),
so every byte it installed came from the Bakery server. The host firewall drops container-to-host traffic, so the
box reaches the server through a reverse TCP relay (host dials into the box; the box listens on localhost:38907).

| step | command | exit | result |
| --- | --- | --- | --- |
| build A | `pnpm worker:build` | 0 | .worker-build/bakery-worker, 0.0.0-build.3fe9ccca7244 |
| migrate | `pnpm migrate` | 0 | |
| manifest | `curl /v1/worker/build/manifest.json` | 200 | keyId build-102bed9e33508493, release 0.0.0-build.3fe9ccca7244 (needed fix 1) |
| link as root | Add machine command | 2 | "Run setup as an ordinary user, not as root" (expected refusal) |
| link | `script -q -T link.timing link.transcript -c "npx -y http://localhost:38907/v1/worker/link.tgz link --server http://localhost:38907 --code <code>"` as dev | 0 | "Installed worker 0.0.0-build.3fe9ccca7244 / Service started / Connected to Bakery" |
| pin | `cat /var/lib/bakery-worker/trust/build-trust.json` | 0 | serverOrigin http://localhost:38907, keyId build-102bed9e33508493 |
| unit | `systemctl cat bakery-worker` | 0 | ExecStart=/var/lib/bakery-worker/bakery-worker-start |
| Ready | `GET /v1/workers` | 200 | connectivity online, readiness ready, workerVersion 0.0.0-build.3fe9ccca7244 (needed fix 2) |
| build B | throwaway edit (log field proofBuild:"B"), build-worker-release.ts --release 0.0.0-build.b0000000000b | 0 | reverted with git checkout |
| update to B | copy B into build dir, restart server only | - | worker logged "switching to the Bakery server's worker build", exit 75, systemd restart, new process logs proofBuild "B"; API workerVersion 0.0.0-build.b0000000000b, state current, ~13 s after server ready |
| 4a tamper | append bytes to releases/<B>/bakery-worker, `systemctl restart` | - | starter rolled back to A; API state rolled_back target B |
| 4a both tampered | tamper A too, restart | 65 | "The Bakery worker build on this machine does not match its signed record, so it was not started"; RestartPreventExitStatus stops retries. A restored by truncate afterwards |
| 4b key change | serve 0.0.0-build.c0000000000c, restart server with secrets key B (keyId build-b672da82643a7df8) | - | machine stays on 3fe9ccca7244; API state key_changed "Link this machine again to get updates"; journal "The Bakery server signing key changed: link this machine again to get updates" |
| 4c crash build | main() throws (version d0000000000d), serve with key A | - | exit 75 to D, D exits 1 twice (WORKER_START_FAILED), third start rolled back to A; API rolled_back target d0000000000d, NRestarts 3 |
| unit tests | `pnpm test:unit tests/unit/serve-the-servers-own-worker-build_test.ts tests/unit/start-script-run-grants_test.ts` | 0 | 14 pass |
| gates | `pnpm fmt` / `pnpm lint` / `pnpm typecheck` / `deno check <test file>` | 0/0/0/0 | |

Not proven: waiting for idle while an attempt runs (the box had no coding agent, so it was always idle);
the transient states waiting_for_idle/downloading/restarting (the update finished between 5 s API polls;
only current, rolled_back and key_changed were observed). Two version labels were hand-set because
`pnpm worker:build` names a build by HEAD, so an uncommitted change gives the same version as the clean build.

Files: step2-link-build-A/ (transcript + timing, box state, unit, API, journal, the 500 before fix 2),
step3-update-to-B/, step4a-tamper/, step4b-key-changed/, step4c-crash-rollback/, screens/ (1440x900 and 390x844),
video/ (machines-update-2.* is the clean A to B run; machines-update.* spans the server restart), server.log.
