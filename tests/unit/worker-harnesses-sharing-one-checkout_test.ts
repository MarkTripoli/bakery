import { assert, assertEquals } from "@std/assert";
import { createCodexHarnessExecutor } from "../../apps/worker/src/codex-harness.ts";
import { createClaudeHarnessExecutor } from "../../apps/worker/src/claude-harness.ts";
import { createHarnessDispatchExecutor } from "../../apps/worker/src/harness-dispatch.ts";
import {
  createHarnessBusyLatch,
  harnessRestoreMarkerPath,
} from "../../apps/worker/src/harness-common.ts";
import { canonicalJson } from "../../apps/server/src/platform/canonical-json.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";
import { localAssignment } from "../helpers/worker-execution/recovery-support.ts";
import { prepareScratchRepository } from "../helpers/harness.ts";
import { syntheticAuthSource } from "../helpers/harness-auth.ts";
import { stat, writeFile, chmod, mkdir, readFile } from "node:fs/promises";

const RUN_PERMISSIONS = { sanitizeResources: false, sanitizeOps: false };

async function sha256Hex(text: string | Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    typeof text === "string"
      ? new TextEncoder().encode(text)
      : new Uint8Array(text),
  );
  return Array.from(
    new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

async function exists(path: string): Promise<boolean> {
  return await stat(path).then(() => true, () => false);
}

async function waitFor(path: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await exists(path)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("the fake coding agent never started");
}

async function slowEditingAgent(
  repository: string,
  outside: string,
): Promise<string> {
  const executable = `${outside}/fake-agent`;
  await writeFile(
    executable,
    [
      "#!/bin/sh",
      'if [ "${1:-}" = "--version" ]; then echo "codex-cli 0.0.0-fake"; exit 0; fi',
      `echo 'half-done work' > '${repository}/work-in-progress.txt'`,
      `echo 'edited' >> '${repository}/README.md'`,
      `touch '${outside}/started'`,
      `while [ ! -e '${outside}/release' ]; do sleep 0.05; done`,
      "exit 0",
      "",
    ].join("\n"),
  );
  await chmod(executable, 0o755);
  return executable;
}

async function codexAssignment(repository: string): Promise<JobAssignment> {
  const config = {
    schemaVersion: 1,
    workflow: { kind: "fixed" },
    branches: { base: "main", allowedPatterns: ["feature/*"] },
    worktree: { root: ".bakery/worktrees" },
  };
  return {
    ...localAssignment(),
    agentSessionId: crypto.randomUUID(),
    agentConfig: { harness: "codex" },
    input: {
      repositoryId: crypto.randomUUID(),
      planArtifact: crypto.randomUUID(),
      repositoryProfile: {
        organizationId: crypto.randomUUID(),
        applicationId: crypto.randomUUID(),
        repositoryId: crypto.randomUUID(),
        id: crypto.randomUUID(),
        revision: 1,
        digest: await sha256Hex(canonicalJson(config)),
        config,
        observationId: null,
        observationDigest: null,
        baseSha: null,
      },
      instructions: "Change a file.",
      scratchDir: repository,
    },
  } as unknown as JobAssignment;
}

function recordingPublisher(published: string[]) {
  return () => async (request: { readonly bytes: Uint8Array }) => {
    const text = new TextDecoder().decode(request.bytes);
    published.push(text);
    return {
      artifactId: crypto.randomUUID(),
      versionId: crypto.randomUUID(),
      sha256: await sha256Hex(request.bytes),
    };
  };
}

Deno.test({
  name:
    "a readiness pass by an idle harness keeps the work of another harness running in the same checkout",
  ...RUN_PERMISSIONS,
  fn: async () => {
    const scratch = await prepareScratchRepository("bakery-two-harnesses-");
    const repository = scratch.dir;
    const outside = await Deno.makeTempDir({ prefix: "bakery-two-out-" });
    const stateDir = `${outside}/state`;
    await mkdir(stateDir, { mode: 0o700 });
    const executable = await slowEditingAgent(repository, outside);
    const published: string[] = [];
    const publishFor = recordingPublisher(published);
    const codex = createCodexHarnessExecutor({
      publishFor,
      repositoryFor: () => repository,
      repository,
      stateDir,
      codexExecutable: executable,
      authSourceDir: syntheticAuthSource("auth.json"),
      timeLimitMs: 30000,
    });
    const claude = createClaudeHarnessExecutor(
      {
        publishFor,
        repositoryFor: () => repository,
        repository,
        stateDir,
        claudeExecutable: executable,
        authSourceDir: syntheticAuthSource(".credentials.json"),
        timeLimitMs: 30000,
      } as unknown as Parameters<typeof createClaudeHarnessExecutor>[0],
    );
    const worker = createHarnessDispatchExecutor(
      new Map([["claude_code", claude], ["codex", codex]]),
      claude,
    );
    const running = worker.execute(
      await codexAssignment(repository),
      new AbortController().signal,
    );
    await waitFor(`${outside}/started`);

    const checks = await worker.readinessChecks!();

    assert(await exists(`${repository}/work-in-progress.txt`));
    assert(
      (await readFile(`${repository}/README.md`, "utf8")).includes("edited"),
    );
    assertEquals(
      checks.find((check) => check.checkId === "capability:git")?.status,
      "pass",
    );
    await writeFile(`${outside}/release`, "");
    assertEquals((await running).status, "completed");
    const patch = published.join("\n");
    assert(patch.includes("work-in-progress.txt"));
    assert(patch.includes("+edited"));
  },
});

Deno.test({
  name: "harnesses on different checkouts keep independent guards and markers",
  ...RUN_PERMISSIONS,
  fn: async () => {
    const first = await prepareScratchRepository("bakery-checkout-a-");
    const second = await prepareScratchRepository("bakery-checkout-b-");
    const stateDir = await Deno.makeTempDir({ prefix: "bakery-state-" });
    const firstLatch = createHarnessBusyLatch(first.dir);
    const secondLatch = createHarnessBusyLatch(second.dir);

    assert(firstLatch.acquire());
    try {
      assert(secondLatch.acquire());
      secondLatch.release();
      assertEquals(createHarnessBusyLatch(first.dir).isBusy(), true);
      assertEquals(createHarnessBusyLatch(second.dir).isBusy(), false);
    } finally {
      firstLatch.release();
    }
    assert(
      harnessRestoreMarkerPath(stateDir, first.dir) !==
        harnessRestoreMarkerPath(stateDir, second.dir),
    );
    assertEquals(
      harnessRestoreMarkerPath(stateDir, first.dir),
      harnessRestoreMarkerPath(stateDir, `${first.dir}/.`),
    );
  },
});
