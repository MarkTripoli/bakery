import { createProviderRunMeter } from "../../apps/worker/src/measured-usage.ts";
import {
  assert,
  assertEquals,
  assertFalse,
  assertRejects,
  assertStringIncludes,
} from "../helpers/assert.ts";
import { syntheticAuthSource } from "../helpers/harness-auth.ts";
import {
  LARGE_INPUT_TOKEN,
  LARGE_INPUT_URL,
  largeInputFixture,
} from "../helpers/large-input-fixture.ts";
import type { ToolGatewayFactory } from "../../apps/worker/src/tool-gateway.ts";
import {
  ADD_FILE_BESIDE_INPUTS,
  pinnedBrief,
} from "../helpers/harness-context-fixture.ts";
import {
  PINNED_SKILL_TEXT,
  pinnedSkill,
} from "../helpers/harness-skill-fixture.ts";
import type { ReadAttemptContext } from "../../apps/worker/src/harness-context.ts";
import { SPEND_LIMIT_FAULT_CODE } from "../../apps/worker/src/harness-freeform.ts";
import {
  createPiHarnessExecutor,
  type PiHarnessControl,
  selectPiResumeSessionFile,
} from "../../apps/worker/src/pi-harness.ts";
import {
  outcomeResult,
  parseActionOutput,
} from "../../apps/worker/src/supervisor-support.ts";
import { validateWorkerReferences } from "../../packages/persistence/src/event-journal.ts";
import type { PgTransactionClient } from "../../packages/persistence/src/postgres.ts";
import type { AttemptRow } from "../../packages/persistence/src/types.ts";
import { workerActionOutputSchema } from "../../packages/contracts/src/contracts.ts";
import { canonicalJson } from "../../apps/server/src/platform/canonical-json.ts";
import type { JobAssignment, JsonValue } from "../../apps/worker/src/types.ts";
import { localAssignment } from "../helpers/worker-execution/recovery-support.ts";
import { gitText, prepareScratchRepository } from "../helpers/harness.ts";
import type { WorkerApiClient } from "../../apps/worker/src/client.ts";
import { NativeOutputCapture } from "../../apps/worker/src/native-output.ts";
import {
  EventSpool,
  terminalReservationBytes,
} from "../../apps/worker/src/spool.ts";
import type {
  OutputBatch,
  WorkerOutputBinding,
} from "../../apps/worker/src/types.ts";
import { readAgentStream } from "../../apps/web/src/pages/session-thread-model.ts";
import {
  writeFile,
  chmod,
  readFile,
  stat,
  readdir,
  rm,
  symlink,
} from "node:fs/promises";
import { isNotFound } from "@bakery/config/process";
import { test } from "node:test";
import { makeTempDir } from "../helpers/temp.ts";

const SESSION_ID = "00000000-0000-4000-8000-000000000011";
const FOREIGN_ID = "00000000-0000-4000-8000-000000000099";
const PI_STDOUT_SECRET = "pi-stdout-secret-value-442";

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
  repositoryId = crypto.randomUUID(),
): Promise<JobAssignment> {
  const base = localAssignment();
  return {
    ...base,
    agentSessionId: crypto.randomUUID(),
    input: {
      repositoryId,
      planArtifact: crypto.randomUUID(),
      repositoryProfile: await repositoryProfile(),
      instructions: "Do not change any file.",
      scratchDir,
    },
  } as JobAssignment;
}

async function fakePi(
  dir: string,
  mode:
    | "complete"
    | "parse"
    | "control"
    | "overflow"
    | "large"
    | "reference"
    | "secret"
    | "no-change"
    | "timeout"
    | "timeout-bare"
    | "long-line" = "complete",
): Promise<
  { executable: string; argsPath: string; envPath: string; promptPath: string }
> {
  // A model tool call may echo server reference keys; "reference" mode emits
  // one so the shipped result can be checked against reference validation.
  const toolArguments = mode === "reference"
    ? JSON.stringify({
      path: "notes.txt",
      sessionId: FOREIGN_ID,
      nested: { checkRunIds: [FOREIGN_ID], snapshotId: FOREIGN_ID },
    })
    : mode === "secret"
    ? JSON.stringify({ path: "notes.txt", token: PI_STDOUT_SECRET })
    : JSON.stringify({ path: "notes.txt" });
  const argsPath = `${dir}/pi-args.txt`;
  const envPath = `${dir}/pi-env.txt`;
  const promptPath = `${dir}/pi-prompts.txt`;
  const executable = `${dir}/fake-pi`;
  await writeFile(
    executable,
    `#!/bin/sh
set -eu
if [ "\${1:-}" = "--version" ]; then
  printf '%s\\n' 'pi 0.8.0-fake'
  exit 0
fi
printf '%s\\n' "$@" > '${argsPath}'
env > '${envPath}'
session_dir=""
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--session-dir" ]; then
    session_dir="$2"
    shift 2
  else
    shift
  fi
done
mkdir -p "$session_dir"
printf '%s\\n' '{"type":"session","id":"${SESSION_ID}"}' > "$session_dir/session.jsonl"
control_count=0
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":"\\([^\"]*\\)".*/\\1/p')
  case "$line" in
    *'"type":"get_state"'*)
      if [ '${mode}' = 'parse' ]; then
        printf '%s\\n' '{"type":"response","command":"parse","success":false}'
        exit 0
      fi
      printf '%s\\n' '{"id":"'"$id"'","type":"response","command":"get_state","success":true,"data":{"sessionId":"${SESSION_ID}","sessionFile":"session.jsonl","model":{"provider":"fake-provider","id":"fake-model"}}}'
      ;;
    *'"type":"prompt"'*)
      if [ '${mode}' != 'no-change' ] && [ '${mode}' != 'timeout-bare' ] && [ '${mode}' != 'parse' ] && [ '${mode}' != 'overflow' ]; then
        printf 'changed\\n' >> "$PWD/notes.txt"
      fi
      if [ '${mode}' = 'control' ]; then
        case "$line" in
          *'"streamingBehavior":"steer"'*)
            printf '%s\\n' '{"id":"'"$id"'","type":"response","command":"prompt","success":true,"data":{"disposition":"queued"}}'
            control_count=1
            ;;
          *'"streamingBehavior":"followUp"'*)
            printf '%s\\n' '{"id":"'"$id"'","type":"response","command":"prompt","success":true,"data":{"disposition":"queued"}}'
            if [ "$control_count" -eq 1 ]; then
              printf '%s\\n' '{\"type\":\"agent_settled\",\"aborted\":false}'
            fi
            ;;
          *)
            printf '%s\\n' "$line" >> '${promptPath}'
            printf '%s\\n' '{"id":"'"$id"'","type":"response","command":"prompt","success":true,"data":{"disposition":"started"}}'
            ;;
        esac
      else
        printf '%s\\n' "$line" >> '${promptPath}'
        printf '%s\\n' '{"id":"'"$id"'","type":"response","command":"prompt","success":true,"data":{"disposition":"started"}}'
        printf '%s\\n' '{\"type\":\"agent_start\"}'
        if [ '${mode}' = 'timeout' ]; then
          printf '%s\\n' '${PI_STDOUT_SECRET}' >> "$PWD/leak.txt"
        fi
        if [ '${mode}' = 'timeout' ] || [ '${mode}' = 'timeout-bare' ]; then
          continue
        fi
        if [ '${mode}' = 'overflow' ]; then
          printf '%s\\n' '{\"type\":\"message_start\",\"message\":{\"role\":\"assistant\",\"content\":[]}}'
          chunk=$(printf '%060000d' 0 | tr '0' a)
          i=0
          while [ "$i" -lt 141 ]; do
            printf '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":"%s"}}\\n' "$chunk"
            i=$((i + 1))
          done
          printf '%s\\n' '{\"type\":\"agent_settled\",\"aborted\":false}'
          exit 0
        fi
        if [ '${mode}' = 'large' ]; then
          large=$(printf '%015000d' 0 | tr '0' a)
          i=0
          while [ "$i" -lt 40 ]; do
            printf '{"type":"message_start","message":{"role":"assistant","content":[{"type":"text","text":"%s"}]}}\\n' "$large"
            printf '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"%s"}],"stopReason":"stop"}}\\n' "$large"
            printf '{"type":"turn_end","message":{"role":"assistant","content":[{"type":"text","text":"%s"}],"stopReason":"stop"},"toolResults":[]}\\n' "$large"
            i=$((i + 1))
          done
          printf '%s\\n' '{\"type\":\"agent_settled\",\"aborted\":false}'
          exit 0
        fi
        printf '%s\\n' '{\"type\":\"turn_start\"}'
        if [ '${mode}' = 'long-line' ]; then
          long=$(printf '%0200000d' 0 | tr '0' a)
          printf '{"type":"tool_execution_end","toolCallId":"call-0","toolName":"read","result":"%s","isError":false}\\n' "$long"
        fi
        printf '%s\\n' '{\"type\":\"message_start\",\"message\":{\"role\":\"assistant\",\"content\":[]}}'
        printf '%s\\n' '{\"type\":\"message_update\",\"usage\":{\"input\":3,\"output\":5,\"totalTokens\":8},\"assistantMessageEvent\":{\"type\":\"text_start\",\"contentIndex\":0}}'
        printf '%s\\n' '{"type":"message_update","usage":{"input":3,"output":5,"totalTokens":8},"assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":"hello   "}}'
        printf '%s\\n' '{"type":"message_update","usage":{"input":3,"output":5,"totalTokens":8},"assistantMessageEvent":{"type":"text_end","contentIndex":0,"content":"hello   world"}}'
        printf '%s\\n' '{\"type\":\"message_update\",\"usage\":{\"input\":3,\"output\":5,\"totalTokens\":8},\"assistantMessageEvent\":{\"type\":\"toolcall_start\",\"contentIndex\":1,\"id\":\"call-1\",\"toolName\":\"read\"}}'
        printf '%s\\n' '{\"type\":\"message_update\",\"usage\":{\"input\":3,\"output\":5,\"totalTokens\":8},\"assistantMessageEvent\":{\"type\":\"toolcall_delta\",\"contentIndex\":1,\"delta\":\"{\\\"path\\\":\\\"notes.txt\\\"}\"}}'
        printf '%s\\n' '{\"type\":\"message_update\",\"usage\":{\"input\":3,\"output\":5,\"totalTokens\":8},\"assistantMessageEvent\":{\"type\":\"toolcall_end\",\"contentIndex\":1,\"toolCall\":{\"type\":\"toolCall\",\"id\":\"call-1\",\"name\":\"read\",\"arguments\":${toolArguments}}}}'
        printf '%s\\n' '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"hello   world"},{"type":"toolCall","id":"call-1","name":"read","arguments":${toolArguments}}],"stopReason":"stop"}}'
        printf '%s\\n' '{\"type\":\"turn_end\",\"message\":{\"role\":\"assistant\",\"stopReason\":\"stop\"},\"toolResults\":[]}'
        printf '%s\\n' '{\"type\":\"agent_end\",\"messages\":[],\"willRetry\":false}'
        printf '%s\\n' '{\"type\":\"agent_settled\",\"aborted\":false}'
      fi
      ;;
  esac
done
`,
  );
  await chmod(executable, 0o755);
  return { executable, argsPath, envPath, promptPath };
}

test("Pi rejects a successful run that makes no repository changes", async () => {
  const scratch = await prepareScratchRepository("bakery-pi-no-changes-");
  const fake = await fakePi(scratch.dir, "no-change");
  const outcome = await executorFor(
    scratch.dir,
    fake.executable,
    `${scratch.dir}/worker-state`,
  ).execute(await assignment(scratch.dir), new AbortController().signal);
  assertEquals(outcome.status, "failed");
  if (outcome.status !== "failed") throw new Error("unreachable");
  assertEquals(
    (outcome.fault as Record<string, unknown>).code,
    "PI_HARNESS_NO_CHANGES",
  );
});

test("Pi completes an outlined phase that makes no repository changes", async () => {
  const scratch = await prepareScratchRepository("bakery-pi-phase-only-");
  const fake = await fakePi(scratch.dir, "no-change");
  const base = await assignment(scratch.dir);
  const outcome = await executorFor(
    scratch.dir,
    fake.executable,
    `${scratch.dir}/worker-state`,
  ).execute(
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
});

async function timedOutPi(
  mode: "timeout" | "timeout-bare",
  redactionSecrets?: readonly string[],
) {
  const scratch = await prepareScratchRepository("bakery-pi-timeout-");
  const fake = await fakePi(scratch.dir, mode);
  const requests: {
    artifactType: string;
    mediaType: string;
    subjectHeadSha?: string | null;
  }[] = [];
  const outcome = await executorFor(
    scratch.dir,
    fake.executable,
    `${scratch.dir}/worker-state`,
    { timeLimitMs: 1_000, redactionSecrets, requests },
  ).execute(await assignment(scratch.dir), new AbortController().signal);
  assertEquals(outcome.status, "failed");
  if (outcome.status !== "failed") throw new Error("unreachable");
  return {
    scratch,
    requests,
    fault: outcome.fault as Record<string, unknown>,
  };
}

test("Pi keeps a timed-out run's changes as the step's candidate", async () => {
  const { scratch, requests, fault } = await timedOutPi("timeout");
  assertEquals(fault.code, "PI_HARNESS_TIMEOUT");
  assertEquals(fault.retryable, true);
  assertEquals(
    requests.map((request) => request.artifactType),
    ["patch", "other"],
  );
  assertEquals(requests[1].mediaType, "application/x-git-bundle");
  const kept = requests[0].subjectHeadSha;
  assert(typeof kept === "string" && kept.length === 40);
  assertEquals(fault.keptWork, { headSha: kept });
  assertStringIncludes(
    await gitText(scratch.dir, ["show", `${kept}:notes.txt`]),
    "changed",
  );
});

test("Pi records no candidate when a timed-out run changed nothing", async () => {
  const { requests, fault } = await timedOutPi("timeout-bare");
  assertEquals(fault.code, "PI_HARNESS_TIMEOUT");
  assertEquals(requests.length, 0);
  assertEquals(fault.keptWork, undefined);
});

test("Pi refuses to keep timed-out work that holds a configured secret", async () => {
  const { scratch, requests, fault } = await timedOutPi("timeout", [
    PI_STDOUT_SECRET,
  ]);
  assertEquals(fault.code, "PI_HARNESS_TIMEOUT");
  assertEquals(requests.length, 0);
  assertEquals(fault.keptWork, undefined);
  assertFalse(JSON.stringify(fault).includes(PI_STDOUT_SECRET));
  assertEquals(await gitText(scratch.dir, ["status", "--porcelain"]), "");
});

function executorFor(
  worktree: string,
  fakeExecutable: string,
  stateDir: string,
  options: {
    readonly piAgentSourceDir?: string;
    readonly timeLimitMs?: number;
    readonly capabilities?: readonly string[];
    readonly registerControl?: (control: PiHarnessControl | undefined) => void;
    readonly readAttemptContext?: ReadAttemptContext;
    readonly model?: string;
    readonly redactionSecrets?: readonly string[];
    readonly requests?: {
      artifactType: string;
      mediaType: string;
      subjectHeadSha?: string | null;
    }[];
  } = {},
) {
  return createPiHarnessExecutor({
    model: options.model,
    publishFor: () => async (request) => {
      options.requests?.push(request);
      return {
        artifactId: crypto.randomUUID(),
        versionId: crypto.randomUUID(),
        sha256: await sha256Hex(request.bytes),
      };
    },
    repositoryFor: () => worktree,
    piExecutable: fakeExecutable,
    timeLimitMs: options.timeLimitMs,
    redactionSecrets: options.redactionSecrets,
    stateDir,
    piAgentSourceDir: options.piAgentSourceDir ??
      syntheticAuthSource("auth.json"),
    capabilities: options.capabilities ??
      ["stream", "resume", "steer", "follow_up"],
    registerControl: options.registerControl,
    readAttemptContext: options.readAttemptContext,
  });
}

const longToken = (name: string) => `${name}-${"t".repeat(1_500)}`;
const savedLogin = (name: string) => ({
  type: "oauth",
  access: longToken(`${name}-access`),
  refresh: longToken(`${name}-refresh`),
});
const MANY_LOGINS = {
  anthropic: savedLogin("anthropic"),
  openai: savedLogin("openai"),
};
const LOCAL_KEY = "synthetic-local-provider-key";
const LOCAL_HEADER_TOKEN = "synthetic-local-header-token";
const ELSEWHERE_KEY = "synthetic-elsewhere-provider-key";
const LOCAL_PROVIDER = {
  baseUrl: "http://model.example.invalid/v1",
  api: "openai-completions",
  apiKey: LOCAL_KEY,
  headers: { Authorization: `Bearer ${LOCAL_HEADER_TOKEN}` },
};
const TWO_PROVIDERS = {
  providers: {
    local: LOCAL_PROVIDER,
    elsewhere: { apiKey: ELSEWHERE_KEY },
  },
};

async function piRunFrom(
  files: { readonly auth?: unknown; readonly models?: unknown },
  model: string,
) {
  const scratch = await prepareScratchRepository("bakery-pi-unit-");
  const fake = await fakePi(scratch.dir);
  const source = await makeTempDir({ prefix: "bakery-pi-source-" });
  if (files.auth !== undefined) {
    await writeFile(`${source}/auth.json`, JSON.stringify(files.auth));
  }
  if (files.models !== undefined) {
    await writeFile(`${source}/models.json`, JSON.stringify(files.models));
  }
  const outside = await makeTempDir({ prefix: "bakery-pi-seen-" });
  const executable = `${outside}/recording-pi`;
  await writeFile(
    executable,
    `#!/bin/sh
[ -z "\${PI_CODING_AGENT_DIR:-}" ] || cp -Rp "\$PI_CODING_AGENT_DIR/." '${outside}/folder'
exec '${fake.executable}' "$@"
`,
  );
  await chmod(executable, 0o755);
  const executor = executorFor(
    scratch.dir,
    executable,
    `${scratch.dir}/worker-state`,
    { piAgentSourceDir: source, model },
  );
  const value = await assignment(scratch.dir);
  const secrets = await executor.credentialRedactionSecrets!(value);
  const outcome = await executor.execute(value, new AbortController().signal);
  const folder: Record<string, unknown> = {};
  const names = await readdir(`${outside}/folder`).catch(() => []);
  for (const name of names) {
    const path = `${outside}/folder/${name}`;
    assertEquals((await stat(path)).mode & 0o777, 0o600);
    folder[name] = JSON.parse(await readFile(path, "utf8"));
  }
  return { outcome, folder, secrets: [...secrets].sort() };
}

for (
  const { name, files, model, folder, secrets } of [
    {
      name: "every file when it all fits, whatever the model is called",
      files: {
        auth: { openai: { key: ELSEWHERE_KEY } },
        models: { providers: { local: LOCAL_PROVIDER } },
      },
      model: "openai/gpt-oss",
      folder: {
        "auth.json": { openai: { key: ELSEWHERE_KEY } },
        "models.json": { providers: { local: LOCAL_PROVIDER } },
      },
      secrets: [ELSEWHERE_KEY, LOCAL_KEY, LOCAL_HEADER_TOKEN],
    },
    {
      name: "a models file provider beside many saved logins",
      files: { auth: MANY_LOGINS, models: TWO_PROVIDERS },
      model: "local/coder",
      folder: { "models.json": { providers: { local: LOCAL_PROVIDER } } },
      secrets: [LOCAL_KEY, LOCAL_HEADER_TOKEN],
    },
    {
      name: "one saved login among many",
      files: { auth: MANY_LOGINS, models: TWO_PROVIDERS },
      model: "openai/coder",
      folder: { "auth.json": { openai: MANY_LOGINS.openai } },
      secrets: [MANY_LOGINS.openai.access, MANY_LOGINS.openai.refresh],
    },
    {
      name: "a provider named in both files",
      files: {
        auth: { ...MANY_LOGINS, local: savedLogin("local") },
        models: TWO_PROVIDERS,
      },
      model: "local/org/coder",
      folder: {
        "auth.json": { local: savedLogin("local") },
        "models.json": { providers: { local: LOCAL_PROVIDER } },
      },
      secrets: [
        savedLogin("local").access,
        savedLogin("local").refresh,
        LOCAL_KEY,
        LOCAL_HEADER_TOKEN,
      ],
    },
    {
      name: "the whole file on a machine with no saved logins",
      files: { models: TWO_PROVIDERS },
      model: "local/coder",
      folder: { "models.json": TWO_PROVIDERS },
      secrets: [LOCAL_KEY, LOCAL_HEADER_TOKEN, ELSEWHERE_KEY],
    },
    {
      name: "everything for a provider neither file names",
      files: {
        auth: { anthropic: savedLogin("anthropic") },
        models: TWO_PROVIDERS,
      },
      model: "openrouter/coder",
      folder: {
        "auth.json": { anthropic: savedLogin("anthropic") },
        "models.json": TWO_PROVIDERS,
      },
      secrets: [
        savedLogin("anthropic").access,
        savedLogin("anthropic").refresh,
        LOCAL_KEY,
        LOCAL_HEADER_TOKEN,
        ELSEWHERE_KEY,
      ],
    },
  ]
) {
  test(`Pi copies and redacts ${name}`, async () => {
    const run = await piRunFrom(files, model);

    assertEquals(run.outcome.status, "completed", JSON.stringify(run.outcome));
    assertEquals(run.folder, folder);
    assertEquals(run.secrets, [...secrets].sort());
  });
}

test("Pi does not start on other logins when its provider's keys cannot be redacted", async () => {
  const run = await piRunFrom(
    {
      auth: { anthropic: savedLogin("anthropic") },
      models: { providers: { local: { apiKey: "k".repeat(5_000) } } },
    },
    "local/coder",
  );

  assertEquals(run.outcome.status, "failed", JSON.stringify(run.outcome));
  assertEquals(run.folder, {});
});

test("Pi refuses a symlinked login file whatever provider is configured", async () => {
  const scratch = await prepareScratchRepository("bakery-pi-unit-");
  const fake = await fakePi(scratch.dir);
  const source = syntheticAuthSource(
    "models.json",
    JSON.stringify(TWO_PROVIDERS),
  );
  await symlink(
    `${syntheticAuthSource("auth.json")}/auth.json`,
    `${source}/auth.json`,
  );
  const executor = executorFor(
    scratch.dir,
    fake.executable,
    `${scratch.dir}/worker-state`,
    { piAgentSourceDir: source, model: "local/coder" },
  );
  const outcome = await executor.execute(
    await assignment(scratch.dir),
    new AbortController().signal,
  );

  assertEquals(outcome.status, "failed", JSON.stringify(outcome));
  assertFalse(
    await readFile(fake.argsPath, "utf8").then(() => true, () => false),
  );
});

test("Pi RPC normalizes LF-byte events, waits for agent_settled, and records telemetry only", async () => {
  const scratch = await prepareScratchRepository("bakery-pi-unit-");
  const fake = await fakePi(scratch.dir);
  const repositoryId = crypto.randomUUID();
  const value = await assignment(scratch.dir, repositoryId);
  const stateDir = `${scratch.dir}/worker-state`;
  const outcome = await executorFor(
    scratch.dir,
    fake.executable,
    stateDir,
  ).execute(value, new AbortController().signal);

  assertEquals(outcome.status, "completed");
  if (outcome.status !== "completed") throw new Error("unreachable");
  const result = workerActionOutputSchema("harness.implement").parse(
    outcome.result,
  ) as Record<string, unknown>;
  assertEquals(result.sessionId, value.agentSessionId);
  assertEquals(result.piVersion, "pi 0.8.0-fake");
  const checkpoint = result.checkpoint as Record<string, unknown>;
  assertEquals(checkpoint.repositoryId, repositoryId);
  assertEquals(checkpoint.agentSessionId, value.agentSessionId);
  assertEquals(checkpoint.nativeSessionId, SESSION_ID);
  assertFalse("sessionId" in checkpoint);
  assertEquals(checkpoint.sessionFile, "session.jsonl");
  assertEquals(checkpoint.eligible, true);
  assertEquals(checkpoint.resumeEligible, true);
  assertEquals(checkpoint.checkpointEligible, true);
  assertStringIncludes(
    checkpoint.checkpointToken as string,
    `pi-harness/sessions/${repositoryId}/${value.agentSessionId}/${SESSION_ID}/session.jsonl`,
  );
  assertEquals(result.capabilities, [
    "stream",
    "resume",
    "steer",
    "follow_up",
  ]);
  assertEquals(result.telemetry, {
    providerUsage: { input: 3, output: 5, totalTokens: 8 },
    costUsd: null,
  });
  assertFalse("usage" in outcome);

  const events = result.events as Array<Record<string, unknown>>;
  assertEquals(events.map((event) => event.type), [
    "agent_start",
    "turn_start",
    "message_start",
    "message_update",
    "message_update",
    "message_update",
    "message_update",
    "message_update",
    "message_update",
    "message_end",
    "turn_end",
    "agent_end",
    "agent_settled",
  ]);
  const messageEnd = events.find((event) => event.type === "message_end");
  assertEquals(
    (messageEnd?.message as Record<string, unknown>).content,
    [
      { type: "text", text: "hello \u2028\u2029world" },
      {
        type: "toolCall",
        id: "call-1",
        name: "read",
        arguments: { path: "notes.txt" },
      },
    ],
  );

  const args = await readFile(fake.argsPath, "utf8");
  assertStringIncludes(args, "--mode\nrpc\n");
  assertStringIncludes(
    args,
    `--session-dir\n${stateDir}/pi-harness/${value.attemptId}/session\n`,
  );
  assertStringIncludes(args, "--no-context-files\n");
  assertStringIncludes(args, "--tools\nread,edit,write,grep,find,ls\n");
  assertStringIncludes(
    await readFile(fake.promptPath, "utf8"),
    "Do not change any file.",
  );
  await assertRejects(() => stat(`${stateDir}/pi-harness/${value.attemptId}`));
  await stat(
    `${stateDir}/pi-harness/sessions/${repositoryId}/${value.agentSessionId}/${SESSION_ID}/session.jsonl`,
  );
});

// Answers the reference queries validateWorkerReferences issues for one
// workflow attempt: only the bound agent session and the published artifact
// versions exist; check runs do not.
function referenceTransaction(
  runStepId: string,
  agentSessionId: string,
  artifactVersionIds: ReadonlySet<string>,
): PgTransactionClient {
  return {
    query: (text: string, params: unknown[] = []) => {
      if (text.includes("from bakery.jobs job")) {
        return {
          rows: [{
            action: "harness.implement",
            runId: crypto.randomUUID(),
            runStepId,
            taskId: crypto.randomUUID(),
            jobInput: {},
            inspectionId: null,
          }],
        };
      }
      if (text.includes("to_regclass")) return { rows: [{ exists: true }] };
      if (text.includes("from bakery.agent_sessions")) {
        return {
          rows: params[1] === agentSessionId && params[2] === runStepId
            ? [{ id: agentSessionId }]
            : [],
        };
      }
      if (text.includes("from bakery.check_runs")) return { rows: [] };
      if (text.includes("from bakery.artifact_versions")) {
        return {
          rows: artifactVersionIds.has(params[1] as string)
            ? [{ id: params[1] }]
            : [],
        };
      }
      throw new Error(`unexpected query: ${text}`);
    },
  } as unknown as PgTransactionClient;
}

async function referenceErrorCode(
  run: () => Promise<void>,
): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error && typeof error === "object" && "code" in error
      ? error.code
      : error;
  }
  return undefined;
}

test("Pi completed result with checkpoint and events passes server reference validation", async () => {
  const scratch = await prepareScratchRepository("bakery-pi-reference-");
  const fake = await fakePi(scratch.dir, "reference");
  const value = await assignment(scratch.dir);
  const outcome = await executorFor(
    scratch.dir,
    fake.executable,
    `${scratch.dir}/worker-state`,
  ).execute(value, new AbortController().signal);
  assertEquals(outcome.status, "completed");
  if (outcome.status !== "completed") throw new Error("unreachable");
  const result = workerActionOutputSchema("harness.implement").parse(
    outcome.result,
  ) as Record<string, unknown>;
  assert(result.checkpoint);
  const runStepId = crypto.randomUUID();
  const versions = new Set(
    (result.artifacts as Array<Record<string, unknown>>).map((artifact) =>
      artifact.versionId as string
    ),
  );
  const attempt: AttemptRow = {
    id: value.attemptId,
    organizationId: crypto.randomUUID(),
    jobId: value.jobId,
    workerHostId: crypto.randomUUID(),
    workerSessionId: null,
    workerSessionGeneration: "1",
    fence: "1",
    leaseTokenHash: "a".repeat(64),
    leaseExpiresAt: new Date(),
    leaseExpired: false,
    jobCurrentFence: "1",
    status: "running",
    lastEventSeq: "0",
  };
  const transaction = referenceTransaction(
    runStepId,
    value.agentSessionId!,
    versions,
  );
  // The checkpoint alone must not carry a server-resolved session key.
  assertEquals(
    await referenceErrorCode(() =>
      validateWorkerReferences(transaction, attempt, "job.succeeded", {
        result: { ...result, events: [] },
      })
    ),
    undefined,
  );
  assertEquals(
    await referenceErrorCode(() =>
      validateWorkerReferences(transaction, attempt, "job.succeeded", {
        result,
      })
    ),
    undefined,
  );
  assertEquals(
    await referenceErrorCode(() =>
      validateWorkerReferences(transaction, attempt, "job.succeeded", {
        result: { ...result, sessionId: crypto.randomUUID() },
      })
    ),
    "RESOURCE_NOT_FOUND",
  );
  assertFalse(JSON.stringify(result.events).includes(FOREIGN_ID));
  const messageEnd = (result.events as Array<Record<string, unknown>>)
    .find((event) => event.type === "message_end");
  assertEquals(
    ((messageEnd?.message as Record<string, unknown>).content as unknown[])
      .at(-1),
    {
      type: "toolCall",
      id: "call-1",
      name: "read",
      arguments: { path: "notes.txt", nested: {} },
    },
  );
});

test("Pi bounds completed event payloads below the worker result cap", async () => {
  const scratch = await prepareScratchRepository("bakery-pi-large-events-");
  const fake = await fakePi(scratch.dir, "large");
  const outcome = await executorFor(
    scratch.dir,
    fake.executable,
    `${scratch.dir}/worker-state`,
  ).execute(await assignment(scratch.dir), new AbortController().signal);

  assertEquals(outcome.status, "completed");
  if (outcome.status !== "completed") throw new Error("unreachable");
  workerActionOutputSchema("harness.implement").parse(outcome.result);
  const resultBytes = new TextEncoder().encode(
    JSON.stringify(outcomeResult(outcome)),
  ).byteLength;
  assert(resultBytes < 32_000);
});

test("Pi completes after an event line larger than 64 KiB", async () => {
  const scratch = await prepareScratchRepository("bakery-pi-long-line-");
  const fake = await fakePi(scratch.dir, "long-line");
  const outcome = await executorFor(
    scratch.dir,
    fake.executable,
    `${scratch.dir}/worker-state`,
  ).execute(await assignment(scratch.dir), new AbortController().signal);

  assertEquals(outcome.status, "completed");
});

test("Pi rejects assistant message accumulation past the state cap", async () => {
  const scratch = await prepareScratchRepository(
    "bakery-pi-message-overflow-",
  );
  const fake = await fakePi(scratch.dir, "overflow");
  const outcome = await executorFor(
    scratch.dir,
    fake.executable,
    `${scratch.dir}/worker-state`,
  ).execute(await assignment(scratch.dir), new AbortController().signal);

  assertEquals(outcome.status, "failed");
  if (outcome.status !== "failed") throw new Error("unreachable");
  assertEquals(
    (outcomeResult(outcome).fault as Record<string, unknown>).code,
    "PI_HARNESS_EXIT_NONZERO",
  );
});

test("Pi resumes a retained session and refuses a tampered checkpoint", async () => {
  const worktree = await prepareScratchRepository(
    "bakery-pi-resume-worktree-",
  );
  const fixture = await prepareScratchRepository(
    "bakery-pi-resume-fixture-",
  );
  const fake = await fakePi(fixture.dir);
  const stateDir = `${fixture.dir}/worker-state`;
  const firstAssignment = await assignment(worktree.dir);
  const executor = executorFor(worktree.dir, fake.executable, stateDir);
  const first = await executor.execute(
    firstAssignment,
    new AbortController().signal,
  );
  assertEquals(first.status, "completed");
  if (first.status !== "completed") throw new Error("unreachable");
  const firstResult = workerActionOutputSchema("harness.implement").parse(
    first.result,
  ) as Record<string, unknown>;
  const checkpoint = firstResult.checkpoint as Record<string, unknown>;
  const resumeInput = {
    ...(firstAssignment.input as Record<string, unknown>),
    resume: {
      sessionId: checkpoint.nativeSessionId,
      worktreeRevision: checkpoint.worktreeRevision,
      checkpointToken: checkpoint.checkpointToken,
      eligible: true,
      resumeEligible: true,
      checkpointEligible: true,
    },
  };
  const resumedAssignment = {
    ...firstAssignment,
    attemptId: crypto.randomUUID(),
    input: resumeInput,
    currentCheckpoints: [checkpoint],
  } as JobAssignment;
  await gitText(worktree.dir, [
    "reset",
    "--hard",
    String(checkpoint.worktreeRevision),
  ]);
  const resumed = await executor.execute(
    resumedAssignment,
    new AbortController().signal,
  );
  assertEquals(resumed.status, "completed");
  if (resumed.status !== "completed") throw new Error("unreachable");
  const resumedResult = workerActionOutputSchema("harness.implement").parse(
    resumed.result,
  ) as Record<string, unknown>;
  assertEquals(resumedResult.sessionId, firstAssignment.agentSessionId);
  assertStringIncludes(
    await readFile(fake.argsPath, "utf8"),
    `--session\n${stateDir}/pi-harness/${resumedAssignment.attemptId}/session/${SESSION_ID}.jsonl\n`,
  );

  const retainedSession = `${stateDir}/pi-harness/sessions/${
    (firstAssignment.input as Record<string, unknown>).repositoryId
  }/${firstAssignment.agentSessionId}/${SESSION_ID}/session.jsonl`;
  await writeFile(
    retainedSession,
    `{"type":"session","id":"${SESSION_ID}"}\ntampered\n`,
  );
  await gitText(worktree.dir, [
    "reset",
    "--hard",
    String(checkpoint.worktreeRevision),
  ]);
  const tamperedAssignment = {
    ...resumedAssignment,
    attemptId: crypto.randomUUID(),
  } as JobAssignment;
  const tampered = await executor.execute(
    tamperedAssignment,
    new AbortController().signal,
  );
  assertEquals(tampered.status, "completed");
  assert(
    !(await readFile(fake.argsPath, "utf8")).includes(
      `--session\n${stateDir}/pi-harness/${tamperedAssignment.attemptId}/session/`,
    ),
  );
});

test("Pi starts fresh when the CLI version changed since the checkpoint (#418)", async () => {
  const worktree = await prepareScratchRepository("bakery-pi-ver-worktree-");
  const fixture = await prepareScratchRepository("bakery-pi-ver-fixture-");
  const fake = await fakePi(fixture.dir);
  const stateDir = `${fixture.dir}/worker-state`;
  const firstAssignment = await assignment(worktree.dir);
  const executor = executorFor(worktree.dir, fake.executable, stateDir);
  const first = await executor.execute(
    firstAssignment,
    new AbortController().signal,
  );
  assertEquals(first.status, "completed");
  if (first.status !== "completed") throw new Error("unreachable");
  const checkpoint = (first.result as Record<string, unknown>)
    .checkpoint as Record<string, unknown>;
  assertEquals(checkpoint.harnessVersion, "pi 0.8.0-fake");
  // The contract field is additive (older checkpoints lack it), so a
  // checkpoint without it still parses; the adapter treats it as a version
  // mismatch and starts fresh (asserted below, for a changed version and for a
  // missing one).
  const { harnessVersion: _omitted, ...withoutVersion } = checkpoint;
  workerActionOutputSchema("harness.implement").parse({
    ...(first.result as Record<string, unknown>),
    checkpoint: withoutVersion,
  });
  const resumeFrom = (attemptId: string) => ({
    ...firstAssignment,
    attemptId,
    input: {
      ...(firstAssignment.input as Record<string, unknown>),
      resume: {
        sessionId: checkpoint.nativeSessionId,
        worktreeRevision: checkpoint.worktreeRevision,
        checkpointToken: checkpoint.checkpointToken,
        eligible: true,
        resumeEligible: true,
        checkpointEligible: true,
      },
    },
    currentCheckpoints: [checkpoint],
  } as JobAssignment);
  // The CLI is upgraded between the checkpoint and the resume.
  await writeFile(
    fake.executable,
    (await readFile(fake.executable, "utf8")).replace(
      "pi 0.8.0-fake",
      "pi 0.9.0-fake",
    ),
  );
  const upgraded = resumeFrom(crypto.randomUUID());
  const outcome = await executor.execute(
    upgraded,
    new AbortController().signal,
  );
  assertEquals(outcome.status, "completed");
  assertFalse(
    (await readFile(fake.argsPath, "utf8")).includes("--session\n"),
    "a checkpoint from another Pi version must not resume",
  );
  // An older checkpoint sidecar that lacks `harnessVersion` must not resume
  // either, even though the CLI version now matches the one it was written by.
  const sidecars: string[] = [];
  const collect = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) await collect(path);
      else if (entry.name === ".bakery-checkpoint.json") sidecars.push(path);
    }
  };
  await collect(stateDir);
  assertEquals(sidecars.length, 1);
  const sidecar = JSON.parse(await readFile(sidecars[0]!, "utf8")) as Record<
    string,
    unknown
  >;
  assertEquals(sidecar.harnessVersion, "pi 0.9.0-fake");
  delete sidecar.harnessVersion;
  await writeFile(sidecars[0]!, JSON.stringify(sidecar));
  const legacyOutcome = await executor.execute(
    resumeFrom(crypto.randomUUID()),
    new AbortController().signal,
  );
  assertEquals(legacyOutcome.status, "completed");
  assertFalse(
    (await readFile(fake.argsPath, "utf8")).includes("--session\n"),
    "a checkpoint without harnessVersion must not resume",
  );
});

test("Pi resume requires identity, revision, and checkpoint proof", () => {
  const base = localAssignment() as JobAssignment;
  const agentSessionId = base.agentSessionId ?? crypto.randomUUID();
  const checkpoint = {
    agentSessionId,
    nativeSessionId: SESSION_ID,
    worktreeRevision: "base-sha",
    checkpointToken: "pi-harness/sessions/repo/agent/session.jsonl",
  };
  const input = {
    resume: {
      sessionId: SESSION_ID,
      worktreeRevision: "base-sha",
      checkpointToken: "pi-harness/sessions/repo/agent/session.jsonl",
    },
  };
  assertEquals(
    selectPiResumeSessionFile(
      { agentSessionId, currentCheckpoints: [checkpoint] },
      input,
      "base-sha",
    ),
    "pi-harness/sessions/repo/agent/session.jsonl",
  );
  assertEquals(
    selectPiResumeSessionFile(
      { agentSessionId, currentCheckpoints: [checkpoint] },
      input,
      "changed-sha",
    ),
    undefined,
  );
  assertEquals(
    selectPiResumeSessionFile(
      {
        agentSessionId,
        currentCheckpoints: [{
          ...checkpoint,
          nativeSessionId: crypto.randomUUID(),
        }],
      },
      input,
      "base-sha",
    ),
    undefined,
  );
});

test("Pi maps steer and follow-up controls to advertised streaming behavior", async () => {
  const scratch = await prepareScratchRepository("bakery-pi-controls-");
  const fake = await fakePi(scratch.dir, "control");
  const value = await assignment(scratch.dir);
  const ready = Promise.withResolvers<PiHarnessControl>();
  const executor = executorFor(
    scratch.dir,
    fake.executable,
    `${scratch.dir}/worker-state`,
    { registerControl: (control) => control && ready.resolve(control) },
  );
  const running = executor.execute(value, new AbortController().signal);
  const busy = await executor.execute(
    await assignment(scratch.dir),
    new AbortController().signal,
  );
  assertEquals(busy.status, "failed");
  if (busy.status !== "failed") throw new Error("unreachable");
  assertEquals(
    (outcomeResult(busy).fault as Record<string, unknown>).code,
    "PI_HARNESS_BUSY",
  );
  assertEquals(
    (outcomeResult(busy).fault as Record<string, unknown>).retryable,
    true,
  );
  const control = await ready.promise;
  assertEquals(
    await control.send("steer_message", "steer-1", "Use the smaller change."),
    "accepted",
  );
  assertEquals(
    await control.send("follow_up_message", "follow-1", "Then summarize it."),
    "accepted",
  );
  assertEquals((await running).status, "completed");
});

test("Pi reports steering unsupported when the capability is not advertised", async () => {
  const scratch = await prepareScratchRepository(
    "bakery-pi-control-unsupported-",
  );
  const fake = await fakePi(scratch.dir, "control");
  const ready = Promise.withResolvers<PiHarnessControl>();
  const controller = new AbortController();
  const running = executorFor(
    scratch.dir,
    fake.executable,
    `${scratch.dir}/worker-state`,
    {
      capabilities: ["stream"],
      registerControl: (control) => control && ready.resolve(control),
    },
  ).execute(await assignment(scratch.dir), controller.signal);
  const control = await ready.promise;
  assertEquals(
    await control.send("steer_message", "unsupported-1", "No steering."),
    "unsupported",
  );
  controller.abort();
  assertEquals((await running).status, "canceled");
});

test("Pi no-id parse responses fail without waiting for a fabricated completion", async () => {
  const scratch = await prepareScratchRepository("bakery-pi-parse-");
  const fake = await fakePi(scratch.dir, "parse");
  const outcome = await executorFor(
    scratch.dir,
    fake.executable,
    `${scratch.dir}/worker-state`,
  ).execute(await assignment(scratch.dir), new AbortController().signal);
  assertEquals(outcome.status, "failed");
  if (outcome.status !== "failed") throw new Error("unreachable");
  assertEquals(
    (outcomeResult(outcome).fault as Record<string, unknown>).code,
    "PI_HARNESS_EXIT_NONZERO",
  );
  assertFalse("usage" in outcome);
});

test("Pi maps invalid input and unsupported actions to non-retryable faults", async () => {
  const scratch = await prepareScratchRepository("bakery-pi-faults-");
  const fake = await fakePi(scratch.dir);
  const executor = executorFor(
    scratch.dir,
    fake.executable,
    `${scratch.dir}/worker-state`,
  );
  const invalid = { ...localAssignment(), input: {} } as JobAssignment;
  const invalidOutcome = await executor.execute(
    invalid,
    new AbortController().signal,
  );
  assertEquals(invalidOutcome.status, "failed");
  if (invalidOutcome.status !== "failed") throw new Error("unreachable");
  assertEquals(
    (outcomeResult(invalidOutcome).fault as Record<string, unknown>).code,
    "PI_HARNESS_INPUT_INVALID",
  );
  assertEquals(
    (outcomeResult(invalidOutcome).fault as Record<string, unknown>).retryable,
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
    (outcomeResult(unsupportedOutcome).fault as Record<string, unknown>).code,
    "PI_HARNESS_ACTION_UNSUPPORTED",
  );
});

test("Pi refuses a dirty worktree before starting the child", async () => {
  const scratch = await prepareScratchRepository("bakery-pi-dirty-");
  await writeFile(`${scratch.dir}/notes.txt`, "edited leftover\n");
  const fake = await fakePi(scratch.dir);
  const outcome = await executorFor(
    scratch.dir,
    fake.executable,
    `${scratch.dir}/worker-state`,
  ).execute(
    await assignment(scratch.dir),
    new AbortController().signal,
  );
  assertEquals(outcome.status, "failed");
  if (outcome.status !== "failed") throw new Error("unreachable");
  const fault = outcome.fault as Record<string, unknown>;
  assertEquals(fault.code, "PI_HARNESS_WORKTREE_DIRTY");
  assertEquals(fault.status, 409);
  assertEquals(fault.retryable, false);
  let started = true;
  try {
    await stat(fake.argsPath);
  } catch (error) {
    if (!isNotFound(error)) throw error;
    started = false;
  }
  assertFalse(started);
});

// #528: agent.freeform on the Pi harness.

const FREEFORM_INPUT = {
  prompt: "Summarise the files you were given.",
  maxTurns: 3,
  timeout: "30s",
  maxCostUsd: 1,
  allowedTools: ["Read"],
};

async function freeformRun(
  body: string,
  input: Record<string, unknown> = {},
  timeLimitMs = 5_000,
  brief?:
    & Omit<Awaited<ReturnType<typeof pinnedBrief>>, "readAttemptContext">
    & {
      readAttemptContext?: Awaited<
        ReturnType<typeof pinnedBrief>
      >["readAttemptContext"];
    },
  extra: {
    assignment?: Record<string, unknown>;
    checkout?: boolean;
    toolGateway?: ToolGatewayFactory;
    largeInput?: Awaited<ReturnType<typeof largeInputFixture>>;
    skills?: boolean;
  } = {},
) {
  const scratch = await prepareScratchRepository("bakery-pi-freeform-");
  const envPath = `${scratch.dir}/pi-env.txt`;
  const contextPath = `${scratch.dir}/pi-context.txt`;
  const extensionPath = `${scratch.dir}/pi-extension.txt`;
  const argsPath = `${scratch.dir}/pi-args.txt`;
  const promptPath = `${scratch.dir}/pi-prompt.txt`;
  const executable = `${scratch.dir}/fake-pi`;
  await writeFile(
    executable,
    `#!/bin/sh
set -eu
if [ "\${1:-}" = "--version" ]; then printf '%s\\n' 'pi 0.8.0-fake'; exit 0; fi
printf '%s\\n' "$@" > '${argsPath}'
session_dir=""; extension=""
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--session-dir" ]; then session_dir="$2"; shift 2;
  elif [ "$1" = "--extension" ]; then extension="$2"; shift 2;
  else shift; fi
done
mkdir -p "$session_dir"
printf '%s %s\\n' "\${BAKERY_TOOL_GATEWAY_URL:-}" "\${BAKERY_TOOL_GATEWAY_TOKEN:-}" > '${envPath}'
ls "$(dirname "$session_dir")/context" > '${contextPath}' 2>/dev/null || true
if [ -n "$extension" ]; then cp "$extension" '${extensionPath}'; fi
printf '%s\\n' '{"type":"session","id":"${SESSION_ID}"}' > "$session_dir/session.jsonl"
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":"\\([^"]*\\)".*/\\1/p')
  case "$line" in
    *'"type":"get_state"'*)
      printf '%s\\n' '{"id":"'"$id"'","type":"response","command":"get_state","success":true,"data":{"sessionId":"${SESSION_ID}","sessionFile":"session.jsonl","model":{"provider":"p","id":"m"}}}'
      ;;
    *'"type":"prompt"'*)
      printf '%s\\n' "$line" >> '${promptPath}'
      printf '%s\\n' '{"id":"'"$id"'","type":"response","command":"prompt","success":true,"data":{"disposition":"started"}}'
      printf '%s\\n' '{"type":"agent_start"}'
${body}
      ;;
  esac
done
`,
  );
  await chmod(executable, 0o755);
  const published: Uint8Array[] = [];
  const value = {
    ...localAssignment(),
    action: "agent.freeform",
    agentSessionId: crypto.randomUUID(),
    input: {
      ...FREEFORM_INPUT,
      ...input,
      ...(extra.checkout
        ? { repositoryId: crypto.randomUUID(), revision: scratch.baseSha }
        : {}),
    },
    ...extra.assignment,
  } as unknown as JobAssignment;
  const skilled = extra.skills
    ? await pinnedSkill(`${scratch.dir}/worker-state`, value)
    : undefined;
  const meter = createProviderRunMeter();
  const executor = createPiHarnessExecutor({
    ...(extra.toolGateway ? { toolGateway: extra.toolGateway } : {}),
    publishFor: () => async (request) => {
      published.push(request.bytes);
      return {
        artifactId: crypto.randomUUID(),
        versionId: crypto.randomUUID(),
        sha256: await sha256Hex(request.bytes),
      };
    },
    repositoryFor: () => scratch.dir,
    piExecutable: executable,
    stateDir: `${scratch.dir}/worker-state`,
    piAgentSourceDir: syntheticAuthSource("auth.json"),
    capabilities: ["stream"],
    timeLimitMs,
    readAttemptContext: extra.largeInput?.readAttemptContext ??
      brief?.readAttemptContext,
  });
  const outcome = await meter.run(() =>
    executor.execute(
      extra.largeInput?.withContext(value) ?? skilled?.assignment ??
        (brief === undefined ? value : brief.withContext(value)),
      new AbortController().signal,
      undefined,
      skilled?.prepared,
    )
  );
  const read = async (path: string) =>
    await readFile(path, "utf8").catch(() => "");
  return {
    outcome,
    metered: meter.attach(value, outcome, undefined),
    value,
    skillRoot: skilled?.prepared.roots[0].rootPath,
    published: published.map((bytes) => new TextDecoder().decode(bytes)),
    args: await read(argsPath),
    prompt: await read(promptPath),
    gatewayEnvironment: (await read(envPath)).trim(),
    contextListing: await read(contextPath),
    extension: await read(extensionPath),
  };
}

const turn = (text: string, usage = '{"totalTokens":10}') =>
  [
    `printf '%s\\n' '{"type":"turn_start"}'`,
    `printf '%s\\n' '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"${text}"}],"stopReason":"stop","usage":${usage}}}'`,
    `printf '%s\\n' '{"type":"turn_end","message":{"role":"assistant","stopReason":"stop"},"toolResults":[]}'`,
  ].join("\n");
const settled = `printf '%s\\n' '{"type":"agent_settled","aborted":false}'`;

function freeformResult(
  outcome: Awaited<ReturnType<typeof freeformRun>>["outcome"],
) {
  assertEquals(outcome.status, "completed");
  if (outcome.status !== "completed") throw new Error("unreachable");
  return outcome.result as { sessionId: string; status: string };
}

function spendLimitFaultCode(
  outcome: Awaited<ReturnType<typeof freeformRun>>["outcome"],
): string {
  assertEquals(outcome.status, "failed");
  return (outcome as unknown as { fault: { code: string } }).fault.code;
}

test("Pi gives the model the pinned skills on agent.freeform", async () => {
  const run = await freeformRun(
    [turn("done"), settled].join("\n"),
    {},
    5_000,
    undefined,
    { skills: true },
  );
  freeformResult(run.outcome);
  assert(run.prompt.includes(PINNED_SKILL_TEXT), "the model reads the skill");
  assert(run.prompt.includes(run.skillRoot!), "and is told where it is");
});

test("Pi gives the model the pinned skills on harness.implement", async () => {
  const scratch = await prepareScratchRepository("bakery-pi-skills-");
  const fake = await fakePi(scratch.dir);
  const stateDir = `${scratch.dir}/worker-state`;
  const { assignment: skilled, prepared } = await pinnedSkill(
    stateDir,
    await assignment(scratch.dir),
  );
  const outcome = await executorFor(scratch.dir, fake.executable, stateDir)
    .execute(skilled, new AbortController().signal, undefined, prepared);
  assertEquals(outcome.status, "completed");
  const prompt = await readFile(fake.promptPath, "utf8");
  assert(prompt.includes(PINNED_SKILL_TEXT), "the model reads the skill");
  assert(prompt.includes(prepared.roots[0].rootPath));
});

test("Pi freeform answers with only the tools it asked for and publishes the last message", async () => {
  const spent = '{"input":3,"output":5,"totalTokens":8}';
  const run = await freeformRun(
    [turn("thinking", spent), turn("the final answer", spent), settled].join(
      "\n",
    ),
  );
  assertEquals(
    [
      run.metered.usage?.provider,
      run.metered.usage?.inputTokens,
      run.metered.usage?.outputTokens,
    ],
    ["p", "6", "10"],
  );
  const result = freeformResult(run.outcome);
  assertEquals(result.status, "completed");
  assertEquals(result.sessionId, run.value.agentSessionId);
  assertEquals<unknown>(
    parseActionOutput(run.value, result as unknown as JsonValue),
    result,
  );
  assertEquals(run.published, ["the final answer"]);
  assertStringIncludes(run.prompt, FREEFORM_INPUT.prompt);
  assertStringIncludes(run.args, "--tools\nread\n");
  assertFalse(run.args.includes("--no-approve"));
  assertFalse(run.args.includes("edit"));
  assertFalse(run.args.includes("bash"));
});

test("Pi freeform reading a checkout ignores the files it brings (#429)", async () => {
  const run = await freeformRun(
    [turn("ok"), settled].join("\n"),
    {},
    20_000,
    undefined,
    { checkout: true },
  );
  assertEquals(freeformResult(run.outcome).status, "completed");
  assertStringIncludes(run.args, "--no-context-files\n--no-approve\n");
});

test("Pi freeform reads a large input by range through an extension, and writes it whole without a gateway", async () => {
  const body = [turn("ok"), settled].join("\n");
  const onDemandFixture = await largeInputFixture();
  const onDemand = await freeformRun(body, {}, 5_000, undefined, {
    largeInput: onDemandFixture,
    toolGateway: onDemandFixture.toolGateway,
  });
  assertEquals(freeformResult(onDemand.outcome).status, "completed");
  assertStringIncludes(onDemand.prompt, "## Large inputs, read by range");
  assertStringIncludes(onDemand.prompt, "bakery_input_read");
  assertStringIncludes(onDemand.prompt, onDemandFixture.versionId);
  assertFalse(
    onDemand.contextListing.includes("dataset.txt"),
    "the large input is not written into the session",
  );
  assertEquals(onDemandFixture.ranges, []);
  assertStringIncludes(onDemand.args, "--extension\n");
  assertStringIncludes(onDemand.args, "--tools\nread,bakery_input_read\n");
  assertEquals(
    onDemand.gatewayEnvironment,
    `${LARGE_INPUT_URL} ${LARGE_INPUT_TOKEN}`,
  );
  assertStringIncludes(onDemand.extension, "bakery_input_read");
  assertStringIncludes(onDemand.extension, "tools/call");

  const wholeFixture = await largeInputFixture();
  const whole = await freeformRun(body, {}, 5_000, undefined, {
    largeInput: wholeFixture,
  });
  assertEquals(freeformResult(whole.outcome).status, "completed");
  assertFalse(whole.prompt.includes("## Large inputs, read by range"));
  assert(whole.contextListing.includes("dataset.txt"));
  assertEquals(wholeFixture.ranges.map((range) => range.offset), [0]);
  assertFalse(whole.args.includes("--extension"));
  assertStringIncludes(whole.args, "--tools\nread\n");
  assertEquals(whole.gatewayEnvironment, "");
  assertEquals(whole.extension, "");
});

test("Pi freeform with no tools still offers the ranged read when the session can read inputs", async () => {
  const fixture = await largeInputFixture();
  const run = await freeformRun(
    [turn("ok"), settled].join("\n"),
    { allowedTools: [] },
    5_000,
    undefined,
    { largeInput: fixture, toolGateway: fixture.toolGateway },
  );
  assertEquals(freeformResult(run.outcome).status, "completed");
  assertStringIncludes(run.args, "--tools\nbakery_input_read\n");
  assertFalse(run.args.includes("--no-tools"));
});

test("Pi freeform maps Glob and Grep to find and grep, and no tools to --no-tools", async () => {
  const some = await freeformRun([turn("ok"), settled].join("\n"), {
    allowedTools: ["Glob", "Grep"],
  });
  assertEquals(freeformResult(some.outcome).status, "completed");
  assertStringIncludes(some.args, "--tools\nfind,grep\n");
  const none = await freeformRun([turn("ok"), settled].join("\n"), {
    allowedTools: [],
  });
  assertEquals(freeformResult(none.outcome).status, "completed");
  assertStringIncludes(none.args, "--no-tools\n");
  assertFalse(none.args.includes("--tools"));
});

test("Pi freeform stops a session that starts one turn too many", async () => {
  const run = await freeformRun(
    [turn("one"), turn("two"), turn("three"), turn("four"), "sleep 60"].join(
      "\n",
    ),
    { maxTurns: 3 },
    20_000,
  );
  assertEquals(freeformResult(run.outcome).status, "failed");
  assertStringIncludes(run.published[0], "limit of 3 turns");
  assertStringIncludes(run.published[0], "one");
});

test("Pi freeform stops a session over its cost limit, priced or by tokens", async () => {
  const priced = await freeformRun(
    [turn("costly", '{"cost":{"total":2}}'), "sleep 60"].join("\n"),
    { maxCostUsd: 1 },
    20_000,
  );
  assertEquals(spendLimitFaultCode(priced.outcome), SPEND_LIMIT_FAULT_CODE);
  assertStringIncludes(priced.published[0], "limit of 1 USD");
  const unpriced = await freeformRun(
    [turn("tokens", '{"totalTokens":1000000}'), "sleep 60"].join("\n"),
    { maxCostUsd: 1 },
    20_000,
  );
  assertEquals(spendLimitFaultCode(unpriced.outcome), SPEND_LIMIT_FAULT_CODE);
  assertStringIncludes(unpriced.published[0], "limit of 1 USD");
});

test("Pi freeform reports a session that runs out of time as timed out", async () => {
  const run = await freeformRun([turn("slow start"), "sleep 60"].join("\n"), {
    timeout: "1s",
  });
  assertEquals(freeformResult(run.outcome).status, "timed_out");
  assertStringIncludes(run.published[0], "slow start");
});

test("Pi freeform ends at the step's own timeout, not at the worker's longer limit", async () => {
  const started = Date.now();
  const run = await freeformRun(
    [turn("slow start"), "sleep 60"].join("\n"),
    { timeout: "1s" },
    30_000,
  );
  assertEquals(freeformResult(run.outcome).status, "timed_out");
  assertStringIncludes(run.published[0], "slow start");
  assert(
    Date.now() - started < 15_000,
    "the step's 1s timeout ended the run, not the worker's 30s limit",
  );
});

test("Pi freeform materializes the step's pinned inputs before the session starts", async () => {
  const brief = await pinnedBrief();
  const run = await freeformRun(
    [turn("done"), settled].join("\n"),
    {},
    5_000,
    brief,
  );
  assertEquals(freeformResult(run.outcome).status, "completed");
  assertStringIncludes(run.prompt, "brief.md");
  assertStringIncludes(run.prompt, brief.digest);
});

test("Pi freeform refuses pinned inputs when no reader is wired", async () => {
  const brief = await pinnedBrief();
  const run = await freeformRun(
    [turn("done"), settled].join("\n"),
    {},
    5_000,
    { ...brief, readAttemptContext: undefined },
  );
  assertEquals(run.outcome.status, "failed");
  assertEquals(run.prompt, "", "no prompt reached the CLI");
});

test("Pi freeform refuses a tool it does not offer and an unbounded timeout before any process starts", async () => {
  for (
    const [input, code] of [
      [
        { allowedTools: ["Read", "Bash"] },
        "PI_HARNESS_FREEFORM_TOOL_REFUSED",
      ],
      [{ timeout: "forever" }, "PI_HARNESS_INPUT_INVALID"],
    ] as const
  ) {
    const run = await freeformRun(settled, { ...input });
    assertEquals(run.outcome.status, "failed");
    if (run.outcome.status !== "failed") throw new Error("unreachable");
    assertEquals(
      (outcomeResult(run.outcome).fault as Record<string, unknown>).code,
      code,
    );
    assertEquals(run.args, "", "no process was started");
  }
});

test("Pi freeform does not trust a run that settled without a message", async () => {
  const run = await freeformRun(settled);
  assertEquals(run.outcome.status, "failed");
  assertEquals(run.published.length, 0);
});

test("Pi gets a step's pinned inputs as files and an index in the prompt", async () => {
  const scratch = await prepareScratchRepository("bakery-pi-context-");
  const fake = await fakePi(scratch.dir);
  const brief = await pinnedBrief();
  const outcome = await executorFor(
    scratch.dir,
    fake.executable,
    `${scratch.dir}/worker-state`,
    { readAttemptContext: brief.readAttemptContext },
  ).execute(
    brief.withContext(await assignment(scratch.dir)),
    new AbortController().signal,
  );
  assertEquals(outcome.status, "completed", JSON.stringify(outcome));
  const prompt = await readFile(fake.promptPath, "utf8");
  assertStringIncludes(prompt, "Do not change any file.");
  assertStringIncludes(prompt, "brief.md");
  assertStringIncludes(prompt, brief.digest);
});

test("Pi refuses a step with pinned inputs when no reader is wired", async () => {
  const scratch = await prepareScratchRepository("bakery-pi-noreader-");
  const fake = await fakePi(scratch.dir);
  const brief = await pinnedBrief();
  const outcome = await executorFor(
    scratch.dir,
    fake.executable,
    `${scratch.dir}/worker-state`,
  ).execute(
    brief.withContext(await assignment(scratch.dir)),
    new AbortController().signal,
  );
  assertEquals(outcome.status, "failed");
  await assertRejects(() => stat(fake.promptPath));
});

// #24: rpi.plan on the Pi harness, as a bounded session over a pinned artifact.

test("Pi rpi.plan plans from the pinned design and answers with its one artifact", async () => {
  const brief = await pinnedBrief();
  const design = crypto.randomUUID();
  const run = await freeformRun(
    [turn("1. Do the thing."), settled].join("\n"),
    {},
    5_000,
    brief,
    { assignment: { action: "rpi.plan", input: { designArtifact: design } } },
  );
  assertEquals(run.outcome.status, "completed");
  if (run.outcome.status !== "completed") throw new Error("unreachable");
  assertEquals(Object.keys(run.outcome.result as object), ["artifact"]);
  assertEquals(run.published, ["1. Do the thing."]);
  assertStringIncludes(run.prompt, design);
});

test("Pi rpi.plan with nothing pinned is refused and starts no process; rpi.design needs the design tool", async () => {
  const unpinned = await freeformRun(
    turn("an invented plan"),
    {},
    5_000,
    undefined,
    {
      assignment: {
        action: "rpi.plan",
        input: { designArtifact: crypto.randomUUID() },
      },
    },
  );
  assertEquals(unpinned.outcome.status, "failed");
  assertEquals(
    (unpinned.outcome as unknown as { fault: { code: string } }).fault.code,
    "RPI_INPUT_MISSING",
  );
  assertEquals(unpinned.args, "", "no process was started");
  const research = await freeformRun(turn("invented"), {}, 5_000, undefined, {
    assignment: {
      action: "rpi.research",
      input: {
        taskId: crypto.randomUUID(),
        repositoryId: crypto.randomUUID(),
      },
    },
  });
  assertEquals(
    (research.outcome as unknown as { fault: { code: string } }).fault.code,
    "RPI_INPUT_MISSING",
  );
  assertEquals(research.args, "", "no process was started");
  const brief = await pinnedBrief();
  const design = await freeformRun(turn("a design"), {}, 5_000, brief, {
    assignment: {
      action: "rpi.design",
      input: { researchArtifact: crypto.randomUUID() },
    },
  });
  assertEquals(
    (design.outcome as unknown as { fault: { code: string } }).fault.code,
    "RPI_CAPABILITY_UNAVAILABLE",
  );
  assertEquals(design.published, []);
});

test("Pi accepts no output from a step that changed its pinned inputs", async () => {
  const brief = await pinnedBrief();
  const freeform = await freeformRun(
    [ADD_FILE_BESIDE_INPUTS, turn("done"), settled].join("\n"),
    {},
    5_000,
    brief,
  );
  assert(freeform.outcome.status === "failed");
  assertEquals(
    (outcomeResult(freeform.outcome).fault as Record<string, unknown>).code,
    "PI_HARNESS_CONTEXT_CHANGED",
  );
  assertEquals(freeform.published.length, 0);

  const scratch = await prepareScratchRepository("bakery-pi-changed-");
  const fake = await fakePi(scratch.dir);
  const script = await readFile(fake.executable, "utf8");
  await writeFile(
    fake.executable,
    script.replace(
      "env > '",
      () => `${ADD_FILE_BESIDE_INPUTS}\nenv > '`,
    ),
  );
  const outcome = await executorFor(
    scratch.dir,
    fake.executable,
    `${scratch.dir}/worker-state`,
    { readAttemptContext: brief.readAttemptContext },
  ).execute(
    brief.withContext(await assignment(scratch.dir)),
    new AbortController().signal,
  );
  assert(outcome.status === "failed", JSON.stringify(outcome));
  assertEquals(
    (outcomeResult(outcome).fault as Record<string, unknown>).code,
    "PI_HARNESS_CONTEXT_CHANGED",
  );
});

function outputBinding(attemptId: string): WorkerOutputBinding {
  const id = () => crypto.randomUUID();
  return {
    sessionId: id(),
    organizationId: id(),
    applicationId: id(),
    jobId: id(),
    taskId: null,
    runStepId: null,
    conversationId: null,
    logicalActor: "harness.implement:native",
    attemptId,
    workerHostId: id(),
    workerSessionId: id(),
    workerSessionGeneration: "1",
    fence: "1",
    writerGeneration: "1",
    highwater: "0",
    nextSequence: "1",
    closed: false,
    capture: "capturing",
    reason: null,
    archive: "pending",
  };
}

async function redactingCapture(value: JobAssignment) {
  const spoolDir = await makeTempDir({ prefix: "bakery-pi-output-" });
  const spool = await EventSpool.open({
    path: `${spoolDir}/output-spool.json`,
    maxRecords: 1_000,
    maxBytes: 1024 * 1024,
  });
  await spool.restoreJournalState(value.attemptId, "1", "0");
  await spool.reserveTerminal(
    value.attemptId,
    terminalReservationBytes({
      attemptId: value.attemptId,
      leaseToken: value.leaseToken,
      fence: value.fence,
    }),
  );
  const binding = outputBinding(value.attemptId);
  const capture = new NativeOutputCapture({
    assignment: value,
    binding,
    client: null as unknown as WorkerApiClient,
    spool,
    workerSessionId: binding.workerSessionId,
    workerSessionGeneration: binding.workerSessionGeneration,
    configuredSecrets: [PI_STDOUT_SECRET],
    leaseActive: () => true,
    waitForAck: () => Promise.resolve(),
  });
  const storedStdout = () =>
    spool.records()
      .filter((record) => record.type === "job.output")
      .flatMap((record) => (record.payload as OutputBatch).parts)
      .filter((part) => part.channel === "stdout")
      .map((part) => part.text)
      .join("");
  return { capture, storedStdout, spoolDir };
}

async function recordingModels(pi: string) {
  const outside = await makeTempDir({ prefix: "bakery-pi-seen-" });
  const seen = `${outside}/models.json`;
  const executable = `${outside}/recording-pi`;
  await writeFile(
    executable,
    `#!/bin/sh
[ -z "\${PI_CODING_AGENT_DIR:-}" ] || cp "\$PI_CODING_AGENT_DIR/models.json" '${seen}' 2>/dev/null
exec '${pi}' "$@"
`,
  );
  await chmod(executable, 0o755);
  return { executable, seen };
}

test("Pi gets the machine's own model providers and keeps their keys secret", async () => {
  const scratch = await prepareScratchRepository("bakery-pi-unit-");
  const fake = await fakePi(scratch.dir);
  const value = await assignment(scratch.dir);
  const apiKey = "local-provider-key-value-0001";
  const headerToken = "local-provider-header-token-0002";
  const capitalsKey = "AKIAEXAMPLEKEYID0003";
  const commandKey = "local-provider-command-key-0004";
  const models = JSON.stringify({
    providers: {
      local: {
        baseUrl: "http://model.example.invalid/v1",
        api: "openai-completions",
        apiKey,
        modelOverrides: {
          named: { apiKey: "UPPER_CASE_VARIABLE_NAME" },
          capitals: { apiKey: capitalsKey },
          command: { apiKey: `!echo '${commandKey}'` },
        },
        models: [{
          id: "local-model-with-a-long-name",
          headers: {
            Authorization: `Bearer ${headerToken}`,
            "Content-Type": "application/json",
          },
        }],
      },
    },
  });
  const { executable, seen } = await recordingModels(fake.executable);
  const executor = executorFor(
    scratch.dir,
    executable,
    `${scratch.dir}/worker-state`,
    { piAgentSourceDir: syntheticAuthSource("models.json", models) },
  );
  assertEquals(
    [...await executor.credentialRedactionSecrets!(value)].sort(),
    [apiKey, headerToken, capitalsKey, commandKey].sort(),
  );
  const outcome = await executor.execute(value, new AbortController().signal);
  assertEquals(outcome.status, "completed", JSON.stringify(outcome));
  assertEquals(await readFile(seen, "utf8"), models);
});

test("Pi publishes no patch that holds a model provider key", async () => {
  const scratch = await prepareScratchRepository("bakery-pi-unit-");
  const fake = await fakePi(scratch.dir);
  const apiKey = "local-provider-key-value-0003";
  const outside = await makeTempDir({ prefix: "bakery-pi-leak-" });
  const leaking = `${outside}/leaking-pi`;
  await writeFile(
    leaking,
    `#!/bin/sh
[ -z "\${PI_CODING_AGENT_DIR:-}" ] || printf '%s\\n' '${apiKey}' >> notes.txt
exec '${fake.executable}' "$@"
`,
  );
  await chmod(leaking, 0o755);
  const outcome = await executorFor(
    scratch.dir,
    leaking,
    `${scratch.dir}/worker-state`,
    {
      piAgentSourceDir: syntheticAuthSource(
        "models.json",
        JSON.stringify({ providers: { local: { apiKey } } }),
      ),
    },
  ).execute(await assignment(scratch.dir), new AbortController().signal);
  assertEquals(outcome.status, "failed", JSON.stringify(outcome));
  assertFalse(JSON.stringify(outcome).includes(apiKey));
});

for (
  const [name, models] of [
    ["it cannot read", "{ not json"],
    [
      "whose keys do not fit beside the login",
      JSON.stringify({
        providers: Object.fromEntries(
          [1, 2].map((n) => [`p${n}`, { apiKey: String(n).repeat(1_500) }]),
        ),
      }),
    ],
  ]
) {
  test(`Pi leaves out a models file ${name} and runs on its login`, async () => {
    const scratch = await prepareScratchRepository("bakery-pi-unit-");
    const fake = await fakePi(scratch.dir);
    const source = syntheticAuthSource(
      "auth.json",
      JSON.stringify({ token: "t".repeat(1_500) }),
    );
    await writeFile(`${source}/models.json`, models);
    const { executable, seen } = await recordingModels(fake.executable);
    const outcome = await executorFor(
      scratch.dir,
      executable,
      `${scratch.dir}/worker-state`,
      { piAgentSourceDir: source },
    ).execute(await assignment(scratch.dir), new AbortController().signal);
    assertEquals(outcome.status, "completed", JSON.stringify(outcome));
    assertFalse(await readFile(seen, "utf8").then(() => true, () => false));
  });
}

test("Pi is unavailable on a machine with neither a login nor model providers", async () => {
  const scratch = await prepareScratchRepository("bakery-pi-unit-");
  const fake = await fakePi(scratch.dir);
  const outcome = await executorFor(
    scratch.dir,
    fake.executable,
    `${scratch.dir}/worker-state`,
    { piAgentSourceDir: await makeTempDir({ prefix: "bakery-pi-empty-" }) },
  ).execute(await assignment(scratch.dir), new AbortController().signal);
  assertEquals(outcome.status, "failed", JSON.stringify(outcome));
  assertFalse(
    await readFile(fake.argsPath, "utf8").then(() => true, () => false),
  );
});

test("Pi stores its rpc stdout through the redacting output sink the web reads (#442)", async () => {
  const scratch = await prepareScratchRepository("bakery-pi-unit-");
  const fake = await fakePi(scratch.dir, "secret");
  const value = await assignment(scratch.dir);
  const { capture, storedStdout, spoolDir } = await redactingCapture(value);
  try {
    const outcome = await executorFor(
      scratch.dir,
      fake.executable,
      `${scratch.dir}/worker-state`,
    ).execute(value, new AbortController().signal, capture);
    assertEquals(outcome.status, "completed", JSON.stringify(outcome));
    assertEquals(await capture.finish(), {
      capture: "complete",
      reason: "clean-end",
    });

    const stdout = storedStdout();
    assertStringIncludes(stdout, '"type":"message_end"');
    assertStringIncludes(stdout, "[REDACTED]");
    assertFalse(stdout.includes(PI_STDOUT_SECRET));

    const reading = readAgentStream(stdout);
    assertEquals(reading.parts.map((part) => part.kind), ["said", "used"]);
    const used = reading.parts[1];
    assertEquals(used.kind === "used" && used.tool, "read");
    assertEquals(used.kind === "used" && used.target, "notes.txt");
  } finally {
    await rm(spoolDir, { recursive: true });
  }
});
