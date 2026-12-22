import { test } from "node:test";
import { rm, writeFile } from "node:fs/promises";
import { assertEquals } from "../helpers/assert.ts";
import {
  checkpointWhile,
  harnessCheckpoints,
  liveChangesArtifactName,
} from "../../apps/worker/src/harness-checkpoints.ts";
import type { PublishArtifact } from "../../apps/worker/src/task-brief.ts";
import { ClaudeStreamParser } from "../../apps/worker/src/claude-harness.ts";
import { gitText, prepareScratchRepository } from "../helpers/harness.ts";
import { localAssignment } from "../helpers/worker-execution/recovery-support.ts";

type Published = Parameters<PublishArtifact>[0];

function recordingPublisher() {
  const published: Published[] = [];
  const publish: PublishArtifact = (request) => {
    published.push(request);
    return Promise.resolve({
      artifactId: "live-artifact",
      versionId: `version-${published.length}`,
      sha256: "0".repeat(64),
    });
  };
  return { published, publish };
}

async function untilPublished(
  published: readonly Published[],
  count: number,
): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (published.length < count) {
    if (Date.now() > deadline) {
      throw new Error(
        `only ${published.length} of ${count} checkpoints published`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("each edit step publishes a new version of one live patch, chained to the last", async () => {
  const repo = await prepareScratchRepository("harness-checkpoints-");
  const assignment = localAssignment();
  const { published, publish } = recordingPublisher();
  try {
    const checkpoints = harnessCheckpoints({
      assignment,
      repository: repo.dir,
      baseSha: repo.baseSha,
      publish,
      source: "claude-harness",
      secrets: () => Promise.resolve([]),
      signal: new AbortController().signal,
    });
    await writeFile(repo.notesPath, "first edit\n");
    checkpoints.request();
    checkpoints.request();
    await writeFile(`${repo.dir}/added.txt`, "a new file\n");
    await checkpoints.settle();

    assertEquals(published.length, 1);
    const [first] = published;
    assertEquals(first.artifactType, "patch");
    assertEquals(first.mediaType, "text/x-diff");
    const session = /-([0-9a-f]{8})\.diff$/.exec(first.name)?.[1] ?? "";
    assertEquals(
      first.name,
      liveChangesArtifactName(assignment.jobId, assignment.fence, session),
    );
    assertEquals(
      first.idempotencyKey,
      `patch-checkpoint:${assignment.jobId}:${assignment.fence}:${session}:1`,
    );
    assertEquals(first.parentVersionId, undefined);
    assertEquals(first.metadata, { source: "claude-harness", checkpoint: 1 });
    const text = new TextDecoder().decode(first.bytes);
    assertEquals(text.includes("+first edit"), true);
    assertEquals(text.includes("b/added.txt"), true);
    assertEquals(
      await gitText(repo.dir, ["diff", "--cached", "--name-only"]),
      "",
    );
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("a second step chains to the first version and an unchanged tree publishes nothing", async () => {
  const repo = await prepareScratchRepository("harness-checkpoints-chain-");
  const { published, publish } = recordingPublisher();
  try {
    const checkpoints = harnessCheckpoints({
      assignment: localAssignment(),
      repository: repo.dir,
      baseSha: repo.baseSha,
      publish,
      source: "codex-harness",
      secrets: () => Promise.resolve([]),
      signal: new AbortController().signal,
    });
    await writeFile(repo.notesPath, "one\n");
    checkpoints.request();
    await checkpointWhile(checkpoints, 60_000, async () => {
      checkpoints.request();
      await untilPublished(published, 1);
      checkpoints.request();
      checkpoints.request();
      await writeFile(repo.notesPath, "two\n");
      checkpoints.request();
    });

    assertEquals(published.map((request) => request.parentVersionId), [
      undefined,
      "version-1",
    ]);
    assertEquals(published.map((request) => request.metadata?.checkpoint), [
      1,
      2,
    ]);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("a patch holding a secret is never published and stops later checkpoints", async () => {
  const repo = await prepareScratchRepository("harness-checkpoints-secret-");
  const { published, publish } = recordingPublisher();
  let patchCaptured!: () => void;
  const firstPatchCaptured = new Promise<void>((resolve) => {
    patchCaptured = resolve;
  });
  try {
    const checkpoints = harnessCheckpoints({
      assignment: localAssignment(),
      repository: repo.dir,
      baseSha: repo.baseSha,
      publish,
      source: "claude-harness",
      secrets: () => {
        patchCaptured();
        return Promise.resolve(["lease-token-value"]);
      },
      signal: new AbortController().signal,
    });
    await writeFile(repo.notesPath, "token lease-token-value\n");
    checkpoints.request();
    await firstPatchCaptured;
    await writeFile(repo.notesPath, "clean now\n");
    checkpoints.request();
    await checkpoints.settle();

    assertEquals(published.length, 0);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("the Claude stream asks for a checkpoint when an edit tool call returns", () => {
  let steps = 0;
  const parser = new ClaudeStreamParser(undefined, () => steps++);
  const session = { session_id: "session-1" };
  const lines = [
    { type: "system", subtype: "init", ...session },
    {
      type: "assistant",
      ...session,
      message: {
        id: "m1",
        content: [
          { type: "tool_use", id: "read-1", name: "Read", input: {} },
          { type: "tool_use", id: "edit-1", name: "Edit", input: {} },
        ],
      },
    },
    {
      type: "user",
      ...session,
      message: {
        content: [{ type: "tool_result", tool_use_id: "read-1" }],
      },
    },
    {
      type: "user",
      ...session,
      message: {
        content: [{ type: "tool_result", tool_use_id: "edit-1" }],
      },
    },
    {
      type: "user",
      ...session,
      message: {
        content: [{ type: "tool_result", tool_use_id: "edit-1" }],
      },
    },
  ];
  parser.feed(
    new TextEncoder().encode(
      lines.map((line) => JSON.stringify(line)).join("\n") + "\n",
    ),
  );

  assertEquals(steps, 1);
  assertEquals(parser.state.malformed, false);
});

test("a restarted worker publishes to a fresh live artifact instead of colliding", async () => {
  const repo = await prepareScratchRepository("harness-checkpoints-restart-");
  const assignment = localAssignment();
  const { published, publish } = recordingPublisher();
  try {
    const options = {
      assignment,
      repository: repo.dir,
      baseSha: repo.baseSha,
      publish,
      source: "claude-harness",
      secrets: () => Promise.resolve([]),
      signal: new AbortController().signal,
    };
    await writeFile(repo.notesPath, "before restart\n");
    const first = harnessCheckpoints(options);
    first.request();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await first.settle();
    const second = harnessCheckpoints(options);
    second.request();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await second.settle();

    assertEquals(published.length, 2);
    assertEquals(published[0]!.name === published[1]!.name, false);
    assertEquals(
      published[0]!.idempotencyKey === published[1]!.idempotencyKey,
      false,
    );
    assertEquals(published[1]!.parentVersionId, undefined);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("reverting every edit publishes an empty checkpoint so the panel stops showing them", async () => {
  const repo = await prepareScratchRepository("harness-checkpoints-revert-");
  const { published, publish } = recordingPublisher();
  try {
    const checkpoints = harnessCheckpoints({
      assignment: localAssignment(),
      repository: repo.dir,
      baseSha: repo.baseSha,
      publish,
      source: "claude-harness",
      secrets: () => Promise.resolve([]),
      signal: new AbortController().signal,
    });
    const original = await gitText(repo.dir, ["show", "HEAD:notes.txt"]);
    await writeFile(repo.notesPath, "an edit\n");
    checkpoints.request();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await writeFile(repo.notesPath, `${original}\n`);
    checkpoints.request();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await checkpoints.settle();

    assertEquals(published.map((request) => request.bytes.byteLength > 0), [
      true,
      false,
    ]);
    assertEquals(published[1]!.parentVersionId, "version-1");
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});
