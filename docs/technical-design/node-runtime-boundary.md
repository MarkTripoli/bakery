# Node.js 24 runtime for the server and worker (#139)

This records the design change #139 makes to how the server and the worker start
their isolated child processes. It covers the runtime boundary only; the port of
everyday file, process and environment calls is mechanical and lives in the
commits.

## What changes

Under Deno, each isolated child (the draft import worker, the artifact probe
worker, the repository inspection child and the plugin job children) was started
as `deno run` with per-process permission flags. Node 24 has a permission model
too, but it covers fewer things: file reads and writes, starting child
processes, worker threads, native addons and WASI. It has no network or
environment scoping.

So the boundary now has two layers, each owning what it can enforce:

| concern                                   | owner after #139                                                                                                                  |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| file reads and writes                     | `node --permission` with `--allow-fs-read` and `--allow-fs-write` pinned to the same paths the Deno flags named                   |
| starting processes, threads, addons, WASI | `node --permission`, granting `--allow-child-process` only to processes that start children themselves; the API server is not one |
| network                                   | the operating system unit the child already runs in (systemd `PrivateNetwork=yes` and `RestrictAddressFamilies`), not the runtime |
| environment                               | the parent passes an explicit, cleared environment to each child, as it already does                                              |
| cgroup access in the worker               | the existing broker process, called directly instead of through a runtime preload                                                 |

## Fail closed

A child starts only when both layers are present. If the host cannot provide the
operating system boundary, or the Node binary does not report an active
permission model, the draft or probe run refuses to start with a Bakery reason
the person can read. There is no fallback to running without either layer.

## Tests

Every check the security lane makes against the Deno boundary keeps an
equivalent check against the new one: file access outside the granted paths,
starting a process, reading the environment, network access and module loading.
Checks that asserted Deno's own permission error now assert Node's
`ERR_ACCESS_DENIED` or the operating system refusal.

## Launcher scripts

The fixed launchers in `infra/server-exec` pin the runtime by reading the parent's executable. They now accept the Node binary that runs the server instead of the Deno binary, and pass Node's permission flags instead of Deno's.
## Draft import worker

The draft import worker turns untrusted collaboration bytes into a draft. It
runs in its own Node process for every request, and the server talks to it only
over stdin and stdout.

- The server starts it through one of two fixed launchers.
  `infra/server-exec/draft-systemd.mjs` (the default) runs it in a transient
  systemd unit with memory, task, CPU, runtime and network limits.
  `infra/draft-worker/launch.sh` (containers without systemd) runs it under
  `prlimit` with V8 heap and WebAssembly page caps.
- Both launchers start Node with `--permission` and four read grants: the worker
  module, `drafts.ts`, and the `loro-crdt` package (its link and the folder it
  resolves to). Nothing else is granted: no writes, child processes, worker
  threads, addons, WASI or inspector.
- Both clear the environment. The process launcher passes only `HOME` and
  `NO_COLOR`.
- The process launcher runs the worker through the shared exec boundary,
  `infra/exec-boundary/launch.sh`, with a read-only root, no network and its own
  host name (`--ro-root --no-net --hostname bakery-draft-worker`). It refuses to
  start (exit 70) when the boundary is missing or cannot be set up.
- The systemd launcher runs the worker through the same boundary inside its unit
  (`--ro-root --hostname bakery-draft-worker`). The unit already gives the
  worker no network, so the boundary does not set up a second one there, and the
  launcher exits 70 when the boundary is missing.
- The systemd launcher runs only when its parent is a Node binary, and uses that
  binary for the worker. The process launcher pins `/usr/local/bin/node`, the
  image's Node.
- The worker checks at start-up that the permission model is active and that
  every scope above is refused. If not, it exits before reading any input, and
  the server answers with the existing unavailable error (503). A launcher that
  cannot find the worker or the `loro-crdt` package exits the same way.

## Launcher scripts

The fixed launchers in `infra/server-exec` pin the runtime by reading the
parent's executable. They now accept the Node binary that runs the server
instead of the Deno binary, and pass Node's permission flags instead of Deno's.

## API server and dispatcher grants

`apps/server/scripts/run-main.sh` starts the API server with
`node --permission`. `infra/railway/server-entrypoint.sh` starts the dispatcher
the same way, and `infra/server-exec/dispatch.sh` starts the dispatch module
with read access only. Each Deno grant maps as follows.

| Deno grant                                                                                                                                                     | after #139                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--allow-read` (bundled skills, repository check folder, skill file root, secrets key file, identity fixture file, artifact data folder, trusted repositories) | `--allow-fs-read` for the same paths, plus the repository root, because Node needs read access to load the server's own modules                                                                                                                                                                                 |
| `--allow-write` (repository check folder, skill file root)                                                                                                     | `--allow-fs-write` for the same paths                                                                                                                                                                                                                                                                           |
| `--allow-run=$run_grant` (`git.sh`, `draft-systemd.sh`, `artifact-probe.sh`, `/usr/bin/stat`) | no `--allow-child-process`, so the server can start no process at all, its own runtime included. `run-main.sh` also starts Node through `infra/exec-boundary/launch.sh` in closed mode, where only Node is bound. Everything the server needs run goes through the exec broker, outside the boundary |
| `--allow-env`                                                                                                                                                  | the script clears the environment with `env -i`, and the boundary passes on only the names in its allowlist                                                                                                                                                                                                     |
| `--allow-net`                                                                                                                                                  | no runtime grant; network is left to the container                                                                                                                                                                                                                                                              |
| `--allow-sys=uid,statfs,osRelease`                                                                                                                             | no Node equivalent, so Node always allows these. They covered reading the user id (checks that a scratch folder belongs to the server), file system usage (artifact capacity warnings and pauses), and the kernel release, which no server code reads after the port                                            |

The artifact probe launcher grants its worker read access to the repository root
plus the one file it is asked to describe, write access only to the canary for
the filesystem self-test, and no network grant. Its network is closed by the
systemd unit.

A probe request that asks for a thumbnail also gets `--allow-child-process`,
and only that request does. The worker uses it to start `/usr/bin/vips`
(Debian package `libvips-tools`) once, on the file it is already allowed to
read, for a JPEG of at most 320 pixels on a side. The worker refuses pictures
over 64 million pixels or 16384 pixels on a side before it starts the tool, and
the unit's memory, task and time limits bound it. Where the unit cannot run, the
picture has no thumbnail and the server decodes nothing itself.

A video gets a poster the same way: the worker starts `/usr/bin/ffmpeg` (Debian
package `ffmpeg`) once, with `-protocol_whitelist file`, one thread and a
forced input container, to decode one frame into a JPEG of at most 320 pixels on
a side. A video over 64 MiB is not read into the worker's memory: the server
copies it in 8 MiB chunks into the probe spool directory, checks its digest, asks
the sandbox for a poster only, and removes the copy. Videos over 1 GiB get no
poster.

## API server exec boundary

The boundary binds read-only every path Node may read and writable every path it
may write, plus the host's name-resolution and certificate files. It gives the
server its own process list. If `bwrap` is missing, a listed path is missing or
the boundary fails a trial run, the script exits 70 before the server starts.
There is no fallback to starting without it.

Inside the boundary the server finds only Node, and Node's permission model
refuses every child process, Node itself included. Git, `stat`, `prlimit`, `timeout`, `env`, `systemd-run`, `systemctl`, `journalctl`, the user
bus, shells and the launcher files themselves are not there.

### Container

`apps/server/Dockerfile` is a Node 24 Debian slim image with Node at
`/usr/local/bin/node` and `bwrap`, `ldd`, `env`, `readlink`, `mktemp`, git and
`tini` under `/usr/bin`. It has no Deno and runs as uid 1000. The API starts
through `run-main.sh`. The compose `server` service runs as `1000:1000` with
every capability dropped, `no-new-privileges`, `systempaths=unconfined` (so
`bwrap` can mount a fresh `/proc`) and the seccomp profile
`infra/exec-boundary/seccomp.json`, which adds only what `bwrap`'s user
namespace needs. Draft workers in container mode use the same profile. Hosts
that enforce AppArmor may also need `apparmor=unconfined`; that is untested.

### Exec broker

The server still needs git, the draft systemd launcher, the artifact probe, the
folder-ownership check on a trusted repository and the plugin typecheck.
`run-main.sh` starts `infra/server-exec/broker.mjs` with Node before the
boundary, outside it, and binds only its socket into the boundary
(`BAKERY_SERVER_EXEC_BROKER`). The socket is mode 600 in the private check
folder.

- A request is one JSON line, `{"launcher": ..., "args": [...]}`, and nothing
  else. The launcher must be `git`, `draft-systemd`, `artifact-probe`,
  `draft-worker`, `repository-ancestors` or `plugin-typecheck`.
- Each launcher has a fixed argument schema: git takes one of its named
  operations, an absolute directory and the operands that operation takes
  (object ids, object types, a remote and ref); draft-systemd takes
  `run <uuid> <1-30>`, `manager-version`, or one unit operation with a uuid;
  artifact-probe takes a uuid and an optional absolute `--spool-dir`;
  draft-worker takes one uuid and runs `infra/draft-worker/launch.sh`, the
  process-mode worker launcher, directly; repository-ancestors takes one
  absolute path and runs `/usr/bin/stat` on its parent folders;
  plugin-typecheck takes one `bakery-plugin-check-*` folder and runs the
  TypeScript compiler on it in a closed boundary that holds only the compiler
  and that folder, read-only, with no network.
- Anything else is refused with `BROKER_LAUNCHER_UNKNOWN`,
  `BROKER_ARGUMENTS_INVALID` or `BROKER_REQUEST_INVALID`, and nothing runs. The
  server reads a refusal as exit 64.
- An accepted request runs `<node> <launcher>.mjs <args>` with no shell, cwd `/`
  and a fixed environment (`PATH`, `LC_ALL`, `HOME`, `XDG_RUNTIME_DIR`). Stdin
  is passed through; stdout, stderr and the exit come back as frames. Closing
  the connection kills the launcher's process group.
- Fail closed: if the broker does not come up within 5 seconds, `run-main.sh`
  exits 70. If the socket is missing at call time the server reports the
  launcher unavailable; a lost connection reads as exit 70.
- The broker stops when `run-main.sh`'s process is gone.

The tests run a probe inside the same boundary: shells, git, systemd tools, the
wrappers, an unlisted binary and the launcher files are all refused, and the
broker answers a shell request and a wrong argument with its refusal codes.
