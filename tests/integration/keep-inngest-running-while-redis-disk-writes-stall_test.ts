import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { commandOutput } from "../helpers/command-output.ts";
import {
  createRealInngestStack,
  type RealInngestStack,
  type SeededWorkflow,
} from "../fixtures/real-inngest-stack.ts";
import {
  delay,
  waitForStepAdmission,
  waitForTerminal,
} from "../helpers/real-inngest-workflow.ts";

const STALL_MS = 10_000;
const JOB_COMPLETION_TIMEOUT = "3m";

async function docker(args: string[]): Promise<string> {
  const result = await commandOutput("docker", { args });
  const decoder = new TextDecoder();
  const output = `${decoder.decode(result.stdout)}${
    decoder.decode(result.stderr)
  }`;
  if (!result.success) {
    throw new Error(`docker ${args.join(" ")} failed:\n${output}`);
  }
  return output;
}

const redisContainer = (stack: RealInngestStack) => `${stack.project}-redis-1`;

const inngestContainer = (stack: RealInngestStack) =>
  `${stack.project}-inngest-1`;

const inngestProcessIdentity = async (stack: RealInngestStack) =>
  (await docker([
    "inspect",
    "-f",
    "{{.RestartCount}} {{.State.StartedAt}}",
    inngestContainer(stack),
  ])).trim();

async function waitForRedisHealthy(stack: RealInngestStack): Promise<void> {
  for (let attempt = 0; attempt < 120; attempt++) {
    const health = await docker([
      "inspect",
      "-f",
      "{{.State.Health.Status}}",
      redisContainer(stack),
    ]);
    if (health.trim() === "healthy") return;
    await delay(250);
  }
  throw new Error("Redis did not become healthy");
}

async function completeBothSteps(
  stack: RealInngestStack,
  seed: SeededWorkflow,
): Promise<void> {
  await waitForStepAdmission(stack, seed, 0);
  await stack.completePlanJob(seed);
  await waitForStepAdmission(stack, seed, 1);
  await stack.completePlanJob(seed);
  const terminal = await waitForTerminal(stack, seed);
  assertEquals(terminal.runStatus, "completed");
  assertEquals(terminal.taskStatus, "completed");
}

test("Inngest keeps running and completes runs while Redis is silent for 10 seconds", async () => {
  const stack = createRealInngestStack({
    jobCompletionTimeout: JOB_COMPLETION_TIMEOUT,
  });
  try {
    await stack.start();
    const startedBefore = await stack.seedWorkflow(crypto.randomUUID());
    await waitForStepAdmission(stack, startedBefore, 0);
    const identity = await inngestProcessIdentity(stack);

    let startedDuring: SeededWorkflow;
    await docker(["pause", redisContainer(stack)]);
    try {
      const stallEnds = delay(STALL_MS);
      startedDuring = await stack.seedWorkflow(crypto.randomUUID());
      await stallEnds;
    } finally {
      await docker(["unpause", redisContainer(stack)]);
    }
    const startedAfter = await stack.seedWorkflow(crypto.randomUUID());

    for (const seed of [startedBefore, startedDuring, startedAfter]) {
      await completeBothSteps(stack, seed);
    }
    assertEquals(await inngestProcessIdentity(stack), identity);
    const log = await docker(["logs", inngestContainer(stack)]);
    assert(
      !log.includes("service executor errored"),
      "the Inngest executor stopped during the Redis stall",
    );
  } finally {
    await stack.cleanup();
  }
});

test("a queued run continues after a normal Redis restart", async () => {
  const stack = createRealInngestStack({
    jobCompletionTimeout: JOB_COMPLETION_TIMEOUT,
  });
  try {
    await stack.start();
    const seed = await stack.seedWorkflow(crypto.randomUUID());
    const queued = await waitForStepAdmission(stack, seed, 0);

    await docker(["restart", redisContainer(stack)]);
    await waitForRedisHealthy(stack);

    await completeBothSteps(stack, seed);
    const terminal = await stack.readWorkflowState(seed);
    assertEquals(terminal.engineOwnerGeneration, queued.engineOwnerGeneration);
  } finally {
    await stack.cleanup();
  }
});
