# Node.js 24 runtime for the server and worker (#139)

This records the design change #139 makes to how the server and the worker start their isolated child processes. It covers the runtime boundary only; the port of everyday file, process and environment calls is mechanical and lives in the commits.

## What changes

Under Deno, each isolated child (the draft import worker, the artifact probe worker, the repository inspection child and the plugin job children) was started as `deno run` with per-process permission flags. Node 24 has a permission model too, but it covers fewer things: file reads and writes, starting child processes, worker threads, native addons and WASI. It has no network or environment scoping.

So the boundary now has two layers, each owning what it can enforce:

| concern | owner after #139 |
| --- | --- |
| file reads and writes | `node --permission` with `--allow-fs-read` and `--allow-fs-write` pinned to the same paths the Deno flags named |
| starting processes, threads, addons, WASI | `node --permission`, granting `--allow-child-process` only to the processes that start children today |
| network | the operating system unit the child already runs in (systemd `PrivateNetwork=yes` and `RestrictAddressFamilies`), not the runtime |
| environment | the parent passes an explicit, cleared environment to each child, as it already does |
| cgroup access in the worker | the existing broker process, called directly instead of through a runtime preload |

## Fail closed

A child starts only when both layers are present. If the host cannot provide the operating system boundary, or the Node binary does not report an active permission model, the draft or probe run refuses to start with a Bakery reason the person can read. There is no fallback to running without either layer.

## Tests

Every check the security lane makes against the Deno boundary keeps an equivalent check against the new one: file access outside the granted paths, starting a process, reading the environment, network access and module loading. Checks that asserted Deno's own permission error now assert Node's `ERR_ACCESS_DENIED` or the operating system refusal.

## Launcher scripts

The fixed launchers in `infra/server-exec` pin the runtime by reading the parent's executable. They now accept the Node binary that runs the server instead of the Deno binary, and pass Node's permission flags instead of Deno's.
## Draft import worker

The draft import worker turns untrusted collaboration bytes into a draft. It runs in its own Node process for every request, and the server talks to it only over stdin and stdout.

- The server starts it through one of two fixed launchers. `infra/server-exec/draft-systemd.mjs` (the default) runs it in a transient systemd unit with memory, task, CPU, runtime and network limits. `infra/draft-worker/launch.sh` (containers without systemd) runs it under `prlimit` with V8 heap and WebAssembly page caps.
- Both launchers start Node with `--permission` and four read grants: the worker module, `drafts.ts`, and the `loro-crdt` package (its link and the folder it resolves to). Nothing else is granted: no writes, child processes, worker threads, addons, WASI or inspector.
- Both clear the environment. The process launcher passes only `HOME` and `NO_COLOR`.
- The process launcher runs the worker in its own network namespace and host-name namespace (`unshare --map-root-user --net --uts`, host name `bakery-draft-worker`). It refuses to start (exit 70) if it cannot create them.
- The systemd launcher runs only when its parent is a Node binary, and uses that binary for the worker. The process launcher pins `/usr/local/bin/node`, the image's Node.
- The worker checks at start-up that the permission model is active and that every scope above is refused. If not, it exits before reading any input, and the server answers with the existing unavailable error (503). A launcher that cannot find the worker or the `loro-crdt` package exits the same way.

## Launcher scripts

The fixed launchers in `infra/server-exec` pin the runtime by reading the parent's executable. They now accept the Node binary that runs the server instead of the Deno binary, and pass Node's permission flags instead of Deno's.

## API server and dispatcher grants

`apps/server/scripts/run-main.sh` starts the API server with `node --permission`. `infra/railway/server-entrypoint.sh` starts the dispatcher the same way, and `infra/server-exec/dispatch.sh` starts the dispatch module with read access only. Each Deno grant maps as follows.

| Deno grant | after #139 |
| --- | --- |
| `--allow-read` (bundled skills, repository check folder, skill file root, secrets key file, identity fixture file, artifact data folder, trusted repositories) | `--allow-fs-read` for the same paths, plus the repository root, because Node needs read access to load the server's own modules |
| `--allow-write` (repository check folder, skill file root) | `--allow-fs-write` for the same paths |
| `--allow-run=$run_grant` (`git.sh`, `draft-systemd.sh`, `artifact-probe.sh`, `/usr/bin/stat`) | `--allow-child-process`, which Node cannot limit to named files. For now the server only starts those launchers through the fixed paths in `server-exec.ts`. The exec allowlist moves to an operating system launcher that is still to come, and the tests that pin `run_grant` stay unchanged until it lands |
| `--allow-env` | the launcher clears the environment with `env -i` and passes only the names in its allowlist |
| `--allow-net` | no runtime grant; network is left to the container |
| `--allow-sys=uid,statfs,osRelease` | no Node equivalent, so Node always allows these. They covered reading the user id (checks that a scratch folder belongs to the server), file system usage (artifact capacity warnings and pauses), and the kernel release, which no server code reads after the port |

The artifact probe launcher grants its worker read access to the repository root plus the one file it is asked to describe, write access only to the canary for the filesystem self-test, and no network grant. Its network is closed by the systemd unit.
