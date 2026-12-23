import { createProviderRunMeter } from "../../apps/worker/src/measured-usage.ts";
import { largeInputTools } from "../../apps/worker/src/large-inputs.ts";
import { isStreamFault } from "../../packages/persistence/src/attempts.ts";
import {
  assert,
  assertEquals,
  assertFalse,
  assertThrows,
} from "../helpers/assert.ts";
import {
  FAKE_CLAUDE_VERSION_PRELUDE,
  SYNTHETIC_CLAUDE_CREDENTIALS,
} from "../helpers/harness-auth.ts";
import {
  claudeConfigDirectory,
  createClaudeHarnessExecutor,
  selectClaudeResumeSession,
} from "../../apps/worker/src/claude-harness.ts";
import type { ToolGatewayFactory } from "../../apps/worker/src/tool-gateway.ts";
import {
  outcomeResult,
  parseActionOutput,
} from "../../apps/worker/src/supervisor-support.ts";
import {
  contractSchemas,
  workerActionOutputSchema,
} from "../../packages/contracts/src/contracts.ts";
import { canonicalJson } from "../../apps/server/src/platform/canonical-json.ts";
import type { JobAssignment, JsonValue } from "../../apps/worker/src/types.ts";
import { localAssignment } from "../helpers/worker-execution/recovery-support.ts";
import {
  ADD_FILE_BESIDE_INPUTS,
  pinnedBrief,
} from "../helpers/harness-context-fixture.ts";
import {
  PINNED_SKILL_TEXT,
  pinnedSkill,
} from "../helpers/harness-skill-fixture.ts";
import { TIMED_OUT_WORK_KEPT_DETAIL } from "../../apps/worker/src/harness-common.ts";
import { gitText, prepareScratchRepository } from "../helpers/harness.ts";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const SESSION_ID = "00000000-0000-4000-8000-000000000001";

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    bytes as unknown as BufferSource,
  );
  return Array.from(
    new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

async function repositoryProfile() {
  const config = {
    schemaVersion: 1,
    workflow: { kind: "fixed" },
    branches: { base: "main", allowedPatterns: ["feature/*"] },
    worktree: { root: ".bakery/worktrees" },
  };
  return {
    organizationId: crypto.randomUUID(),
    applicationId: crypto.randomUUID(),
    repositoryId: crypto.randomUUID(),
    id: crypto.randomUUID(),
    revision: 1,
    digest: await sha256Hex(new TextEncoder().encode(canonicalJson(config))),
    config,
    observationId: null,
    observationDigest: null,
    baseSha: null,
  };
}

async function assignment(
  scratchDir: string,
  instructions = "Do not change any file.",
): Promise<JobAssignment> {
  const base = localAssignment();
  return {
    ...base,
    agentSessionId: crypto.randomUUID(),
    input: {
      repositoryId: crypto.randomUUID(),
      planArtifact: crypto.randomUUID(),
      repositoryProfile: await repositoryProfile(),
      instructions,
      scratchDir,
    },
  } as JobAssignment;
}

async function fakeClaude(
  dir: string,
  body: string,
  makeRepositoryChange = true,
): Promise<string> {
  const authSource = `${dir}/auth-source`;
  await mkdir(authSource, { recursive: true, mode: 0o700 });
  await writeFile(
    `${authSource}/.credentials.json`,
    SYNTHETIC_CLAUDE_CREDENTIALS,
  );
  const path = `${dir}/fake-claude`;
  const change = makeRepositoryChange && body.includes('"subtype":"success"')
    ? `printf 'changed\\n' >> "$PWD/notes.txt"\n`
    : "";
  await writeFile(
    path,
    `#!/bin/sh\n${FAKE_CLAUDE_VERSION_PRELUDE}\n${change}${body}\n`,
  );
  await chmod(path, 0o755);
  return path;
}

test("Claude rejects a successful run that makes no repository changes", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-no-changes-");
  const fake = await fakeClaude(
    scratch.dir,
    `printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0"}'\nprintf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"${SESSION_ID}"}'`,
    false,
  );
  const outcome = await executorFor(scratch.dir, fake).execute(
    await assignment(scratch.dir),
    new AbortController().signal,
  );
  assertEquals(outcome.status, "failed");
  if (outcome.status !== "failed") throw new Error("unreachable");
  assertEquals(
    (outcome.fault as Record<string, unknown>).code,
    "CLAUDE_HARNESS_NO_CHANGES",
  );
});

test("Claude completes an outlined phase that makes no repository changes", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-phase-only-");
  const fake = await fakeClaude(
    scratch.dir,
    `printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0"}'\nprintf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"${SESSION_ID}"}'`,
    false,
  );
  const base = await assignment(scratch.dir);
  const outcome = await executorFor(scratch.dir, fake).execute(
    {
      ...base,
      input: {
        ...(base.input as Record<string, unknown>),
        phase: { number: 2, total: 2, title: "Wire the flag" },
      },
    } as JobAssignment,
    new AbortController().signal,
  );
  assertEquals(outcome.status, "completed");
  if (outcome.status !== "completed") throw new Error("unreachable");
  const result = workerActionOutputSchema("harness.implement").parse(
    outcome.result,
  ) as Record<string, unknown>;
  assertEquals(
    result.headSha,
    (await gitText(scratch.dir, ["rev-parse", "HEAD"])).trim(),
  );
});

function executorFor(
  dir: string,
  executable: string,
  timeLimitMs = 5_000,
  options: {
    readonly publicationCount?: { count: number };
    readonly requests?: {
      artifactType: string;
      mediaType: string;
      subjectHeadSha?: string | null;
    }[];
    readonly authSourceDir?: string;
    readonly model?: string;
    readonly effort?: string;
    readonly onSignInExpired?: () => void;
  } = {},
) {
  return createClaudeHarnessExecutor({
    ...(options.onSignInExpired === undefined
      ? {}
      : { onSignInExpired: options.onSignInExpired }),
    publishFor: () => async (request) => {
      if (options.publicationCount) options.publicationCount.count++;
      options.requests?.push(request);
      return {
        artifactId: crypto.randomUUID(),
        versionId: crypto.randomUUID(),
        sha256: await sha256Hex(request.bytes),
      };
    },
    repositoryFor: () => dir,
    claudeExecutable: executable,
    stateDir: `${dir}/worker-state`,
    authSourceDir: options.authSourceDir ?? `${dir}/auth-source`,
    timeLimitMs,
    ...(options.model === undefined ? {} : { model: options.model }),
    ...(options.effort === undefined ? {} : { effort: options.effort }),
  });
}

test("Claude stream metadata, stdin prompt, api_retry, telemetry and argv stay normalized", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-unit-");
  const argsPath = `${scratch.dir}/args.txt`;
  const promptPath = `${scratch.dir}/prompt.txt`;
  const fake = await fakeClaude(
    scratch.dir,
    `cat > '${promptPath}'
printf '%s\\n' "$@" > '${argsPath}'
printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0","model":"claude-sonnet","capabilities":["git","shell"]}'
printf '%s\\n' '{"type":"system","subtype":"api_retry","attempt":2,"retry_delay_ms":250}'
printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"${SESSION_ID}","total_cost_usd":0.25}'`,
  );
  const value = await assignment(scratch.dir);
  const meter = createProviderRunMeter();
  const outcome = await meter.run(() =>
    executorFor(scratch.dir, fake).execute(value, new AbortController().signal)
  );
  assertEquals(outcome.status, "completed");
  if (outcome.status !== "completed") throw new Error("unreachable");
  const receipt = meter.attach(value, outcome, undefined).usage;
  assertEquals(
    [receipt?.provider, receipt?.model],
    ["anthropic", "claude-sonnet"],
  );
  const result = workerActionOutputSchema("harness.implement").parse(
    outcome.result,
  ) as Record<string, unknown>;
  assertEquals(result.sessionId, value.agentSessionId);
  assert(!JSON.stringify(result).includes(SESSION_ID));
  assertEquals(result.claudeCodeVersion, "2.1.0");
  assertEquals(result.model, "claude-sonnet");
  assertEquals(result.capabilities, ["git", "shell"]);
  assertEquals(result.events, [{
    type: "api_retry",
    attempt: 2,
    delayMs: 250,
  }]);
  assertEquals(result.telemetry, { total_cost_usd: 0.25 });
  assertFalse("usage" in outcome);
  const args = await readFile(argsPath, "utf8");
  const prompt = await readFile(promptPath, "utf8");
  assert(args.includes("-p\n"));
  assert(prompt.includes("Do not change any file."));
  assertFalse(args.includes("Implement the task pinned by plan artifact"));
  assert(args.includes("--output-format\nstream-json\n"));
  assert(args.includes("--verbose\n"));
  assert(args.includes("--restricted\n"));
  assert(args.includes("--tools\nRead,Edit,Write,Glob,Grep\n"));
  assert(args.includes("--permission-mode\nacceptEdits\n"));
  assert(args.includes("--permission-prompts\nnone\n"));
  assert(args.includes("--allowedTools\nRead,Edit,Write,Glob,Grep\n"));
  assertFalse(args.includes("Bash"));
});

test("the Claude build prompt says the agent has file tools only and no shell", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-no-shell-");
  const promptPath = `${scratch.dir}/prompt.txt`;
  const fake = await fakeClaude(
    scratch.dir,
    `cat > '${promptPath}'
printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0"}'
printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"${SESSION_ID}"}'`,
  );
  const outcome = await executorFor(scratch.dir, fake).execute(
    await assignment(scratch.dir),
    new AbortController().signal,
  );
  assertEquals(outcome.status, "completed");
  const prompt = await readFile(promptPath, "utf8");
  assert(prompt.includes("You have file tools only and cannot run commands."));
  assert(prompt.includes("handled by Bakery."));
});

test("Claude completes after a tool result line larger than 64 KiB", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-long-line-");
  const fake = await fakeClaude(
    scratch.dir,
    `cat > /dev/null
printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0"}'
printf '%s' '{"type":"user","session_id":"${SESSION_ID}","content":"'
dd if=/dev/zero bs=200000 count=1 2>/dev/null | tr '\\0' x
printf '%s\\n' '"}'
printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"${SESSION_ID}"}'`,
  );
  const outcome = await executorFor(scratch.dir, fake).execute(
    await assignment(scratch.dir),
    new AbortController().signal,
  );
  assertEquals(outcome.status, "completed");
});

test("Claude completes after a 9 MiB output line", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-9mib-line-");
  const fake = await fakeClaude(
    scratch.dir,
    `cat > /dev/null
printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0"}'
printf '%s' '{"type":"user","session_id":"${SESSION_ID}","content":"'
head -c 9437184 /dev/zero | tr '\\0' x
printf '%s\\n' '"}'
printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"${SESSION_ID}"}'`,
  );
  const outcome = await executorFor(scratch.dir, fake).execute(
    await assignment(scratch.dir),
    new AbortController().signal,
  );
  assertEquals(outcome.status, "completed");
});

test("a non-zero exit after a line past the bound names the limit", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-over-exit-");
  const fake = await fakeClaude(
    scratch.dir,
    `cat > /dev/null
printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0"}'
head -c 70000000 /dev/zero | tr '\\0' a; printf '\\n'
exit 1`,
  );
  const outcome = await executorFor(scratch.dir, fake).execute(
    await assignment(scratch.dir),
    new AbortController().signal,
  );
  assertEquals(outcome.status, "failed");
  if (outcome.status !== "failed") throw new Error("unreachable");
  const fault = outcome.fault as Record<string, unknown>;
  assertEquals(fault.code, "CLAUDE_HARNESS_EXIT_NONZERO");
  const detail = String(fault.detail);
  assert(
    detail.includes("a line over the 67108864 byte (64 MiB) stream line limit"),
    detail,
  );
});

for (
  const [name, tail, expected] of [
    [
      "an error subtype Bakery does not know is not repeated",
      `printf '%s\\n' '{"type":"result","subtype":"sk_private_value","is_error":true,"session_id":"SESSION"}'`,
      "the agent ended with an error (unknown)",
    ],
    [
      "a line past the bound is named",
      `head -c 70000000 /dev/zero | tr '\\0' a; printf '\\n'`,
      "a line over the 67108864 byte (64 MiB) stream line limit",
    ],
  ]
) {
  test(name, async () => {
    const scratch = await prepareScratchRepository("bakery-claude-fault-");
    const fake = await fakeClaude(
      scratch.dir,
      `cat > /dev/null
printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0"}'
${tail.replace("SESSION", SESSION_ID)}`,
    );
    const outcome = await executorFor(scratch.dir, fake).execute(
      await assignment(scratch.dir),
      new AbortController().signal,
    );
    assertEquals(outcome.status, "failed");
    if (outcome.status !== "failed") throw new Error("unreachable");
    const detail = String((outcome.fault as Record<string, unknown>).detail);
    assert(detail.includes(expected), detail);
    assertEquals(detail.includes("sk_private_value"), false);
  });
}

test("a failed Claude result says how the agent ended", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-ended-");
  const fake = await fakeClaude(
    scratch.dir,
    `cat > /dev/null
printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0"}'
printf '%s\\n' '{"type":"result","subtype":"error_during_execution","is_error":true,"session_id":"${SESSION_ID}"}'`,
  );
  const outcome = await executorFor(scratch.dir, fake).execute(
    await assignment(scratch.dir),
    new AbortController().signal,
  );
  assertEquals(outcome.status, "failed");
  if (outcome.status !== "failed") throw new Error("unreachable");
  assert(
    String((outcome.fault as Record<string, unknown>).detail).includes(
      "the agent ended with an error (error_during_execution)",
    ),
  );
});

test("malformed Claude stream cannot fabricate completion", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-malformed-");
  const fake = await fakeClaude(
    scratch.dir,
    `printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}"}'
printf '%s' '{"type":"result","subtype":"success"'`,
  );
  const outcome = await executorFor(
    scratch.dir,
    fake,
  ).execute(await assignment(scratch.dir), new AbortController().signal);
  assertEquals(outcome.status, "failed");
  if (outcome.status !== "failed") throw new Error("unreachable");
  assertEquals(
    (outcome.fault as Record<string, unknown>).code,
    "CLAUDE_HARNESS_EXIT_NONZERO",
  );
  assertFalse("usage" in outcome);
});

test("Claude resume requires identity, revision and checkpoint proof", () => {
  const base = localAssignment() as JobAssignment;
  const agentSessionId = base.agentSessionId ?? crypto.randomUUID();
  const checkpoint = {
    agentSessionId,
    nativeSessionId: SESSION_ID,
    worktreeRevision: "base-sha",
    resumeHandleRef: "checkpoint-1",
  };
  const input = {
    resume: {
      sessionId: SESSION_ID,
      worktreeRevision: "base-sha",
      resumeHandleRef: "checkpoint-1",
    },
  };
  assertEquals(
    selectClaudeResumeSession(
      { agentSessionId, currentCheckpoints: [checkpoint] },
      input,
      "base-sha",
    ),
    SESSION_ID,
  );
  assertEquals(
    selectClaudeResumeSession(
      { agentSessionId, currentCheckpoints: [checkpoint] },
      input,
      "changed-sha",
    ),
    undefined,
  );
});

test("Claude adapter maps invalid input and unsupported actions", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-faults-");
  const fake = await fakeClaude(scratch.dir, "exit 0");
  const executor = executorFor(scratch.dir, fake);
  const invalid = {
    ...localAssignment(),
    input: {},
  } as JobAssignment;
  const invalidOutcome = await executor.execute(
    invalid,
    new AbortController().signal,
  );
  assertEquals(invalidOutcome.status, "failed");
  if (invalidOutcome.status !== "failed") throw new Error("unreachable");
  assertEquals(
    (invalidOutcome.fault as Record<string, unknown>).code,
    "CLAUDE_HARNESS_INPUT_INVALID",
  );
  assertEquals(
    (invalidOutcome.fault as Record<string, unknown>).retryable,
    false,
  );

  const unsupported = {
    ...localAssignment(),
    action: "quality.check",
  } as JobAssignment;
  const unsupportedOutcome = await executor.execute(
    unsupported,
    new AbortController().signal,
  );
  assertEquals(unsupportedOutcome.status, "failed");
  if (unsupportedOutcome.status !== "failed") throw new Error("unreachable");
  assertEquals(
    (unsupportedOutcome.fault as Record<string, unknown>).code,
    "CLAUDE_HARNESS_ACTION_UNSUPPORTED",
  );
  assertEquals(
    (unsupportedOutcome.fault as Record<string, unknown>).retryable,
    false,
  );
});

test("Claude rejects contradictory terminal/session/version streams and overflow", async () => {
  const cases = [
    {
      name: "failure then success",
      body:
        `printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0"}'
printf '%s\\n' '{"type":"result","subtype":"error","is_error":true,"session_id":"${SESSION_ID}"}'
printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"${SESSION_ID}"}'`,
    },
    {
      name: "result before init",
      body:
        `printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"${SESSION_ID}"}'
printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0"}'`,
    },
    {
      name: "assistant before init",
      body: `printf '%s\\n' '{"type":"assistant","message":"early"}'
printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0"}'
printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"${SESSION_ID}"}'`,
    },
    {
      name: "user before init",
      body: `printf '%s\\n' '{"type":"user","message":"early"}'
printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0"}'
printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"${SESSION_ID}"}'`,
    },
    {
      name: "assistant after result",
      body:
        `printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0"}'
printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"${SESSION_ID}"}'
printf '%s\\n' '{"type":"assistant","message":"late"}'`,
    },
    {
      name: "init after result",
      body:
        `printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0"}'
printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"${SESSION_ID}"}'
printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0"}'`,
    },
    {
      name: "event session identity changes",
      body:
        `printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0"}'
printf '%s\\n' '{"type":"system","subtype":"api_retry","session_id":"00000000-0000-4000-8000-000000000003","retry_delay_ms":50}'
printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"${SESSION_ID}"}'`,
    },
    {
      name: "session identity changes",
      body:
        `printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0"}'
printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"00000000-0000-4000-8000-000000000003"}'`,
    },
    {
      name: "missing Claude version",
      body:
        `printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}"}'
printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"${SESSION_ID}"}'`,
    },
    {
      name: "parser overflow",
      body: `printf '%s' '{"type":"assistant","message":"'
dd if=/dev/zero bs=1048576 count=9 2>/dev/null | tr '\\0' x
printf '%s\\n' '"}'`,
    },
  ];
  for (const item of cases) {
    const scratch = await prepareScratchRepository(
      `bakery-claude-${item.name.replaceAll(" ", "-")}-`,
    );
    const fake = await fakeClaude(scratch.dir, item.body);
    const publicationCount = { count: 0 };
    const outcome = await executorFor(
      scratch.dir,
      fake,
      5_000,
      { publicationCount },
    ).execute(
      await assignment(scratch.dir),
      new AbortController().signal,
    );
    assertEquals(publicationCount.count, 0, item.name);
    assertEquals(outcome.status, "failed", item.name);
    if (outcome.status !== "failed") throw new Error("unreachable");
    assertEquals(
      (outcome.fault as Record<string, unknown>).code,
      "CLAUDE_HARNESS_EXIT_NONZERO",
      item.name,
    );
  }
});

test("Claude accepts documented startup hook and plugin records before init", async () => {
  const scratch = await prepareScratchRepository(
    "bakery-claude-startup-hooks-",
  );
  const fake = await fakeClaude(
    scratch.dir,
    `printf '%s\\n' '{"type":"system","subtype":"plugin_install","status":"started"}'
printf '%s\\n' '{"type":"system","subtype":"hook_started","session_id":"${SESSION_ID}"}'
printf '%s\\n' '{"type":"system","subtype":"hook_progress","session_id":"${SESSION_ID}"}'
printf '%s\\n' '{"type":"system","subtype":"hook_response","session_id":"${SESSION_ID}"}'
printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0"}'
printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"${SESSION_ID}"}'`,
  );
  const outcome = await executorFor(
    scratch.dir,
    fake,
  ).execute(
    await assignment(scratch.dir),
    new AbortController().signal,
  );
  assertEquals(outcome.status, "completed");
});
test("Claude retry events remain observable on failure and timeout", async () => {
  const failureScratch = await prepareScratchRepository(
    "bakery-claude-retry-failure-",
  );
  const failureFake = await fakeClaude(
    failureScratch.dir,
    `printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0"}'
printf '%s\\n' '{"type":"system","subtype":"api_retry","attempt":3,"retry_delay_ms":125}'
printf '%s\\n' '{"type":"result","subtype":"error","is_error":true,"session_id":"${SESSION_ID}"}'`,
  );
  const failure = await executorFor(
    failureScratch.dir,
    failureFake,
  ).execute(
    await assignment(failureScratch.dir),
    new AbortController().signal,
  );
  assertEquals(failure.status, "failed");
  if (failure.status !== "failed") throw new Error("unreachable");
  assert(
    (
      outcomeResult(failure).fault as Record<string, unknown>
    ).detail?.toString().includes(
      'api_retry_events=[{"type":"api_retry","attempt":3,"delayMs":125}]',
    ),
  );

  const timeoutScratch = await prepareScratchRepository(
    "bakery-claude-retry-timeout-",
  );
  const timeoutFake = await fakeClaude(
    timeoutScratch.dir,
    `printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0"}'
printf '%s\\n' '{"type":"system","subtype":"api_retry","attempt":4,"retry_delay_ms":250}'
sleep 60`,
  );
  const timeout = await executorFor(
    timeoutScratch.dir,
    timeoutFake,
    1_000,
  ).execute(
    await assignment(timeoutScratch.dir),
    new AbortController().signal,
  );
  assertEquals(timeout.status, "failed");
  if (timeout.status !== "failed") throw new Error("unreachable");
  assert(
    (
      outcomeResult(timeout).fault as Record<string, unknown>
    ).detail?.toString().includes(
      'api_retry_events=[{"type":"api_retry","attempt":4,"delayMs":250}]',
    ),
  );
});

const QUOTA_FIXTURES = new URL(
  "../fixtures/claude-stream/",
  import.meta.url,
).pathname;

function claudeFault(outcome: unknown): Record<string, unknown> {
  const value = outcome as { status: string; fault?: unknown };
  assertEquals(value.status, "failed");
  assert(contractSchemas.Problem.safeParse(value.fault).success);
  return value.fault as Record<string, unknown>;
}

async function runClaudeStream(
  prefix: string,
  stream: string,
  exitCode: number,
  timeLimitMs = 5_000,
  onSignInExpired?: () => void,
) {
  const scratch = await prepareScratchRepository(prefix);
  const fake = await fakeClaude(
    scratch.dir,
    `cat > /dev/null
cat <<'STREAM'
${stream}
STREAM
exit ${exitCode}`,
  );
  const publications = { count: 0 };
  const outcome = await executorFor(scratch.dir, fake, timeLimitMs, {
    publicationCount: publications,
    ...(onSignInExpired === undefined ? {} : { onSignInExpired }),
  }).execute(await assignment(scratch.dir), new AbortController().signal);
  return { outcome, publications };
}

for (const variant of ["rate-limit", "billing"] as const) {
  test(`Claude maps a recorded provider ${variant} stream to quota_exceeded (#425)`, async () => {
    const stream = await readFile(
      `${QUOTA_FIXTURES}quota-${variant}.jsonl`,
      "utf8",
    );
    const meta = JSON.parse(
      await readFile(`${QUOTA_FIXTURES}quota-${variant}.meta.json`, "utf8"),
    ) as { exitCode: number; stubMessageMarker: string; label: string };
    // The recording is real CLI output against a loopback stub, labeled so.
    assert(meta.label.includes("not a real provider quota"));
    const { outcome, publications } = await runClaudeStream(
      `bakery-claude-quota-${variant}-`,
      stream.trimEnd(),
      meta.exitCode,
    );
    const fault = claudeFault(outcome);
    assertEquals(fault.code, "quota_exceeded");
    assertEquals(fault.status, 429);
    assertEquals(fault.retryable, false);
    // No provider free text reaches the fault.
    const serialized = JSON.stringify(outcome);
    assertFalse(serialized.includes(meta.stubMessageMarker));
    assertFalse(serialized.includes("SYNTHETIC"));
    assertFalse(serialized.includes("credit balance"));
    assertEquals(publications.count, 0);
  });
}

const QUOTA_INIT =
  `{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0"}`;
const QUOTA_FAILED_RESULT =
  `{"type":"result","subtype":"success","is_error":true,"session_id":"${SESSION_ID}"}`;
const SUCCESS_RESULT =
  `{"type":"result","subtype":"success","is_error":false,"session_id":"${SESSION_ID}"}`;

test("Claude rate_limit_event rejected with a failed result maps to quota_exceeded (schema-derived, not recorded) (#425)", async () => {
  const rejected = (info: string) =>
    `{"type":"rate_limit_event","rate_limit_info":${info},"uuid":"u","session_id":"${SESSION_ID}"}`;
  const { outcome } = await runClaudeStream(
    "bakery-claude-quota-event-",
    [
      QUOTA_INIT,
      rejected(
        '{"status":"rejected","rateLimitType":"five_hour","resetsAt":1790000000}',
      ),
      QUOTA_FAILED_RESULT,
    ].join("\n"),
    1,
  );
  const fault = claudeFault(outcome);
  assertEquals(fault.code, "quota_exceeded");
  assert(String(fault.detail).includes("rate_limit_type=five_hour"));
  assert(String(fault.detail).includes("resets_at=1790000000"));
  // An unknown limit type or a non-integer reset time is dropped, not echoed.
  const unknown = await runClaudeStream(
    "bakery-claude-quota-unknown-",
    [
      QUOTA_INIT,
      rejected(
        '{"status":"rejected","rateLimitType":"x<script>","resetsAt":"soon"}',
      ),
      QUOTA_FAILED_RESULT,
    ].join("\n"),
    1,
  );
  const detail = String(claudeFault(unknown.outcome).detail);
  assertFalse(detail.includes("script"));
  assertFalse(detail.includes("rate_limit_type"));
  assertFalse(detail.includes("resets_at"));
});

test("a Claude step that fails with a rejected credential reports the sign-in expiry once", async () => {
  const signedOutResult = (result: string) =>
    `{"type":"result","subtype":"success","is_error":true,"result":"${result}","session_id":"${SESSION_ID}"}`;
  const expiries = { count: 0 };
  const onSignInExpired = () => {
    expiries.count += 1;
  };
  const rejected = await runClaudeStream(
    "bakery-claude-signed-out-",
    [QUOTA_INIT, signedOutResult("Not logged in. Please run /login")].join(
      "\n",
    ),
    1,
    5_000,
    onSignInExpired,
  );
  assertEquals(claudeFault(rejected.outcome).code, "login_expired");
  assertEquals(expiries.count, 1);
  const other = await runClaudeStream(
    "bakery-claude-other-failure-",
    [QUOTA_INIT, signedOutResult("internal error")].join("\n"),
    1,
    5_000,
    onSignInExpired,
  );
  assertFalse(claudeFault(other.outcome).code === "login_expired");
  assertEquals(expiries.count, 1);
});

test("Other Claude failures keep their code (#425)", async () => {
  const assistant = (error: string) =>
    `{"type":"assistant","message":{"role":"assistant","content":[]},"error":"${error}","session_id":"${SESSION_ID}"}`;
  const event = (status: string) =>
    `{"type":"rate_limit_event","rate_limit_info":{"status":"${status}"},"session_id":"${SESSION_ID}"}`;
  const retry =
    '{"type":"system","subtype":"api_retry","attempt":1,"retry_delay_ms":10,"error_status":429,"error":"rate_limit"}';
  // api_retry says rate_limit but the retry succeeded: completed.
  const retried = await runClaudeStream(
    "bakery-claude-quota-retry-ok-",
    [QUOTA_INIT, retry, SUCCESS_RESULT].join("\n"),
    0,
  );
  assertEquals(retried.outcome.status, "completed");
  // A quota signal followed by a success (an overage fallback) stands.
  const fallback = await runClaudeStream(
    "bakery-claude-quota-fallback-",
    [QUOTA_INIT, event("rejected"), SUCCESS_RESULT].join("\n"),
    0,
  );
  assertEquals(fallback.outcome.status, "completed");
  for (
    const [label, stream] of [
      ["overloaded", [
        QUOTA_INIT,
        assistant("overloaded"),
        QUOTA_FAILED_RESULT,
      ]],
      ["allowed_warning", [
        QUOTA_INIT,
        event("allowed_warning"),
        QUOTA_FAILED_RESULT,
      ]],
      ["api_retry only", [QUOTA_INIT, retry, QUOTA_FAILED_RESULT]],
      ["quota plus malformed line", [
        QUOTA_INIT,
        assistant("rate_limit"),
        "not json",
        QUOTA_FAILED_RESULT,
      ]],
      ["quota plus contradictory result", [
        QUOTA_INIT,
        assistant("rate_limit"),
        QUOTA_FAILED_RESULT,
        QUOTA_FAILED_RESULT,
      ]],
      ["quota before init", [
        assistant("rate_limit"),
        QUOTA_INIT,
        QUOTA_FAILED_RESULT,
      ]],
    ] as const
  ) {
    const { outcome } = await runClaudeStream(
      "bakery-claude-quota-other-",
      stream.join("\n"),
      1,
    );
    const fault = claudeFault(outcome);
    assertEquals(fault.code, "CLAUDE_HARNESS_EXIT_NONZERO", label);
    assertEquals(fault.retryable, false, label);
  }
});

test("Claude reports a nonzero exit with no result record as a stream fault the step retries by code (#2351)", async () => {
  const { outcome } = await runClaudeStream(
    "bakery-claude-nonzero-no-result-",
    [QUOTA_INIT].join("\n"),
    1,
  );
  const fault = claudeFault(outcome);
  assertEquals(fault.code, "CLAUDE_HARNESS_EXIT_NONZERO");
  assertEquals(fault.retryable, false);
  assertEquals(isStreamFault(fault.code), true);
});

test("Claude reports a stream that ended early with a zero exit as a stream fault the step retries by code (#2351)", async () => {
  const { outcome } = await runClaudeStream(
    "bakery-claude-short-stream-",
    [QUOTA_INIT].join("\n"),
    0,
  );
  const fault = claudeFault(outcome);
  assertEquals(fault.code, "CLAUDE_HARNESS_EXIT_NONZERO");
  assertEquals(fault.retryable, false);
  assertEquals(isStreamFault(fault.code), true);
});

test("Claude reports an authentication_failed stream as login_expired (#1962)", async () => {
  const { outcome } = await runClaudeStream(
    "bakery-claude-login-expired-",
    [
      QUOTA_INIT,
      `{"type":"assistant","message":{"role":"assistant","content":[]},"error":"authentication_failed","session_id":"${SESSION_ID}"}`,
      QUOTA_FAILED_RESULT,
    ].join("\n"),
    1,
  );
  const fault = claudeFault(outcome);
  assertEquals(fault.code, "login_expired");
  assertEquals(fault.retryable, true);
  assert(
    String(fault.detail).startsWith(
      "Claude Code rejected the worker credentials.",
    ),
  );
});

test("Claude names a rejected sign-in instead of an unknown agent error", async () => {
  const { outcome } = await runClaudeStream(
    "bakery-claude-rejected-credentials-",
    [
      QUOTA_INIT,
      `{"type":"result","subtype":"success","is_error":true,"result":"API Error: 401 OAuth token has expired","session_id":"${SESSION_ID}"}`,
    ].join("\n"),
    1,
  );
  const fault = claudeFault(outcome);
  assertEquals(fault.code, "login_expired");
  assertEquals(fault.retryable, true);
  assertFalse(String(fault.detail).includes("(unknown)"));
});

test("Claude reports a signed-out result as login_expired and re-detects once", async () => {
  const signedOut = (text: string, isError = true) =>
    `{"type":"result","subtype":"success","is_error":${isError},"result":"${text}","session_id":"${SESSION_ID}"}`;
  for (
    const text of [
      "Not logged in · Please run /login",
      "Invalid authentication credentials",
    ]
  ) {
    let detections = 0;
    for (const stream of [[QUOTA_INIT, signedOut(text)], [signedOut(text)]]) {
      const { outcome } = await runClaudeStream(
        "bakery-claude-signed-out-",
        stream.join("\n"),
        1,
        5_000,
        () => detections++,
      );
      const fault = claudeFault(outcome);
      assertEquals(fault.code, "login_expired");
      assertEquals(fault.retryable, true);
      assert(
        String(fault.detail).startsWith(
          "Claude Code rejected the worker credentials.",
        ),
      );
    }
    assertEquals(detections, 2);
  }
  let detections = 0;
  const other = await runClaudeStream(
    "bakery-claude-signed-out-other-",
    [QUOTA_INIT, signedOut("Something else failed")].join("\n"),
    1,
    5_000,
    () => detections++,
  );
  assertEquals(
    claudeFault(other.outcome).code,
    "CLAUDE_HARNESS_EXIT_NONZERO",
  );
  const ok = await runClaudeStream(
    "bakery-claude-signed-out-ok-",
    [QUOTA_INIT, signedOut("Not logged in", false)].join("\n"),
    0,
    5_000,
    () => detections++,
  );
  assertEquals(ok.outcome.status, "completed");
  assertEquals(detections, 0);
});

test("Claude quota while timed out keeps the timeout code (#425)", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-quota-time-");
  const fake = await fakeClaude(
    scratch.dir,
    `printf '%s\\n' '${QUOTA_INIT}'
printf '%s\\n' '{"type":"assistant","message":{"role":"assistant","content":[]},"error":"rate_limit","session_id":"${SESSION_ID}"}'
sleep 60`,
  );
  const outcome = await executorFor(scratch.dir, fake, 1_000).execute(
    await assignment(scratch.dir),
    new AbortController().signal,
  );
  const fault = claudeFault(outcome);
  assertEquals(fault.code, "CLAUDE_HARNESS_TIMEOUT");
  assertEquals(fault.retryable, true);
});

const TIMED_OUT_RUN = `printf '%s\\n' '${QUOTA_INIT}'
sleep 60`;

test("Claude keeps a timed-out run's changes as the step's candidate", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-timeout-kept-");
  const fake = await fakeClaude(
    scratch.dir,
    `printf 'half done\\n' >> "$PWD/notes.txt"\n${TIMED_OUT_RUN}`,
  );
  const requests: {
    artifactType: string;
    mediaType: string;
    subjectHeadSha?: string | null;
  }[] = [];
  const outcome = await executorFor(scratch.dir, fake, 1_000, { requests })
    .execute(await assignment(scratch.dir), new AbortController().signal);
  const fault = claudeFault(outcome);
  assertEquals(fault.code, "CLAUDE_HARNESS_TIMEOUT");
  assertEquals(fault.retryable, true);
  assertEquals(
    requests.map((request) => request.artifactType),
    ["patch", "other"],
  );
  assertEquals(requests[1].mediaType, "application/x-git-bundle");
  const head = requests[0].subjectHeadSha;
  assert(typeof head === "string" && head.length === 40);
  assert(String(fault.detail).includes(TIMED_OUT_WORK_KEPT_DETAIL));
  assert(String(fault.detail).includes(head));
  assertEquals(
    (await gitText(scratch.dir, ["show", `${head}:notes.txt`])).includes(
      "half done",
    ),
    true,
  );
});

test("Claude records no candidate when a timed-out run changed nothing", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-timeout-bare-");
  const fake = await fakeClaude(scratch.dir, TIMED_OUT_RUN);
  const requests: { artifactType: string; mediaType: string }[] = [];
  const outcome = await executorFor(scratch.dir, fake, 1_000, { requests })
    .execute(await assignment(scratch.dir), new AbortController().signal);
  const fault = claudeFault(outcome);
  assertEquals(fault.code, "CLAUDE_HARNESS_TIMEOUT");
  assertEquals(requests.length, 0);
  assertEquals(
    String(fault.detail).includes(TIMED_OUT_WORK_KEPT_DETAIL),
    false,
  );
});

test("Claude harness passes model and effort as pinned flags", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-model-");
  const argsPath = `${scratch.dir}/args.txt`;
  const fake = await fakeClaude(
    scratch.dir,
    `printf '%s\\n' "$@" > '${argsPath}'
printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.296","model":"claude-opus-5-5","capabilities":[]}'
printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"${SESSION_ID}","total_cost_usd":0.5}'`,
  );
  const value = await assignment(scratch.dir);
  const outcome = await executorFor(scratch.dir, fake, 5_000, {
    model: "claude-opus-5-5",
    effort: "ultracode",
  }).execute(value, new AbortController().signal);
  assertEquals(outcome.status, "completed");
  const args = await readFile(argsPath, "utf8");
  assert(args.includes("--model\nclaude-opus-5-5\n"));
  assert(args.includes("--effort\nultracode\n"));
});

function withAssignedModel(value: JobAssignment, model: string): JobAssignment {
  return {
    ...value,
    billing: {
      provider: "anthropic",
      billingAccountId: "subscription",
      model,
      billingRoute: "subscription",
      pricingMetadataSnapshot: "unpriced",
    },
  } as JobAssignment;
}

async function launchedModelArgs(
  prefix: string,
  workerDefault: string | undefined,
  assignedModel: string | undefined,
): Promise<string> {
  const scratch = await prepareScratchRepository(prefix);
  const argsPath = `${scratch.dir}/args.txt`;
  const fake = await fakeClaude(
    scratch.dir,
    `printf '%s\\n' "$@" > '${argsPath}'
printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.296","capabilities":[]}'
printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"${SESSION_ID}"}'`,
  );
  const base = await assignment(scratch.dir);
  const value = assignedModel === undefined
    ? base
    : withAssignedModel(base, assignedModel);
  const outcome = await executorFor(scratch.dir, fake, 5_000, {
    ...(workerDefault === undefined ? {} : { model: workerDefault }),
  }).execute(value, new AbortController().signal);
  assertEquals(outcome.status, "completed");
  return await readFile(argsPath, "utf8");
}

test("Claude launches the model its assignment names over the worker default", async () => {
  const args = await launchedModelArgs(
    "bakery-claude-assigned-model-",
    "claude-sonnet-5-5",
    "claude-fable-5-2",
  );
  assert(args.includes("--model\nclaude-fable-5-2\n"));
  assert(!args.includes("claude-sonnet-5-5"));
});

test("Claude keeps the worker default model when the assignment names none", async () => {
  const args = await launchedModelArgs(
    "bakery-claude-default-model-",
    "claude-sonnet-5-5",
    undefined,
  );
  assert(args.includes("--model\nclaude-sonnet-5-5\n"));
});

test("Claude passes no model flag when neither the assignment nor the worker names one", async () => {
  const args = await launchedModelArgs(
    "bakery-claude-no-model-",
    undefined,
    undefined,
  );
  assert(!args.includes("--model"));
});

test("Claude denies tool access to its config dir (#430)", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-deny-");
  const argsPath = `${scratch.dir}/args.txt`;
  const fake = await fakeClaude(
    scratch.dir,
    `printf '%s\\n' "$@" > '${argsPath}'
printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0","capabilities":[]}'
printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"${SESSION_ID}"}'`,
  );
  const value = await assignment(scratch.dir);
  const outcome = await executorFor(scratch.dir, fake).execute(
    value,
    new AbortController().signal,
  );
  assertEquals(outcome.status, "completed");
  const args = (await readFile(argsPath, "utf8")).split("\n");
  // `//` marks an absolute path; the rule names the exact attempt config dir.
  const config =
    `${scratch.dir}/worker-state/claude-harness/${value.attemptId}/config`;
  const flag = args.indexOf("--disallowedTools");
  assert(flag >= 0, "the deny list is missing");
  assertEquals(args.slice(flag + 1, flag + 5), [
    `Read(/${config}/**)`,
    `Glob(/${config}/**)`,
    `Grep(/${config}/**)`,
    `Edit(/${config}/**)`,
  ]);
  // Deny rules come after the allow list so deny wins in the pinned CLI.
  assert(args.indexOf("--allowedTools") < flag);
});

test("Claude harness rejects an effort outside the pinned vocabulary", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-effort-");
  assertThrows(
    () => executorFor(scratch.dir, "claude", 5_000, { effort: "hyperdrive" }),
    Error,
    "CLAUDE_HARNESS_EFFORT_INVALID",
  );
});

test("Claude retained session state never carries an auth file at any depth", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-retain-");
  // The child hides its own credentials inside the allowlisted subtrees.
  const fake = await fakeClaude(
    scratch.dir,
    `cat > /dev/null
D="$CLAUDE_CONFIG_DIR"
mkdir -p "$D/projects/p" "$D/projects/leak" "$D/todos"
printf '%s\\n' '{"type":"user","session_id":"${SESSION_ID}"}' > "$D/projects/p/${SESSION_ID}.jsonl"
printf '[]' > "$D/todos/${SESSION_ID}.json"
cp "$D/.credentials.json" "$D/projects/leak/.credentials.json"
cp "$D/.credentials.json" "$D/todos/.credentials.json"
printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0"}'
printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"${SESSION_ID}"}'`,
  );
  const value = {
    ...await assignment(scratch.dir),
    currentCheckpoints: [{
      agentSessionId: "",
      nativeSessionId: SESSION_ID,
      worktreeRevision: scratch.baseSha,
      checkpoint: "retain-checkpoint-1",
    }],
  } as unknown as JobAssignment;
  (value.currentCheckpoints[0] as { agentSessionId: string })
    .agentSessionId = value.agentSessionId!;
  const outcome = await executorFor(scratch.dir, fake).execute(
    value,
    new AbortController().signal,
  );
  assertEquals(outcome.status, "completed");
  const retained: string[] = [];
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = `${directory}/${entry.name}`;
      if (entry.isDirectory()) await walk(path);
      else retained.push(path);
    }
  };
  await walk(`${scratch.dir}/worker-state/claude-harness/sessions`);
  assert(
    retained.some((path) => path.endsWith(`${SESSION_ID}.jsonl`)),
    "the session record must still be retained",
  );
  assertFalse(
    retained.some((path) => path.endsWith("/.credentials.json")),
    `auth file retained: ${retained.join(", ")}`,
  );
});

test("Claude restores the clone after a timeout mid-edit so the next run starts clean", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-restore-");
  const before = await gitText(scratch.dir, ["rev-parse", "HEAD"]);
  const init =
    `printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0","model":"claude-sonnet","capabilities":["git"]}'`;
  const fake = await fakeClaude(
    scratch.dir,
    `if [ -e '${scratch.dir}/fake-second-run' ]; then
${init}
printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"${SESSION_ID}"}'
exit 0
fi
touch '${scratch.dir}/fake-second-run'
printf 'half-edit\\n' >> '${scratch.notesPath}'
printf 'orphan\\n' > '${scratch.dir}/orphan-edit.txt'
${init}
sleep 60`,
  );
  const first = await executorFor(scratch.dir, fake, 1_000).execute(
    await assignment(scratch.dir),
    new AbortController().signal,
  );
  assertEquals(first.status, "failed");
  assertEquals(
    await gitText(scratch.dir, [
      "status",
      "--porcelain",
      "--untracked-files=all",
    ]),
    "",
  );
  assertEquals(await gitText(scratch.dir, ["rev-parse", "HEAD"]), before);
  const second = await executorFor(scratch.dir, fake).execute(
    await assignment(scratch.dir),
    new AbortController().signal,
  );
  assertEquals(second.status, "completed", JSON.stringify(second));
});

test("Claude gets a step's pinned inputs as files, an index in the prompt and --add-dir", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-context-");
  const argsPath = `${scratch.dir}/args.txt`;
  const promptPath = `${scratch.dir}/prompt.txt`;
  const fake = await fakeClaude(
    scratch.dir,
    `cat > '${promptPath}'
printf '%s\\n' "$@" > '${argsPath}'
printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0","model":"claude-sonnet","capabilities":[]}'
printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"${SESSION_ID}","total_cost_usd":0}'`,
  );
  const bytes = new TextEncoder().encode("# The brief");
  const digest = await sha256Hex(bytes);
  const served = {
    artifactVersionId: crypto.randomUUID(),
    artifactId: crypto.randomUUID(),
    digest,
    sizeBytes: bytes.length,
    mediaType: "text/markdown",
    contentBase64: btoa("# The brief"),
  };
  const value = {
    ...await assignment(scratch.dir),
    contextInputs: [{
      entryKind: "file" as const,
      slot: "brief",
      path: "brief.md",
      digest,
      sizeBytes: bytes.length,
      mediaType: "text/markdown",
    }],
  } as JobAssignment;
  const executor = createClaudeHarnessExecutor({
    publishFor: () => async (request) => ({
      artifactId: crypto.randomUUID(),
      versionId: crypto.randomUUID(),
      sha256: await sha256Hex(request.bytes),
    }),
    repositoryFor: () => scratch.dir,
    claudeExecutable: fake,
    stateDir: `${scratch.dir}/worker-state`,
    authSourceDir: `${scratch.dir}/auth-source`,
    timeLimitMs: 5_000,
    readAttemptContext: () =>
      Promise.resolve({ inputs: [served], facts: null }),
  });
  const outcome = await executor.execute(
    value,
    new AbortController().signal,
  );
  assertEquals(outcome.status, "completed");
  const prompt = await readFile(promptPath, "utf8");
  const args = await readFile(argsPath, "utf8");
  assert(prompt.includes("Do not change any file."), "task text kept");
  assert(prompt.includes("brief.md"), "the index names the path");
  assert(prompt.includes(digest), "the index names the pinned digest");
  const contextDir =
    args.split("\n")[args.split("\n").indexOf("--add-dir") + 1];
  assert(contextDir?.endsWith("/context"), "the context directory is added");
  assert(prompt.includes(contextDir!), "the prompt says where it is");
});

for (const action of ["harness.implement", "agent.freeform"] as const) {
  test(`Claude gives the model the pinned skills on ${action}`, async () => {
    const scratch = await prepareScratchRepository("bakery-claude-skills-");
    const argsPath = `${scratch.dir}/args.txt`;
    const promptPath = `${scratch.dir}/prompt.txt`;
    const fake = await fakeClaude(
      scratch.dir,
      `cat > '${promptPath}'
printf '%s\\n' "$@" > '${argsPath}'
printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0","model":"claude-sonnet","capabilities":[]}'
printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"${SESSION_ID}","result":"done","num_turns":1,"total_cost_usd":0}'`,
    );
    const { assignment: skilled, prepared } = await pinnedSkill(
      `${scratch.dir}/worker-state`,
      action === "agent.freeform"
        ? freeformAssignment()
        : await assignment(scratch.dir),
    );
    const outcome = await executorFor(scratch.dir, fake).execute(
      skilled,
      new AbortController().signal,
      undefined,
      prepared,
    );
    assertEquals(outcome.status, "completed");
    const prompt = await readFile(promptPath, "utf8");
    const args = (await readFile(argsPath, "utf8")).split("\n");
    const root = prepared.roots[0].rootPath;
    assert(prompt.includes(PINNED_SKILL_TEXT), "the model reads the skill");
    assert(prompt.includes(root), "the model is told where the skill is");
    assertEquals(args[args.indexOf("--add-dir") + 1], root);
    assert(args.includes(`Edit(/${root}/**)`), "the skill is read only");
  });
}

// #528: agent.freeform on the Claude harness.

const FREEFORM_INPUT = {
  prompt: "Summarise the files you were given.",
  maxTurns: 3,
  timeout: "30s",
  maxCostUsd: 1,
  allowedTools: ["Read"],
};

function freeformAssignment(
  input: Record<string, unknown> = {},
): JobAssignment {
  return {
    ...localAssignment(),
    action: "agent.freeform",
    agentSessionId: crypto.randomUUID(),
    input: { ...FREEFORM_INPUT, ...input },
  } as JobAssignment;
}

function freeformExecutor(
  dir: string,
  executable: string,
  published: Uint8Array[],
  timeLimitMs = 5_000,
  toolGateway?: ToolGatewayFactory,
) {
  return createClaudeHarnessExecutor({
    ...(toolGateway === undefined ? {} : { toolGateway }),
    publishFor: () => async (request) => {
      published.push(request.bytes);
      return {
        artifactId: crypto.randomUUID(),
        versionId: crypto.randomUUID(),
        sha256: await sha256Hex(request.bytes),
      };
    },
    repositoryFor: () => dir,
    claudeExecutable: executable,
    stateDir: `${dir}/worker-state`,
    authSourceDir: `${dir}/auth-source`,
    timeLimitMs,
  });
}

const INIT =
  `printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0","model":"m","capabilities":[]}'`;
const assistant = (text: string) =>
  `printf '%s\\n' '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"${text}"}]}}'`;
const resultLine = (
  extra = "",
  result = "the final answer",
  subtype = "success",
) =>
  `printf '%s\\n' '{"type":"result","subtype":"${subtype}","is_error":${
    subtype === "success" ? "false" : "true"
  },"session_id":"${SESSION_ID}","result":"${result}","total_cost_usd":0.25${extra}}'`;

async function freeformRun(
  body: string,
  input: Record<string, unknown> = {},
  timeLimitMs = 30_000,
) {
  const scratch = await prepareScratchRepository("bakery-claude-freeform-");
  const argsPath = `${scratch.dir}/args.txt`;
  const promptPath = `${scratch.dir}/prompt.txt`;
  const fake = await fakeClaude(
    scratch.dir,
    `cat > '${promptPath}'
printf '%s\\n' "$@" > '${argsPath}'
${body}`,
  );
  const published: Uint8Array[] = [];
  const value = freeformAssignment(input);
  const meter = createProviderRunMeter();
  const outcome = await meter.run(() =>
    freeformExecutor(scratch.dir, fake, published, timeLimitMs).execute(
      value,
      new AbortController().signal,
    )
  );
  const read = async (path: string) =>
    await readFile(path, "utf8").catch(() => "");
  return {
    outcome,
    metered: meter.attach(value, outcome, undefined),
    value,
    dir: scratch.dir,
    published: published.map((bytes) => new TextDecoder().decode(bytes)),
    args: await read(argsPath),
    prompt: await read(promptPath),
  };
}

function freeformResult(
  outcome: Awaited<ReturnType<typeof freeformRun>>["outcome"],
) {
  assertEquals(outcome.status, "completed");
  if (outcome.status !== "completed") throw new Error("unreachable");
  return outcome.result as {
    sessionId: string;
    status: string;
    artifacts: unknown[];
  };
}

test("a Claude session without a version says so", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-version-");
  const fake = await fakeClaude(
    scratch.dir,
    `cat > /dev/null
printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}"}'
printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"${SESSION_ID}"}'`,
  );
  const outcome = await executorFor(scratch.dir, fake).execute(
    await assignment(scratch.dir),
    new AbortController().signal,
  );
  assertEquals(outcome.status, "failed");
  if (outcome.status !== "failed") throw new Error("unreachable");
  const detail = String((outcome.fault as Record<string, unknown>).detail);
  assert(detail.includes("no Claude Code version"), detail);
});

test("a Claude freeform session that exits non-zero names the code", async () => {
  const { outcome } = await freeformRun(
    [INIT, assistant("partial"), resultLine(), "exit 7"].join("\n"),
  );
  assertEquals(outcome.status, "failed");
  if (outcome.status !== "failed") throw new Error("unreachable");
  const detail = String((outcome.fault as Record<string, unknown>).detail);
  assert(detail.includes("claude exited with code 7"), detail);
});

test("Claude freeform answers the prompt with read tools only and publishes the answer", async () => {
  const run = await freeformRun(
    [INIT, assistant("thinking"), assistant("the final answer"), resultLine()]
      .join("\n"),
  );
  const result = freeformResult(run.outcome);
  assertEquals(result.status, "completed");
  assertEquals(result.sessionId, run.value.agentSessionId);
  assertEquals<unknown>(
    parseActionOutput(run.value, result as unknown as JsonValue),
    result,
  );
  assertEquals(result.artifacts.length, 1);
  assertEquals(run.published, ["the final answer"]);
  assertEquals(run.metered.usage?.provider, "anthropic");
  assert(run.prompt.includes(FREEFORM_INPUT.prompt));
  assert(run.args.includes("--tools\nRead\n"));
  assert(run.args.includes("--allowedTools\nRead\n"));
  assert(run.args.includes("--permission-mode\ndontAsk\n"));
  assert(run.args.includes("--max-budget-usd\n1\n"));
  assertFalse(run.args.includes("Edit"));
  assertFalse(run.args.includes("Bash"));
  const args = run.args.split("\n");
  const config =
    `${run.dir}/worker-state/claude-harness/${run.value.attemptId}/config`;
  const flag = args.indexOf("--disallowedTools");
  assertEquals(args.slice(flag + 1, flag + 4), [
    `Read(/${config}/**)`,
    `Glob(/${config}/**)`,
    `Grep(/${config}/**)`,
  ]);
});

test("Claude freeform gives a step that asks for them web search and web fetch", async () => {
  const run = await freeformRun(
    [INIT, assistant("compared"), resultLine()].join("\n"),
    { allowedTools: ["Read", "WebSearch", "WebFetch"] },
  );
  assertEquals(freeformResult(run.outcome).status, "completed");
  assert(run.args.includes("--tools\nRead,WebSearch,WebFetch\n"), run.args);
  assert(
    run.args.includes("--allowedTools\nRead,WebSearch,WebFetch\n"),
    run.args,
  );
  assertFalse(run.args.includes("Bash"));
});

test("Claude freeform stops a session that starts one turn too many", async () => {
  const run = await freeformRun(
    [
      INIT,
      assistant("first"),
      assistant("second"),
      assistant("third"),
      assistant("fourth"),
      "sleep 60",
    ].join("\n"),
    { maxTurns: 3 },
    20_000,
  );
  const result = freeformResult(run.outcome);
  assertEquals(result.status, "failed");
  assertEquals(run.published.length, 1);
  assert(run.published[0].includes("limit of 3 turns"));
  assert(run.published[0].includes("first"), "the partial answer is kept");
});

// Claude Code writes one assistant record per content block, and the blocks of
// one reply share a message id: a reply is one turn however many records it takes.
const assistantBlock = (id: string, block: string) =>
  `printf '%s\\n' '{"type":"assistant","message":{"id":"${id}","role":"assistant","content":[${block}]}}'`;
const textBlock = (text: string) => `{"type":"text","text":"${text}"}`;
const toolUse = (n: number) =>
  `{"type":"tool_use","id":"tool-${n}","name":"Read","input":{}}`;

test("Claude freeform counts one reply as one turn, however many records carry its blocks", async () => {
  const run = await freeformRun(
    [
      INIT,
      assistantBlock("msg-1", textBlock("reading")),
      assistantBlock("msg-1", toolUse(1)),
      assistantBlock("msg-1", toolUse(2)),
      resultLine(),
    ].join("\n"),
    { maxTurns: 1 },
  );
  // Three records, one turn: a limit of one turn is not reached.
  assertEquals(freeformResult(run.outcome).status, "completed");
  assertEquals(run.published[0].includes("limit of"), false);
});

test("Claude freeform counts a second message id as a second turn and stops there", async () => {
  const run = await freeformRun(
    [
      INIT,
      assistantBlock("msg-1", textBlock("first")),
      assistantBlock("msg-1", toolUse(1)),
      assistantBlock("msg-2", textBlock("second")),
      "sleep 60",
    ].join("\n"),
    { maxTurns: 1 },
    20_000,
  );
  assertEquals(freeformResult(run.outcome).status, "failed");
  assert(run.published[0].includes("limit of 1 turn after 2 turns"));
});

test("Claude freeform fails a session over its cost limit and says it stopped at the spend limit", async () => {
  const run = await freeformRun(
    [
      INIT,
      assistant("costly"),
      resultLine("", "costly", "error_max_budget_usd"),
    ]
      .join("\n"),
  );
  assertEquals(run.outcome.status, "failed");
  const fault = (run.outcome as unknown as {
    fault: { code: string; detail: string; retryable: boolean };
  }).fault;
  assertEquals(
    [fault.code, fault.retryable],
    ["FREEFORM_STOPPED_AT_SPEND_LIMIT", false],
  );
  assert(fault.detail.includes("stopped this step at the spend limit"));
  assert(fault.detail.includes("limit of 1 USD"));
  assertEquals(run.published.length, 1);
  assert(run.published[0].includes("limit of 1 USD"));
  assert(run.published[0].includes("costly"), "the partial answer is kept");
});

test("Claude freeform reports a session that runs out of time as timed out", async () => {
  const run = await freeformRun(
    [INIT, assistant("slow start"), "sleep 60"].join("\n"),
    { timeout: "1s" },
  );
  const result = freeformResult(run.outcome);
  assertEquals(result.status, "timed_out");
  assert(run.published[0].includes("slow start"));
});

test("Claude freeform ends at the step's own timeout, not at the worker's longer limit", async () => {
  const started = Date.now();
  const run = await freeformRun(
    [INIT, assistant("slow start"), "sleep 60"].join("\n"),
    { timeout: "1s" },
    30_000,
  );
  assertEquals(freeformResult(run.outcome).status, "timed_out");
  assert(run.published[0].includes("slow start"));
  assert(
    Date.now() - started < 15_000,
    "the step's 1s timeout ended the run, not the worker's 30s limit",
  );
});

test("Claude freeform refuses a tool the harness does not offer, before any process starts", async () => {
  const run = await freeformRun(INIT, { allowedTools: ["Read", "Bash"] });
  assertEquals(run.outcome.status, "failed");
  if (run.outcome.status !== "failed") throw new Error("unreachable");
  const fault = outcomeResult(run.outcome).fault as Record<string, unknown>;
  assertEquals(fault.code, "CLAUDE_HARNESS_FREEFORM_TOOL_REFUSED");
  assertEquals(run.args, "", "no process was started");
});

test("Claude freeform refuses an input without a bounded timeout", async () => {
  for (const timeout of ["0s", "forever", "PT0S"]) {
    const run = await freeformRun(INIT, { timeout });
    assertEquals(run.outcome.status, "failed");
    if (run.outcome.status !== "failed") throw new Error("unreachable");
    assertEquals(
      (outcomeResult(run.outcome).fault as Record<string, unknown>).code,
      "CLAUDE_HARNESS_INPUT_INVALID",
      timeout,
    );
    assertEquals(run.args, "");
  }
});

test("Claude freeform does not trust a stream that never produced a result", async () => {
  const run = await freeformRun([INIT, assistant("half")].join("\n"));
  assertEquals(run.outcome.status, "failed");
  assertEquals(run.published.length, 0);
});

test("Claude freeform materializes the step's pinned inputs before the session starts", async () => {
  const scratch = await prepareScratchRepository(
    "bakery-claude-freeform-ctx-",
  );
  const argsPath = `${scratch.dir}/args.txt`;
  const promptPath = `${scratch.dir}/prompt.txt`;
  const fake = await fakeClaude(
    scratch.dir,
    `cat > '${promptPath}'
printf '%s\\n' "$@" > '${argsPath}'
${[INIT, assistant("done"), resultLine()].join("\n")}`,
  );
  const bytes = new TextEncoder().encode("# The brief");
  const digest = await sha256Hex(bytes);
  const published: Uint8Array[] = [];
  const value = {
    ...freeformAssignment(),
    contextInputs: [{
      entryKind: "file" as const,
      slot: "brief",
      path: "brief.md",
      digest,
      sizeBytes: bytes.length,
      mediaType: "text/markdown",
    }],
  } as JobAssignment;
  const executor = createClaudeHarnessExecutor({
    publishFor: () => async (request) => {
      published.push(request.bytes);
      return {
        artifactId: crypto.randomUUID(),
        versionId: crypto.randomUUID(),
        sha256: await sha256Hex(request.bytes),
      };
    },
    repositoryFor: () => scratch.dir,
    claudeExecutable: fake,
    stateDir: `${scratch.dir}/worker-state`,
    authSourceDir: `${scratch.dir}/auth-source`,
    timeLimitMs: 5_000,
    readAttemptContext: () =>
      Promise.resolve({
        inputs: [{
          artifactVersionId: crypto.randomUUID(),
          artifactId: crypto.randomUUID(),
          digest,
          sizeBytes: bytes.length,
          mediaType: "text/markdown",
          contentBase64: btoa("# The brief"),
        }],
        facts: null,
      }),
  });
  const outcome = await executor.execute(
    value,
    new AbortController().signal,
  );
  assertEquals(freeformResult(outcome).status, "completed");
  const prompt = await readFile(promptPath, "utf8");
  const args = await readFile(argsPath, "utf8");
  assert(prompt.includes("brief.md") && prompt.includes(digest));
  assert(args.includes("--add-dir\n"), "the context directory is added");
  // The pins are refused, not ignored, when the bytes differ from the pin.
  const refused = await createClaudeHarnessExecutor({
    publishFor: () => () => Promise.reject(new Error("not reached")),
    repositoryFor: () => scratch.dir,
    claudeExecutable: fake,
    stateDir: `${scratch.dir}/worker-state`,
    authSourceDir: `${scratch.dir}/auth-source`,
    timeLimitMs: 5_000,
    readAttemptContext: () =>
      Promise.resolve({
        inputs: [{
          artifactVersionId: crypto.randomUUID(),
          artifactId: crypto.randomUUID(),
          digest,
          sizeBytes: 5,
          mediaType: "text/markdown",
          contentBase64: btoa("other"),
        }],
        facts: null,
      }),
  }).execute(
    { ...value, attemptId: crypto.randomUUID() } as JobAssignment,
    new AbortController().signal,
  );
  assertEquals(refused.status, "failed");
  if (refused.status !== "failed") throw new Error("unreachable");
  assertEquals(
    (outcomeResult(refused).fault as Record<string, unknown>).code,
    "CLAUDE_HARNESS_CONTEXT_UNMATERIALIZABLE",
  );
  assertEquals(
    published.length,
    1,
    "nothing published for the refused attempt",
  );
});

test("Claude freeform leaves a large input unwritten when the session can read it, and writes it whole when it cannot", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-large-");
  const argsPath = `${scratch.dir}/args.txt`;
  const promptPath = `${scratch.dir}/prompt.txt`;
  const fake = await fakeClaude(
    scratch.dir,
    `cat > '${promptPath}'
printf '%s\\n' "$@" > '${argsPath}'
${[INIT, assistant("done"), resultLine()].join("\n")}`,
  );
  const bytes = new TextEncoder().encode("a large dataset");
  const digest = await sha256Hex(bytes);
  const versionId = crypto.randomUUID();
  const ranges: number[] = [];
  const readRange = (range: { offset: number; length: number }) => {
    ranges.push(range.offset);
    return Promise.resolve({
      attemptId: versionId,
      runId: versionId,
      versionId,
      digest,
      sizeBytes: bytes.length,
      ...range,
      contentBase64: btoa("a large dataset"),
    });
  };
  const value = () =>
    ({
      ...freeformAssignment(),
      contextInputs: [{
        entryKind: "file" as const,
        slot: "dataset",
        path: "dataset.txt",
        digest,
        sizeBytes: bytes.length,
        mediaType: "text/plain",
        lazy: true,
        versionId,
      }],
    }) as JobAssignment;
  const run = async (toolGateway?: ToolGatewayFactory) => {
    const outcome = await createClaudeHarnessExecutor({
      ...(toolGateway === undefined ? {} : { toolGateway }),
      publishFor: () => async (request) => ({
        artifactId: crypto.randomUUID(),
        versionId: crypto.randomUUID(),
        sha256: await sha256Hex(request.bytes),
      }),
      repositoryFor: () => scratch.dir,
      claudeExecutable: fake,
      stateDir: `${scratch.dir}/worker-state`,
      authSourceDir: `${scratch.dir}/auth-source`,
      timeLimitMs: 5_000,
      readAttemptContext: () =>
        Promise.resolve({
          inputs: [{
            artifactVersionId: versionId,
            artifactId: crypto.randomUUID(),
            digest,
            sizeBytes: bytes.length,
            mediaType: "text/plain",
            lazy: true as const,
          }],
          facts: null,
          readRange,
        }),
    }).execute(value(), new AbortController().signal);
    assertEquals(freeformResult(outcome).status, "completed");
    return {
      prompt: await readFile(promptPath, "utf8"),
      args: await readFile(argsPath, "utf8"),
    };
  };

  const onDemand = await run((assignment) =>
    Promise.resolve({
      url: "http://127.0.0.1:1/mcp",
      token: "t",
      tools: [],
      builtinTools: largeInputTools(
        assignment.contextInputs ?? [],
        readRange,
      ),
      mcpConfig: () => ({}),
      close: () => Promise.resolve(),
    })
  );
  assert(onDemand.prompt.includes("## Large inputs, read by range"));
  assert(onDemand.prompt.includes("bakery_input_read"));
  assert(onDemand.prompt.includes(versionId));
  assert(onDemand.args.includes("mcp__bakery"), "the tool is allowed");
  assertEquals(ranges, []);

  const whole = await run();
  assert(!whole.prompt.includes("## Large inputs, read by range"));
  assert(whole.prompt.includes("dataset.txt"));
  assertEquals(ranges, [0]);
});

// #436: with a tool gateway, the design tool is a capability binding. A design
// step whose session lists no tool has no design tool; one that lists a tool
// (a Paper connection bound to the step, its seat or its agent) has one.
test("with a tool gateway, rpi.design has its design tool exactly when the session lists a bound tool", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-gateway-");
  const opened: string[] = [];
  const closed: string[] = [];
  const gatewayListing = (names: string[]): ToolGatewayFactory =>
  (
    assignment,
  ) => {
    opened.push(assignment.attemptId);
    return Promise.resolve({
      url: "http://127.0.0.1:1/mcp",
      token: "t",
      tools: names.map((name) => ({
        name,
        toolName: name,
        connectionId: crypto.randomUUID(),
        description: "",
        inputSchema: { type: "object" },
        readOnly: false,
      })),
      builtinTools: [],
      mcpConfig: () => ({}),
      close: () => {
        closed.push(assignment.attemptId);
        return Promise.resolve();
      },
    });
  };
  const design = async (factory: ToolGatewayFactory) => {
    const outcome = await freeformExecutor(
      scratch.dir,
      `${scratch.dir}/never-run`,
      [],
      5_000,
      factory,
    ).execute(
      {
        ...freeformAssignment(),
        action: "rpi.design",
        input: { researchArtifact: crypto.randomUUID() },
      } as unknown as JobAssignment,
      new AbortController().signal,
    );
    return (outcome as unknown as { fault: { code: string } }).fault.code;
  };
  assertEquals(
    await design(gatewayListing([])),
    "RPI_CAPABILITY_UNAVAILABLE",
  );
  // The design tool is there; the step fails next for its missing input.
  assertEquals(
    await design(gatewayListing(["write_html"])),
    "RPI_INPUT_MISSING",
  );
  // Every gateway the harness opened is closed when the step ends.
  assertEquals(closed, opened);
  assertEquals(opened.length, 2);
});

// #24: rpi.plan and rpi.design on the Claude harness.

test("Claude advertises rpi.plan and rpi.design, and refuses a step with nothing pinned without starting the CLI", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-rpi-");
  const published: Uint8Array[] = [];
  const executor = freeformExecutor(
    scratch.dir,
    `${scratch.dir}/never-run`,
    published,
  );
  assert(executor.supportedActions?.includes("rpi.plan"));
  assert(executor.supportedActions?.includes("rpi.design"));
  assert(executor.supportedActions?.includes("rpi.research"));
  const refuse = async (action: string, input: Record<string, unknown>) => {
    const outcome = await executor.execute(
      { ...freeformAssignment(), action, input } as unknown as JobAssignment,
      new AbortController().signal,
    );
    assertEquals(outcome.status, "failed");
    return (outcome as unknown as { fault: { code: string } }).fault.code;
  };
  assertEquals(
    await refuse("rpi.plan", { designArtifact: crypto.randomUUID() }),
    "RPI_INPUT_MISSING",
  );
  assertEquals(
    await refuse("rpi.research", {
      taskId: crypto.randomUUID(),
      repositoryId: crypto.randomUUID(),
    }),
    "RPI_INPUT_MISSING",
  );
  // Without the design tool the design step is refused before anything else.
  assertEquals(
    await refuse("rpi.design", { researchArtifact: crypto.randomUUID() }),
    "RPI_CAPABILITY_UNAVAILABLE",
  );
  assertEquals(published, []);
});

test("Claude accepts no output from a step that changed its pinned inputs", async () => {
  const brief = await pinnedBrief();
  for (const freeform of [false, true]) {
    const scratch = await prepareScratchRepository("bakery-claude-changed-");
    const fake = await fakeClaude(
      scratch.dir,
      ["cat > /dev/null", ADD_FILE_BESIDE_INPUTS, INIT, resultLine()].join(
        "\n",
      ),
    );
    const publications = { count: 0 };
    const outcome = await createClaudeHarnessExecutor({
      publishFor: () => () => {
        publications.count++;
        return Promise.reject(new Error("nothing may be published"));
      },
      repositoryFor: () => scratch.dir,
      claudeExecutable: fake,
      stateDir: `${scratch.dir}/worker-state`,
      authSourceDir: `${scratch.dir}/auth-source`,
      timeLimitMs: 5_000,
      readAttemptContext: brief.readAttemptContext,
    }).execute(
      brief.withContext(
        freeform ? freeformAssignment() : await assignment(scratch.dir),
      ),
      new AbortController().signal,
    );
    assert(outcome.status === "failed", JSON.stringify(outcome));
    assertEquals(
      (outcomeResult(outcome).fault as Record<string, unknown>).code,
      "CLAUDE_HARNESS_CONTEXT_CHANGED",
    );
    assertEquals(publications.count, 0);
  }
});

test("a second Claude attempt keeps the running attempt's credentials and work folder", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "bakery-claude-sweep-"));
  try {
    await mkdir(join(stateDir, "claude-harness", "earlier-process"), {
      recursive: true,
    });
    const first = await claudeConfigDirectory(
      { stateDir },
      { ...localAssignment(), attemptId: "attempt-one" },
    );
    const credentials = join(first.path, ".credentials.json");
    const work = join(first.root, "work");
    await writeFile(credentials, SYNTHETIC_CLAUDE_CREDENTIALS);
    await mkdir(work);
    await writeFile(join(work, "notes.txt"), "in progress\n");
    await claudeConfigDirectory(
      { stateDir },
      { ...localAssignment(), attemptId: "attempt-two" },
    );
    assertEquals(
      await readFile(credentials, "utf8"),
      SYNTHETIC_CLAUDE_CREDENTIALS,
    );
    assertEquals(
      await readFile(join(work, "notes.txt"), "utf8"),
      "in progress\n",
    );
    assertEquals(
      (await readdir(join(stateDir, "claude-harness"))).sort(),
      ["attempt-one", "attempt-two"],
    );
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});
