import { processEnvironment } from "../helpers/process-environment.ts";
import type { Readable, Writable } from "node:stream";
import { type SpawnedChild, spawnChild } from "../../scripts/ci/run-command.ts";
import { test } from "node:test";
import {
  createSupervisorPhaseTracker,
  supervisorChildTimeoutMessage,
} from "../helpers/supervisor-e2e-phase.ts";
import { nodeTestArgs } from "../helpers/node-child.ts";

const CHILD_TIMEOUT_MS = 360_000;
const CHILD_KILL_GRACE_MS = 5_000;
type ChildTimer = number | NodeJS.Timeout;

type BoundedChildResult = {
  readonly success: boolean;
  readonly code: number;
  readonly timeout?: string;
};

async function runBoundedChild(
  child: SpawnedChild,
): Promise<BoundedChildResult> {
  const startedAt = performance.now();
  const phases = createSupervisorPhaseTracker();
  const forward = async (
    stream: Readable | null,
    sink: Writable,
  ): Promise<void> => {
    const decoder = new TextDecoder();
    for await (const chunk of stream ?? []) {
      sink.write(chunk);
      phases.push(decoder.decode(chunk as Uint8Array, { stream: true }));
    }
  };
  let timeout: string | undefined;
  let killTimer: ChildTimer | undefined;
  const timeoutTimer = setTimeout(() => {
    timeout = supervisorChildTimeoutMessage(
      CHILD_TIMEOUT_MS,
      performance.now() - startedAt,
      phases.last(),
    );
    child.kill("SIGTERM");
    killTimer = setTimeout(() => {
      child.kill("SIGKILL");
    }, CHILD_KILL_GRACE_MS);
  }, CHILD_TIMEOUT_MS);
  try {
    const [status] = await Promise.all([
      child.status,
      forward(child.stdout, process.stdout),
      forward(child.stderr, process.stderr),
    ]);
    return { success: status.success, code: status.code, timeout };
  } finally {
    clearTimeout(timeoutTimer);
    clearTimeout(killTimer);
  }
}

test("permissioned child runs the persisted public supervisor e2e", async () => {
  const testPath = new URL(
    "./supervisor-real-stack.child.ts",
    import.meta.url,
  ).pathname;
  const temporaryDirectory = process.env["TMPDIR"] ??
    process.env["TMP"] ??
    process.env["TEMP"] ??
    "/tmp";
  const result = await runBoundedChild(
    spawnChild(process.execPath, nodeTestArgs(testPath), {
      env: { ...processEnvironment(), TMPDIR: temporaryDirectory },
    }),
  );
  if (!result.success) {
    throw new Error(
      result.timeout ?? `permissioned e2e child failed with ${result.code}`,
    );
  }
});
