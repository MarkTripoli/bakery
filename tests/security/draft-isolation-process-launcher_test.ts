import { test } from "node:test";
import {
  assert,
  assertEquals,
  assertRejects,
  assertThrows,
} from "../helpers/assert.ts";
import {
  createDraftIsolation,
  createDraftWorkerLimiter,
  DraftIsolationError,
  type DraftWorkerLimiter,
} from "../../apps/server/src/modules/knowledge/draft-isolation.ts";
import { DRAFT_LIMITS } from "../../apps/server/src/modules/knowledge/drafts.ts";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { connect, createServer, type Server } from "node:net";
import { readDraftIsolationLauncher } from "../../packages/config/src/env.ts";
import { nodeBinary } from "../helpers/exec-broker.ts";
import {
  launcherCopy,
  type LauncherOptions,
} from "../helpers/draft-launcher.ts";
import { makeTempDir } from "../helpers/temp.ts";
import { chmod, readFile, rm, writeFile } from "node:fs/promises";
import process from "node:process";

/**
 * The longest total deadline the launcher's systemd backstop accepts: the
 * backstop is both budgets plus a second, capped at 30 s (issue 271), so a
 * deadline above this makes `createDraftIsolation` refuse the configuration
 * with SYSTEMD_BACKSTOP_OUT_OF_RANGE. "Lifted" in the memory cases below means
 * as far out as the configuration allows, never an unbounded 30 or 60 s.
 */
const LIFTED_DEADLINE_MS = 29_000 - DRAFT_LIMITS.workerStartupMs;

const fixture = (name: string) =>
  new URL(`../fixtures/draft-workers/${name}`, import.meta.url).pathname;

/** Runs `body` with an isolation that starts workers through a launcher copy. */
async function withLauncher<T>(
  options: LauncherOptions & { totalDeadlineMs?: number },
  body: (isolation: ReturnType<typeof createDraftIsolation>) => Promise<T>,
): Promise<T> {
  const copy = await launcherCopy(options);
  try {
    return await body(createDraftIsolation({
      launcher: "process",
      workerLauncherPath: copy.path,
      ...(options.totalDeadlineMs === undefined
        ? {}
        : { totalDeadlineMs: options.totalDeadlineMs }),
    }));
  } finally {
    await copy.cleanup();
  }
}

/** Shell lines that write the environment they run in to `file`. */
const record = (file: string) => `/usr/bin/env -0 > '${file}'`;

function variableNames(environ: string): string[] {
  return environ.split("\0").filter(Boolean).map((pair) =>
    pair.slice(0, pair.indexOf("="))
  );
}

type HostBoundary = {
  input: string;
  workerListenerReached(): boolean;
  hostListenerReached(): boolean;
  close(): Promise<void>;
};

async function listening(server: Server): Promise<number> {
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve())
  );
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("NO_PORT");
  }
  return address.port;
}

function hostHostname(): string {
  return execFileSync(nodeBinary(), [
    "--print",
    "require('node:os').hostname()",
  ], { encoding: "utf8" }).trim();
}

async function hostBoundary(): Promise<HostBoundary> {
  let hostReached = false;
  const hostListener = createServer((socket) => {
    hostReached = true;
    socket.destroy();
  });
  const connectPort = await listening(hostListener);
  const spare = createServer();
  const listenPort = await listening(spare);
  await new Promise<void>((resolve) => spare.close(() => resolve()));
  let workerReached = false;
  const knock = setInterval(() => {
    const socket = connect({ host: "127.0.0.1", port: listenPort });
    socket.once("connect", () => {
      workerReached = true;
      socket.destroy();
    });
    socket.once("error", () => socket.destroy());
  }, 100);
  return {
    input: JSON.stringify({
      hostname: hostHostname(),
      connectPort,
      listenPort,
    }),
    workerListenerReached: () => workerReached,
    hostListenerReached: () => hostReached,
    close: async () => {
      clearInterval(knock);
      await new Promise<void>((resolve) => hostListener.close(() => resolve()));
    },
  };
}

function framed(parts: readonly string[]): Uint8Array {
  const encoded = parts.map((part) => new TextEncoder().encode(part));
  const output = new Uint8Array(
    encoded.reduce((total, part) => total + 4 + part.length, 0),
  );
  const view = new DataView(output.buffer);
  let offset = 0;
  for (const part of encoded) {
    view.setUint32(offset, part.length, false);
    output.set(part, offset + 4);
    offset += 4 + part.length;
  }
  return output;
}

// Set by a recording shell itself, never passed to it.
const SHELL_OWN = ["PWD", "SHLVL", "_"];

test("the process launcher runs the real worker and produces a draft candidate", async () => {
  await withLauncher({}, async (isolation) => {
    const candidate = await isolation.initialize("alpha target omega");
    assertEquals(candidate.text, "alpha target omega");
    assert(candidate.state.length > 0);
  });
});

test("the CPU backstop never beats a late deadline: a spinning worker still ends with the typed timeout (#305)", async () => {
  // The parent's deadline arrives 4 s after the work budget, standing in for
  // a timer delayed on a loaded host. The real launcher's RLIMIT_CPU must
  // still be above what the spinner can spend by then; at 2x the work budget
  // (the old --cpu) it killed the worker first, as an untyped WORKER_EXIT_137.
  const lateDeadlineMs = DRAFT_LIMITS.workerRuntimeMs + 4_000;
  await withLauncher(
    { workerPath: fixture("timeout.ts"), totalDeadlineMs: lateDeadlineMs },
    async (isolation) => {
      const error = await assertRejects(
        () => isolation.initialize("x"),
        DraftIsolationError,
      );
      assertEquals(
        [error.kind, error.message],
        ["timeout", "WORKER_DEADLINE_EXCEEDED"],
      );
    },
  );
});

test("process-launched workers that hang, exhaust memory, trap or flood are killed with a typed error", async () => {
  const cases = [
    ["timeout.ts", "timeout"],
    // The page cap refuses WebAssembly (Loro) memory growth at once.
    ["wasm-memory.ts", "unavailable"],
    ["trap.ts", "unavailable"],
    ["protocol-overflow.ts", "unavailable"],
  ] as const;
  for (const [name, kind] of cases) {
    await withLauncher({ workerPath: fixture(name) }, async (isolation) => {
      const started = performance.now();
      const error = await assertRejects(
        () => isolation.initialize("x"),
        DraftIsolationError,
      );
      assertEquals(error.kind, kind, `${name}: ${error.message}`);
      // The clock started before initialize(), so it covers start-up as well as
      // the work budget from READY and the kill and reap. The isolation itself
      // allows start-up plus the work budget, so that is the deadline it
      // promises; 2 s more is the kill and reap. Bounding by the work budget
      // alone left a 2 s margin for start-up and failed under a loaded lane.
      assert(
        performance.now() - started <
          DRAFT_LIMITS.workerStartupMs + DRAFT_LIMITS.workerRuntimeMs + 2_000,
        `${name} was not stopped within the deadline`,
      );
    });
  }
});

test("a worker whose JavaScript heap keeps growing is ended by its memory bounds", async () => {
  // Both the V8 old-space cap and RLIMIT_DATA apply; whichever fires first,
  // the worker must end by a memory bound (a crash exit, not a timeout) with
  // the deadline lifted. The V8 flag itself is pinned by the launcher unit
  // test.
  await withLauncher(
    { workerPath: fixture("heap.ts"), totalDeadlineMs: LIFTED_DEADLINE_MS },
    async (isolation) => {
      const error = await assertRejects(
        () => isolation.initialize("x"),
        DraftIsolationError,
      );
      assertEquals(error.kind, "unavailable", error.message);
      assert(error.message.startsWith("WORKER_EXIT_"), error.message);
    },
  );
});

test("off-heap memory is bounded too: an ArrayBuffer flood ends the worker", async () => {
  // Typed arrays live outside the V8 heap and WebAssembly caps; RLIMIT_DATA
  // set by the launcher must end this worker by itself, well before the time
  // bound (deadline lifted), not after it has allocated gigabytes.
  await withLauncher(
    { workerPath: fixture("memory.ts"), totalDeadlineMs: LIFTED_DEADLINE_MS },
    async (isolation) => {
      const started = performance.now();
      const error = await assertRejects(
        () => isolation.initialize("x"),
        DraftIsolationError,
      );
      assertEquals(error.kind, "unavailable", error.message);
      assert(error.message.startsWith("WORKER_EXIT_"), error.message);
      assert(performance.now() - started < 15_000, "not ended by the limit");
    },
  );
});

test("the launcher execs in place: the worker's parent is the process the server started", async () => {
  const recorded = await makeTempDir({ prefix: "bakery-draft-pid-" });
  const stand = `${recorded}/node`;
  await writeFile(
    stand,
    `#!/bin/sh\nprintf '%s' "$PPID" > '${recorded}/parent'\n`,
  );
  await chmod(stand, 0o700);
  const copy = await launcherCopy({ nodePath: stand, visible: [recorded] });
  try {
    const child = spawnSync(copy.path, [crypto.randomUUID()], {
      env: {},
      stdio: "ignore",
    });
    assertEquals(child.status, 0);
    assertEquals(
      await readFile(`${recorded}/parent`, "utf8"),
      String(child.pid),
    );
  } finally {
    await copy.cleanup();
    await rm(recorded, { recursive: true });
  }
});

test("a process-launched worker has no environment, file, subprocess, network, FFI or import access", async () => {
  const boundary = await hostBoundary();
  try {
    await withLauncher(
      {
        workerPath: fixture("permissions.ts"),
        totalDeadlineMs: LIFTED_DEADLINE_MS,
      },
      async (isolation) => {
        const error = await assertRejects(
          () => isolation.initialize(boundary.input),
          DraftIsolationError,
        );
        assertEquals(error.message, "WORKER_EXIT_43");
      },
    );
    assertEquals(boundary.hostListenerReached(), false, "host reached");
    assertEquals(boundary.workerListenerReached(), false, "worker reached");
  } finally {
    await boundary.close();
  }
});

test("a worker never writes the project lockfile", async () => {
  const lock = new URL("../../pnpm-lock.yaml", import.meta.url);
  const before = await readFile(lock);
  try {
    await withLauncher(
      { workerPath: fixture("lock-probe.ts") },
      async (isolation) => {
        await assertRejects(
          () => isolation.initialize("x"),
          DraftIsolationError,
        );
      },
    );
    assertEquals(await readFile(lock), before, "pnpm-lock.yaml was written");
  } finally {
    const after = await readFile(lock);
    if (!after.equals(before)) {
      await writeFile(lock, before).catch(() => {});
    }
  }
});

test("more concurrent workers than the cap: exactly the excess is refused, at once, and the pool recovers (#243)", async () => {
  const limiter = createDraftWorkerLimiter(2);
  const hold = await launcherCopy({ workerPath: fixture("timeout.ts") });
  const real = await launcherCopy({});
  try {
    // timeout.ts signals READY and then spins, so each admitted worker holds
    // its slot for the whole work budget.
    const busy = createDraftIsolation({
      launcher: "process",
      workerLauncherPath: hold.path,
      workerLimiter: limiter,
    });
    const started = performance.now();
    const outcomes = await Promise.all(
      [0, 1, 2].map(async () => {
        try {
          await busy.initialize("x");
          return { message: "succeeded", at: performance.now() - started };
        } catch (error) {
          assert(error instanceof DraftIsolationError, String(error));
          return {
            kind: error.kind,
            message: error.message,
            at: performance.now() - started,
          };
        }
      }),
    );
    const refused = outcomes.filter((outcome) =>
      outcome.message === "WORKER_CAPACITY_EXHAUSTED"
    );
    const timedOut = outcomes.filter((outcome) =>
      outcome.message === "WORKER_DEADLINE_EXCEEDED"
    );
    assertEquals(refused.length, 1, JSON.stringify(outcomes));
    assertEquals(timedOut.length, 2, JSON.stringify(outcomes));
    // The refusal is typed (maps to DEPENDENCY_UNAVAILABLE) and immediate:
    // nothing waits in an unbounded queue.
    assertEquals(refused[0]!.kind, "unavailable");
    assert(refused[0]!.at < 500, `refused after ${refused[0]!.at} ms`);
    assertEquals(limiter.active, 0, "slots were not released");
    // The pool recovers: a real worker runs through the same limiter.
    const candidate = await createDraftIsolation({
      launcher: "process",
      workerLauncherPath: real.path,
      workerLimiter: limiter,
    }).initialize("after the burst");
    assertEquals(candidate.text, "after the burst");
    assertEquals(limiter.active, 0);
  } finally {
    await hold.cleanup();
    await real.cleanup();
  }
});

test("an oversize request is a permanent limit refusal whatever the pool, and never takes a slot (#296)", async () => {
  let acquires = 0;
  const full: DraftWorkerLimiter = {
    tryAcquire() {
      acquires += 1;
      return "pool";
    },
    get active() {
      return 0;
    },
    get organizationShare() {
      return 1;
    },
  };
  const isolation = createDraftIsolation({
    launcher: "process",
    workerLauncherPath: "/nonexistent/launch.sh",
    workerLimiter: full,
  });
  const oversize = await isolation.edit(
    new Uint8Array(0),
    new Uint8Array(0),
    {
      mutationId: "m",
      startCursor: "x".repeat(DRAFT_LIMITS.metadataBytes + 1),
      endCursor: "e",
      expectedText: "",
      expectedDigest: "d",
      replacement: "",
    },
  ).then(() => null, (error) => error);
  assert(oversize instanceof DraftIsolationError, String(oversize));
  assertEquals(oversize.message, "WORKER_METADATA_TOO_LARGE");
  assertEquals(oversize.kind, "limit");
  assertEquals(acquires, 0, "an oversize request touched the pool");
  const busy = await isolation.initialize("x").then(
    () => null,
    (error) => error,
  );
  assert(busy instanceof DraftIsolationError, String(busy));
  assertEquals(busy.message, "WORKER_CAPACITY_EXHAUSTED");
  assertEquals(acquires, 1);
});

type Outcome = { message: string; kind?: string };

async function wave(
  isolations: ReturnType<typeof createDraftIsolation>[],
  perIsolation: number[],
): Promise<Outcome[]> {
  const calls: Promise<Outcome>[] = [];
  isolations.forEach((isolation, index) => {
    for (let i = 0; i < perIsolation[index]!; i++) {
      calls.push(
        isolation.initialize("x").then(
          () => ({ message: "succeeded" }),
          (error) => {
            assert(error instanceof DraftIsolationError, String(error));
            return { message: error.message, kind: error.kind };
          },
        ),
      );
    }
  });
  return await Promise.all(calls);
}

const tally = (outcomes: Outcome[]) => {
  const counts: Record<string, number> = {};
  for (const outcome of outcomes) {
    counts[outcome.message] = (counts[outcome.message] ?? 0) + 1;
  }
  return counts;
};

test("the default pool is process-wide: shared by instances, sized from DRAFT_LIMITS, exact and leak-free (#243)", async () => {
  // No injected limiter: this is the wiring production uses. Calls are spread
  // over two isolation instances, which must share one pool. Test by qa-qa.
  const cap = DRAFT_LIMITS.maxConcurrentWorkers;
  const half = Math.floor(cap / 2);
  const hold = await launcherCopy({ workerPath: fixture("timeout.ts") });
  const real = await launcherCopy({});
  try {
    const a = createDraftIsolation({
      launcher: "process",
      workerLauncherPath: hold.path,
    });
    const b = createDraftIsolation({
      launcher: "process",
      workerLauncherPath: hold.path,
    });
    const w4 = tally(await wave([a, b], [half, cap - half]));
    assertEquals(w4["WORKER_CAPACITY_EXHAUSTED"] ?? 0, 0, JSON.stringify(w4));
    const w5 = tally(await wave([a, b], [half + 1, cap - half]));
    assertEquals(w5["WORKER_CAPACITY_EXHAUSTED"], 1, JSON.stringify(w5));
    const again = tally(await wave([a, b], [half, cap - half]));
    assertEquals(
      again["WORKER_CAPACITY_EXHAUSTED"] ?? 0,
      0,
      JSON.stringify(again),
    );
    const fresh = createDraftIsolation({
      launcher: "process",
      workerLauncherPath: real.path,
    });
    assertEquals(
      (await fresh.initialize("after the waves")).text,
      "after the waves",
    );
  } finally {
    await hold.cleanup();
    await real.cleanup();
  }
});

test("one organization saturating draft work cannot starve another (#297)", async () => {
  // The default, process-wide pool. Organization A asks for the whole pool at
  // once and gets all but one slot; B's edit still gets that one meanwhile.
  const hold = await launcherCopy({ workerPath: fixture("timeout.ts") });
  const real = await launcherCopy({});
  try {
    const cap = DRAFT_LIMITS.maxConcurrentWorkers;
    const admitted = cap - 1;
    const busy = createDraftIsolation({
      launcher: "process",
      workerLauncherPath: hold.path,
    });
    const worker = createDraftIsolation({
      launcher: "process",
      workerLauncherPath: real.path,
    });
    const flood = Array.from(
      { length: cap },
      () =>
        busy.initialize("x", undefined, "org-a").then(
          () => "succeeded",
          (error) => {
            assert(error instanceof DraftIsolationError, String(error));
            return error.message;
          },
        ),
    );
    // Let A's admitted workers take their slots before B arrives.
    await new Promise((resolve) => setTimeout(resolve, 200));
    const other = await worker.initialize(
      "org b still works",
      undefined,
      "org-b",
    );
    assertEquals(other.text, "org b still works");
    const outcomes = await Promise.all(flood);
    assertEquals(
      outcomes.filter((m) => m === "WORKER_ORGANIZATION_SHARE_EXHAUSTED")
        .length,
      cap - admitted,
      JSON.stringify(outcomes),
    );
    assertEquals(
      outcomes.filter((m) => m === "WORKER_DEADLINE_EXCEEDED").length,
      admitted,
      JSON.stringify(outcomes),
    );
    // Every slot came back: A gets a worker again.
    const again = await worker.initialize("a again", undefined, "org-a");
    assertEquals(again.text, "a again");
  } finally {
    await hold.cleanup();
    await real.cleanup();
  }
});

test("a missing launcher reports host isolation unavailable, not a crash", async () => {
  const isolation = createDraftIsolation({
    launcher: "process",
    workerLauncherPath: "/nonexistent/launch.sh",
  });
  const error = await assertRejects(
    () => isolation.initialize("x"),
    DraftIsolationError,
  );
  assertEquals(error.kind, "unavailable");
  assertEquals(error.message, "HOST_ISOLATION_UNAVAILABLE");
});

test("the server starts the launcher with an empty environment and one UUID", async () => {
  const canaryName = "BAKERY_DRAFT_SECRET_CANARY";
  const canary = `canary-${crypto.randomUUID()}`;
  const recorded = await makeTempDir({ prefix: "bakery-draft-env-" });
  process.env[canaryName] = canary;
  try {
    await withLauncher(
      {
        prelude: `${
          record(`${recorded}/launcher-env`)
        }\nprintf '%s' "$*" > '${recorded}/launcher-args'`,
      },
      async (isolation) => {
        const candidate = await isolation.initialize("cleared");
        assertEquals(candidate.text, "cleared");
      },
    );
    const environ = await readFile(`${recorded}/launcher-env`, "utf8");
    assert(!environ.includes(canary), "the server environment leaked");
    for (const name of variableNames(environ)) {
      assert(SHELL_OWN.includes(name), `the launcher was given ${name}`);
    }
    const args = await readFile(`${recorded}/launcher-args`, "utf8");
    assert(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
        args,
      ),
      `the launcher was given ${JSON.stringify(args)}`,
    );
  } finally {
    delete process.env[canaryName];
    await rm(recorded, { recursive: true });
  }
});

test("the launcher hands the worker only its fixed variables, whatever it inherits", async () => {
  const recorded = await makeTempDir({ prefix: "bakery-draft-env-" });
  const stand = `${recorded}/node`;
  await writeFile(
    stand,
    `#!/bin/sh\n${record(`${recorded}/worker-env`)}\n`,
  );
  await chmod(stand, 0o700);
  const copy = await launcherCopy({ nodePath: stand, visible: [recorded] });
  try {
    const output = spawnSync(copy.path, [crypto.randomUUID()], {
      env: {
        ...process.env,
        BAKERY_DRAFT_SECRET_CANARY: "inherited-secret",
        DENO_AUTH_TOKENS: "x@example.com",
        DENO_V8_FLAGS: "--max-old-space-size=99999",
        NODE_OPTIONS: "--max-old-space-size=99999",
      },
      stdio: "ignore",
    });
    assertEquals(output.status, 0);
    const environ = await readFile(`${recorded}/worker-env`, "utf8");
    assert(!environ.includes("inherited-secret"), "inherited variable leaked");
    const names = variableNames(environ).filter((name) =>
      !SHELL_OWN.includes(name)
    ).sort();
    assertEquals(names, ["HOME", "NO_COLOR"]);
  } finally {
    await copy.cleanup();
    await rm(recorded, { recursive: true });
  }
});

test("the launcher refuses anything but exactly one lower-case UUID", async () => {
  const copy = await launcherCopy({ nodePath: "/bin/false" });
  try {
    const uuid = crypto.randomUUID();
    for (
      const args of [
        [],
        ["eval"],
        [uuid, "extra"],
        [uuid.toUpperCase()],
        ["-".repeat(36)],
        ["00000000000000000000000000000000-000"],
        [`${uuid.slice(0, 7)}-${uuid.slice(7, 8)}${uuid.slice(9)}`],
        ["g".repeat(8) + uuid.slice(8)],
        ["eval", "console.log(1)"],
        ["../../etc/passwd-aaaa-bbbb-cccc-dddddddddddd"],
        [`${uuid}\n`],
      ]
    ) {
      const { status } = spawnSync(copy.path, args, {
        env: {},
        stdio: "ignore",
      });
      assertEquals(status, 64, JSON.stringify(args));
    }
    const valid = spawnSync(copy.path, [uuid], { env: {}, stdio: "ignore" });
    assertEquals(valid.status, 1);
  } finally {
    await copy.cleanup();
  }
});

test("the probe fixture is not blind: with every permission it reports access", async () => {
  const boundary = await hostBoundary();
  let stderr = "";
  let code: number | null;
  try {
    const child = spawn(
      nodeBinary(),
      ["--no-warnings", fixture("permissions.ts")],
      { stdio: ["pipe", "ignore", "pipe"] },
    );
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => stderr += chunk);
    child.stdin.end(framed(["{}", boundary.input]));
    code = await new Promise<number | null>((resolve) =>
      child.once("exit", (exit) => resolve(exit))
    );
  } finally {
    await boundary.close();
  }
  assertEquals(code, 42);
  assert(boundary.hostListenerReached(), "the host listener saw no connect");
  assert(boundary.workerListenerReached(), "the worker listener saw no knock");
  const reached = stderr.split(",");
  for (
    const name of [
      "env",
      "read",
      "write",
      "run",
      "worker",
      "ffi",
      "wasi",
      "sys",
      "net-listen",
      "net-connect",
      "import",
    ]
  ) {
    assert(reached.includes(name), `${name} not detected: ${reached}`);
  }
});

test("systemd stays the default launcher; only the two known values are accepted", () => {
  assertEquals(readDraftIsolationLauncher({}), "systemd");
  assertEquals(
    readDraftIsolationLauncher({ BAKERY_DRAFT_ISOLATION: "" }),
    "systemd",
  );
  assertEquals(
    readDraftIsolationLauncher({ BAKERY_DRAFT_ISOLATION: "process" }),
    "process",
  );
  assertThrows(() =>
    readDraftIsolationLauncher({ BAKERY_DRAFT_ISOLATION: "docker" })
  );
});

test("the launcher refuses to start the worker without the boundary", async () => {
  for (const bwrapPath of ["/nonexistent/bwrap", "/bin/false"]) {
    const copy = await launcherCopy({ bwrapPath, nodePath: "/bin/true" });
    try {
      const { status } = spawnSync(copy.path, [crypto.randomUUID()], {
        env: {},
        stdio: "ignore",
      });
      assertEquals(status, 70, bwrapPath);
    } finally {
      await copy.cleanup();
    }
  }
});
