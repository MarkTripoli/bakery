import { test } from "node:test";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import {
  observeOwnedSystemdUnitStatus,
  ownedSystemdUnitMainRunning,
  ownedSystemdUnitOutput,
  ownedSystemdUnitWrapper,
  startOwnedSystemdUnit,
  stopOwnedSystemdUnit,
} from "../helpers/owned-process-group.ts";
import { lstat, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { nodeEvalArgs } from "../helpers/node-child.ts";
import { isNotFound } from "../helpers/fs-errors.ts";
import { makeTempDir } from "../helpers/temp.ts";
import {
  type CommandResult,
  runCommand,
  spawnChild,
  type SpawnedChild,
} from "../../scripts/ci/run-command.ts";

const childImports = [
  'import { writeFileSync } from "node:fs";',
  'import { lstat, open, writeFile } from "node:fs/promises";',
  'import { spawn } from "node:child_process";',
  "",
].join("\n");

async function startOwnedProcess(
  source: string,
  options: {
    environment?: Readonly<Record<string, string>>;
    workerShutdownReceipt?: Readonly<{ path: string; launchId: string }>;
    gracefulTimeoutMs?: number;
    forceTimeoutMs?: number;
  } = {},
) {
  return await startOwnedSystemdUnit({
    command: process.execPath,
    args: nodeEvalArgs(`${childImports}${source}`),
    environment: options.environment,
    workerShutdownReceipt: options.workerShutdownReceipt,
    gracefulTimeoutMs: options.gracefulTimeoutMs ?? 1_000,
    forceTimeoutMs: options.forceTimeoutMs ?? 1_000,
  });
}

async function waitForOutput(
  output: () => string,
  marker: string,
): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!output().includes(marker) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert(output().includes(marker), output());
}

async function waitForMainExit(
  unit: Awaited<ReturnType<typeof startOwnedProcess>>,
): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (await ownedSystemdUnitMainRunning(unit)) {
    assert(Date.now() < deadline, "OWNED_SYSTEMD_UNIT_MAIN_EXIT_TIMEOUT");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function waitForPath(path: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    try {
      await lstat(path);
      return;
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`PATH_WAIT_TIMEOUT: ${path}`);
}

test("owned systemd status publication never exposes staged content", async () => {
  const directory = await makeTempDir();
  const binDirectory = `${directory}/bin`;
  const statusPath = `${directory}/status`;
  const markerPath = `${directory}/move-ready`;
  const releasePath = `${directory}/move-release`;
  const stdoutPath = `${directory}/stdout`;
  const stderrPath = `${directory}/stderr`;
  const movePath = `${binDirectory}/mv`;
  let releaseNeeded = true;
  let wrapper: Promise<CommandResult> | undefined;
  try {
    await mkdir(binDirectory);
    await writeFile(`${statusPath}.tmp`, "1");
    await writeFile(
      movePath,
      `#!/bin/bash\n: >"$MARKER_PATH"\nwhile [ ! -e "$RELEASE_PATH" ]; do sleep 0.01; done\nexec /bin/mv "$@"\n`,
      { mode: 0o700 },
    );
    let observedSettled = false;
    const observed = observeOwnedSystemdUnitStatus(statusPath);
    void observed.then(
      () => observedSettled = true,
      () => observedSettled = true,
    );
    wrapper = runCommand(
      "/bin/bash",
      [
        "-c",
        ownedSystemdUnitWrapper,
        "bash",
        statusPath,
        stdoutPath,
        stderrPath,
        "/bin/true",
      ],
      {
        env: {
          PATH: `${binDirectory}:/usr/bin:/bin`,
          MARKER_PATH: markerPath,
          RELEASE_PATH: releasePath,
        },
        stderr: "ignore",
      },
    );

    await waitForPath(markerPath);
    assertEquals(
      await readFile(`${statusPath}.tmp`, "utf8"),
      "0\n",
    );
    await assertRejects(
      () => readFile(statusPath, "utf8"),
      Error,
      "ENOENT",
    );
    assertEquals(observedSettled, false);

    await writeFile(releasePath, "release\n");
    releaseNeeded = false;
    assertEquals((await wrapper).success, true);
    assertEquals(await observed, {
      success: true,
      code: 0,
    });
    await assertRejects(
      () => lstat(`${statusPath}.tmp`),
      Error,
      "ENOENT",
    );
  } finally {
    if (releaseNeeded) {
      await writeFile(releasePath, "release\n").catch(() => {});
    }
    await wrapper?.catch(() => undefined);
    await rm(directory, { recursive: true, force: true }).catch(() => {});
  }
});

test("owned systemd status observer rejects invalid published status", async () => {
  const directory = await makeTempDir();
  try {
    const statusPath = `${directory}/status`;
    await writeFile(statusPath, "1x\n");
    await assertRejects(
      () => observeOwnedSystemdUnitStatus(statusPath),
      Error,
      "OWNED_SYSTEMD_UNIT_STATUS_INVALID",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("owned systemd unit stages its status outside the working directory", async () => {
  const directory = await makeTempDir();
  try {
    // A ".tmp" directory in the unit's working directory turns a status staged
    // at "<cwd>/.tmp" into a published directory instead of an exit code.
    await mkdir(`${directory}/.tmp`);
    const unit = await startOwnedSystemdUnit({
      command: "/bin/true",
      cwd: directory,
      gracefulTimeoutMs: 1_000,
      forceTimeoutMs: 1_000,
    });
    const stopped = await stopOwnedSystemdUnit(unit);
    assertEquals(stopped.status, { success: true, code: 0 });
    assertEquals(stopped.forced, false);
    assert((await stat(`${directory}/.tmp`)).isDirectory());
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("owned systemd unit drains and reaps a graceful process", async () => {
  const unit = await startOwnedProcess(`
    process.on("SIGTERM", () => {
      console.log("OWNED_PROCESS_TERM");
      setTimeout(() => process.exit(0), 25);
    });
    console.log("OWNED_PROCESS_READY");
    setInterval(() => {}, 1_000);
    await new Promise(() => {});
  `);
  const output = () => ownedSystemdUnitOutput(unit);
  await waitForOutput(output, "OWNED_PROCESS_READY");

  const stopped = await stopOwnedSystemdUnit(unit);

  assertEquals(stopped.forced, false);
  assertEquals(stopped.status, {
    success: true,
    code: 0,
  });
  assert(output().includes("OWNED_PROCESS_TERM"), output());
});

test("owned systemd unit rejects status 143 without a worker receipt", async () => {
  const directory = await makeTempDir();
  const launchId = randomUUID();
  try {
    const unit = await startOwnedProcess(
      `
        process.on("SIGTERM", () => process.exit(143));
        console.log("OWNED_PROCESS_READY");
        setInterval(() => {}, 1_000);
        await new Promise(() => {});
      `,
      {
        workerShutdownReceipt: {
          path: `${directory}/shutdown-complete.json`,
          launchId,
        },
      },
    );
    const output = () => ownedSystemdUnitOutput(unit);
    await waitForOutput(output, "OWNED_PROCESS_READY");

    const stopped = await stopOwnedSystemdUnit(unit);

    assertEquals(stopped, {
      forced: false,
      status: { success: false, code: 143 },
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("owned systemd unit accepts status 143 only with a matching shutdown receipt", async () => {
  const directory = await makeTempDir();
  const launchId = randomUUID();
  const workerHostId = randomUUID();
  const workerSessionId = randomUUID();
  const receiptPath = `${directory}/shutdown-complete.json`;
  const receipt = {
    event: "bakery.worker.shutdown-complete.v1",
    launchId,
    signal: "SIGTERM",
    outcome: "drained",
    workerHostId,
    workerSessionId,
    workerSessionGeneration: "7",
  } as const;
  try {
    const unit = await startOwnedProcess(
      `
        process.on("SIGTERM", () => {
          setTimeout(async () => {
            await writeFile(
              process.env.RECEIPT_PATH!,
              process.env.RECEIPT!,
            );
            process.exit(143);
          }, 25);
        });
        console.log("OWNED_PROCESS_READY");
        setInterval(() => {}, 1_000);
        await new Promise(() => {});
      `,
      {
        environment: {
          RECEIPT_PATH: receiptPath,
          RECEIPT: `${JSON.stringify(receipt)}\n`,
        },
        workerShutdownReceipt: { path: receiptPath, launchId },
      },
    );
    await waitForOutput(
      () => ownedSystemdUnitOutput(unit),
      "OWNED_PROCESS_READY",
    );

    const stopped = await stopOwnedSystemdUnit(unit);

    assertEquals(stopped, {
      forced: false,
      status: { success: true, code: 143 },
      workerShutdownReceipt: receipt,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("owned systemd unit rejects a receipt for another launch", async () => {
  const directory = await makeTempDir();
  const launchId = randomUUID();
  const receiptPath = `${directory}/shutdown-complete.json`;
  const receipt = {
    event: "bakery.worker.shutdown-complete.v1",
    launchId: randomUUID(),
    signal: "SIGTERM",
    outcome: "drained",
    workerHostId: randomUUID(),
    workerSessionId: randomUUID(),
    workerSessionGeneration: "1",
  };
  try {
    const unit = await startOwnedProcess(
      `
        process.on("SIGTERM", () => {
          writeFileSync(
            process.env.RECEIPT_PATH!,
            process.env.RECEIPT!,
          );
          process.exit(143);
        });
        console.log("OWNED_PROCESS_READY");
        setInterval(() => {}, 1_000);
        await new Promise(() => {});
      `,
      {
        environment: {
          RECEIPT_PATH: receiptPath,
          RECEIPT: `${JSON.stringify(receipt)}\n`,
        },
        workerShutdownReceipt: { path: receiptPath, launchId },
      },
    );
    await waitForOutput(
      () => ownedSystemdUnitOutput(unit),
      "OWNED_PROCESS_READY",
    );

    await assertRejects(
      () => stopOwnedSystemdUnit(unit),
      Error,
      "OWNED_SYSTEMD_UNIT_SHUTDOWN_RECEIPT_MISMATCH",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("owned systemd unit rejects an unexpected pre-stop SIGTERM exit", async () => {
  const directory = await makeTempDir();
  const releasePath = `${directory}/release`;
  let unit: Awaited<ReturnType<typeof startOwnedProcess>> | undefined;
  try {
    unit = await startOwnedProcess(
      `
        console.log("OWNED_PROCESS_READY");
        while (true) {
          try {
            await lstat(process.env.RELEASE_PATH!);
            break;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        process.exit(143);
      `,
      { environment: { RELEASE_PATH: releasePath } },
    );
    const output = () => ownedSystemdUnitOutput(unit!);
    await waitForOutput(output, "OWNED_PROCESS_READY");
    await writeFile(releasePath, "release\n");
    await waitForMainExit(unit);

    const stopped = await stopOwnedSystemdUnit(unit);
    unit = undefined;

    assertEquals(stopped, {
      forced: false,
      status: {
        success: false,
        code: 143,
      },
    });
  } finally {
    if (unit) await stopOwnedSystemdUnit(unit).catch(() => undefined);
    await rm(directory, { recursive: true, force: true }).catch(() => {});
  }
});

test("natural status 143 wins the stop race in 50 iterations", async () => {
  const directory = await makeTempDir();
  try {
    for (let iteration = 0; iteration < 50; iteration += 1) {
      const markerPath = `${directory}/child-exit-${iteration}`;
      const unit = await startOwnedProcess(
        `
          writeFileSync(
            process.env.MARKER_PATH!,
            "child-exit-before-stop\\n",
          );
          process.exit(143);
        `,
        { environment: { MARKER_PATH: markerPath } },
      );
      await waitForPath(markerPath);

      const stopped = await stopOwnedSystemdUnit(unit);

      assertEquals(stopped, {
        forced: false,
        status: { success: false, code: 143 },
      });
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("owned systemd unit force-cleans an owned descendant", async () => {
  const descendant = `
    process.on("SIGTERM", () => {});
    console.log("OWNED_DESCENDANT_READY");
    setInterval(() => {}, 1_000);
    await new Promise(() => {});
  `;
  const unit = await startOwnedProcess(
    `
      spawn(${JSON.stringify(process.execPath)}, ${
      JSON.stringify(nodeEvalArgs(descendant))
    }, {
        stdio: ["ignore", "inherit", "inherit"],
      });
      process.on("SIGTERM", () => process.exit(0));
      setInterval(() => {}, 1_000);
      await new Promise(() => {});
    `,
    { gracefulTimeoutMs: 50 },
  );
  const output = () => ownedSystemdUnitOutput(unit);
  await waitForOutput(output, "OWNED_DESCENDANT_READY");

  const stopped = await stopOwnedSystemdUnit(unit);

  assertEquals(stopped.forced, true);
  assertEquals(stopped.status.success, false);
  assertEquals(stopped.workerShutdownReceipt, undefined);
});

test(
  "exited owned launcher with a retained pipe does not signal an unrelated sentinel",
  async () => {
    const directory = await makeTempDir();
    const pidPath = `${directory}/launcher-pid`;
    const releasePath = `${directory}/release`;
    let unit: Awaited<ReturnType<typeof startOwnedProcess>> | undefined;
    let sentinel: SpawnedChild | undefined;
    try {
      const owned = await startOwnedProcess(
        `
          await writeFile(process.env.PID_PATH!, String(process.pid));
          console.log("OWNED_LAUNCHER_READY");
          while (true) {
            try {
              await lstat(process.env.RELEASE_PATH!);
              break;
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          console.log("OWNED_LAUNCHER_EXITED");
        `,
        { environment: { PID_PATH: pidPath, RELEASE_PATH: releasePath } },
      );
      unit = owned;
      const output = () => ownedSystemdUnitOutput(owned);
      await waitForOutput(output, "OWNED_LAUNCHER_READY");
      const launcherPid = (await readFile(pidPath, "utf8")).trim();
      sentinel = spawnChild(
        process.execPath,
        nodeEvalArgs(
          `${childImports}
            const pipe = await open(${
            JSON.stringify(
              `/proc/${launcherPid}/fd/1`,
            )
          }, "a");
            const write = async (value: string) => {
              await pipe.write(value + "\\n");
            };
            process.on("SIGTERM", () => {
              write("UNRELATED_SENTINEL_TERM").finally(() => process.exit(2));
            });
            await write("UNRELATED_SENTINEL_READY");
            await new Promise((resolve) => setTimeout(resolve, 250));
            await write("UNRELATED_SENTINEL_CLEAN");
            await pipe.close();
          `,
        ),
        { stdout: "ignore", stderr: "ignore" },
      );
      await waitForOutput(output, "UNRELATED_SENTINEL_READY");
      await writeFile(releasePath, "release\n");
      await waitForOutput(output, "OWNED_LAUNCHER_EXITED");
      await waitForMainExit(owned);
      assertEquals(await ownedSystemdUnitMainRunning(owned), false);

      const stopped = await stopOwnedSystemdUnit(owned);
      const sentinelStatus = await sentinel.status;
      sentinel = undefined;

      assertEquals(stopped.forced, false);
      assertEquals(stopped.status, {
        success: true,
        code: 0,
      });
      assertEquals(sentinelStatus.success, true);
      assert(output().includes("UNRELATED_SENTINEL_CLEAN"), output());
      assert(!output().includes("UNRELATED_SENTINEL_TERM"), output());
    } finally {
      if (unit) await stopOwnedSystemdUnit(unit).catch(() => undefined);
      await sentinel?.status.catch(() => undefined);
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test("owned systemd unit cleanup runs after a test exception", async () => {
  const unit = await startOwnedProcess(`
    process.on("SIGTERM", () => {
      console.log("EXCEPTION_CLEANUP_TERM");
      process.exit(0);
    });
    console.log("EXCEPTION_CLEANUP_READY");
    setInterval(() => {}, 1_000);
    await new Promise(() => {});
  `);
  const output = () => ownedSystemdUnitOutput(unit);
  let stopped;
  try {
    await waitForOutput(output, "EXCEPTION_CLEANUP_READY");
    throw new Error("EXPECTED_TEST_EXCEPTION");
  } catch (error) {
    assert(error instanceof Error);
    assertEquals(error.message, "EXPECTED_TEST_EXCEPTION");
  } finally {
    stopped = await stopOwnedSystemdUnit(unit);
  }

  assertEquals(stopped.forced, false);
  assertEquals(stopped.status, {
    success: true,
    code: 0,
  });
  assert(output().includes("EXCEPTION_CLEANUP_TERM"), output());
});
