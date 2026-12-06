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

## Draft import worker

The draft import worker turns untrusted collaboration bytes into a draft. It runs in its own Node process for every request, and the server talks to it only over stdin and stdout.

- The server starts it through one of two fixed launchers. `infra/server-exec/draft-systemd.sh` (the default) runs it in a transient systemd unit with memory, task, CPU, runtime and network limits. `infra/draft-worker/launch.sh` (containers without systemd) runs it under `prlimit` with V8 heap and WebAssembly page caps.
- Both launchers start Node with `--permission` and four read grants: the worker module, `drafts.ts`, and the `loro-crdt` package (its link and the folder it resolves to). Nothing else is granted: no writes, child processes, worker threads, addons, WASI or inspector.
- Both clear the environment. The process launcher passes only `HOME` and `NO_COLOR`.
- The process launcher runs the worker in its own network namespace and host-name namespace (`unshare --map-root-user --net --uts`, host name `bakery-draft-worker`). It refuses to start (exit 70) if it cannot create them.
- The systemd launcher runs only when its parent is a Node binary, and uses that binary for the worker. The process launcher pins `/usr/local/bin/node`, the image's Node.
- The worker checks at start-up that the permission model is active and that every scope above is refused. If not, it exits before reading any input, and the server answers with the existing unavailable error (503). A launcher that cannot find the worker or the `loro-crdt` package exits the same way.

## Launcher scripts

The fixed launchers in `infra/server-exec` pin the runtime by reading the parent's executable. They now accept the Node binary that runs the server instead of the Deno binary, and pass Node's permission flags instead of Deno's.
