import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertEquals } from "../helpers/assert.ts";
import { gitText, prepareScratchRepository } from "../helpers/harness.ts";
import { withFreeformWorkspace } from "../../apps/worker/src/freeform-checkout.ts";
import {
  FREEFORM_PROMPT_MAX_CHARACTERS,
  readFreeformRequest,
} from "../../apps/worker/src/harness-freeform.ts";
import type { ExecutionOutcome } from "../../apps/worker/src/executor.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";

function assignment(base: string, revision: string): JobAssignment {
  return {
    attemptId: "attempt-base-diff",
    input: {
      repositoryId: "repository-1",
      revision,
      baseRevision: base,
      prompt: "Verify the candidate.",
    },
  } as unknown as JobAssignment;
}

async function commitSource(
  dir: string,
  source: string,
  message: string,
): Promise<string> {
  await writeFile(join(dir, "source.ts"), source);
  await gitText(dir, ["add", "source.ts"]);
  await gitText(dir, ["commit", "--quiet", "-m", message]);
  return (await gitText(dir, ["rev-parse", "HEAD"])).trim();
}

test("the verifier prompt carries the diff from the base, so an old comment is not read as new", async () => {
  const repo = await prepareScratchRepository("freeform-base-diff-r-");
  const state = await mkdtemp(join(tmpdir(), "freeform-base-diff-s-"));
  try {
    const base = await commitSource(
      repo.dir,
      "// the old comment\nexport const a = 1;\n",
      "base",
    );
    const head = await commitSource(
      repo.dir,
      "// the old comment\nexport const a = 1;\n// the new comment\nexport const b = 2;\n",
      "head",
    );
    const finished = { status: "succeeded" } as unknown as ExecutionOutcome;
    let prompt = "";
    const outcome = await withFreeformWorkspace(
      assignment(base, head),
      { repository: () => Promise.resolve(repo.dir), stateDir: state },
      AbortSignal.timeout(60_000),
      (_workspace, given) => {
        prompt = String((given.input as { prompt: string }).prompt);
        return Promise.resolve(finished);
      },
    );
    assertEquals(outcome, finished);
    assertEquals(prompt.startsWith("Verify the candidate."), true);
    assertEquals(prompt.includes(`+// the new comment`), true);
    assertEquals(prompt.includes(`+// the old comment`), false);
    assertEquals(prompt.includes(base), true);
  } finally {
    await rm(repo.dir, { recursive: true });
    await rm(state, { recursive: true });
  }
});

test("a base equal to the head gives the verifier no diff", async () => {
  const repo = await prepareScratchRepository("freeform-base-same-r-");
  const state = await mkdtemp(join(tmpdir(), "freeform-base-same-s-"));
  try {
    const head = await commitSource(repo.dir, "// kept\n", "only");
    const finished = { status: "succeeded" } as unknown as ExecutionOutcome;
    let prompt = "";
    await withFreeformWorkspace(
      assignment(head, head),
      { repository: () => Promise.resolve(repo.dir), stateDir: state },
      AbortSignal.timeout(60_000),
      (_workspace, given) => {
        prompt = String((given.input as { prompt: string }).prompt);
        return Promise.resolve(finished);
      },
    );
    assertEquals(prompt, "Verify the candidate.");
  } finally {
    await rm(repo.dir, { recursive: true });
    await rm(state, { recursive: true });
  }
});

test("a workspace with no base commit fails with that reason before any model starts", async () => {
  const repo = await prepareScratchRepository("freeform-base-missing-r-");
  const state = await mkdtemp(join(tmpdir(), "freeform-base-missing-s-"));
  try {
    const head = await commitSource(repo.dir, "// kept\n", "only");
    const absent = "1".repeat(40);
    let started = false;
    const outcome = await withFreeformWorkspace(
      assignment(absent, head),
      { repository: () => Promise.resolve(repo.dir), stateDir: state },
      AbortSignal.timeout(60_000),
      () => {
        started = true;
        return Promise.reject(new Error("no model should start"));
      },
    );
    const reported = JSON.stringify(outcome);
    assertEquals(outcome.status, "failed");
    assertEquals(started, false);
    assertEquals(reported.includes("FREEFORM_CHECKOUT_BASE_UNAVAILABLE"), true);
    assertEquals(reported.includes("has no base commit"), true);
  } finally {
    await rm(repo.dir, { recursive: true });
    await rm(state, { recursive: true });
  }
});

test("a base diff larger than the prompt room is cut so the verifier still starts", async () => {
  const repo = await prepareScratchRepository("freeform-base-big-r-");
  const state = await mkdtemp(join(tmpdir(), "freeform-base-big-s-"));
  try {
    const base = await commitSource(repo.dir, "export const a = 1;\n", "base");
    const head = await commitSource(
      repo.dir,
      Array.from(
        { length: 4_000 },
        (_, line) => `export const added${line} = "${"y".repeat(30)}";`,
      ).join("\n") + "\n",
      "head",
    );
    const verifier = {
      ...assignment(base, head),
      input: {
        ...(assignment(base, head).input as Record<string, unknown>),
        maxTurns: 50,
        timeout: "60m",
        maxCostUsd: 6,
        allowedTools: ["Read", "Glob", "Grep"],
        repositoryId: "00000000-0000-4000-8000-000000000001",
      },
    } as unknown as JobAssignment;
    const finished = { status: "succeeded" } as unknown as ExecutionOutcome;
    let prompt = "";
    let accepted = false;
    const outcome = await withFreeformWorkspace(
      verifier,
      { repository: () => Promise.resolve(repo.dir), stateDir: state },
      AbortSignal.timeout(60_000),
      (_workspace, given) => {
        prompt = String((given.input as { prompt: string }).prompt);
        const request = readFreeformRequest(given, {
          prefix: "CLAUDE_HARNESS",
          title: "t",
        });
        accepted = "prompt" in request;
        return Promise.resolve(finished);
      },
    );
    assertEquals(outcome, finished);
    assertEquals(prompt.length <= FREEFORM_PROMPT_MAX_CHARACTERS, true);
    assertEquals(prompt.length > FREEFORM_PROMPT_MAX_CHARACTERS - 200, true);
    assertEquals(prompt.includes("The diff was cut short"), true);
    assertEquals(prompt.includes("+export const added0 "), true);
    assertEquals(accepted, true);
  } finally {
    await rm(repo.dir, { recursive: true });
    await rm(state, { recursive: true });
  }
});

test("a prompt over the limit fails in plain words", () => {
  const outcome = readFreeformRequest(
    {
      attemptId: "attempt-long",
      input: {
        prompt: "p".repeat(FREEFORM_PROMPT_MAX_CHARACTERS + 1),
        maxTurns: 5,
        timeout: "5m",
        maxCostUsd: 1,
        allowedTools: ["Read"],
      },
    } as unknown as JobAssignment,
    { prefix: "CLAUDE_HARNESS", title: "t" },
  );
  const reported = JSON.stringify(outcome);
  assertEquals(reported.includes("CLAUDE_HARNESS_INPUT_INVALID"), true);
  assertEquals(
    reported.includes(
      "The step's instructions are longer than the 65,536 characters an agent accepts.",
    ),
    true,
  );
});

test("a prompt exactly at the limit is one an agent accepts", () => {
  const request = readFreeformRequest(
    {
      attemptId: "attempt-at-limit",
      input: {
        prompt: "p".repeat(FREEFORM_PROMPT_MAX_CHARACTERS),
        maxTurns: 5,
        timeout: "5m",
        maxCostUsd: 1,
        allowedTools: ["Read"],
      },
    } as unknown as JobAssignment,
    { prefix: "CLAUDE_HARNESS", title: "t" },
  );
  assertEquals("prompt" in request, true);
});
