import { assertEquals } from "@std/assert";
import {
  createHarnessJudgeTransport,
  type JudgeCall,
  type JudgeTransport,
} from "../../apps/worker/src/bounded-judge.ts";
import { createCodexJudgeTransport } from "../../apps/worker/src/codex-harness.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";
import { localAssignment } from "../helpers/worker-execution/recovery-support.ts";
import { syntheticAuthSource } from "../helpers/harness-auth.ts";
import { writeFile, chmod, readFile, rm } from "node:fs/promises";

const RUN_PERMISSIONS = {
  sanitizeResources: false,
  sanitizeOps: false,
} as const;

const ANSWER = { score: 0.9, passed: true, reason: null, answer: { ok: true } };

function judgeCall(harness: string | null): JudgeCall {
  const assignment = {
    ...localAssignment(),
    agentConfig: harness === null ? null : { harness },
    billing: { model: "gpt-6.2-sol" },
  } as unknown as JobAssignment;
  return {
    assignment,
    prompt: "Score the output.",
    answerSchema: { type: "object" },
    maxOutputTokens: 1024,
    timeLimitMs: 10_000,
    signal: new AbortController().signal,
  };
}

function named(name: string): JudgeTransport {
  return () =>
    Promise.resolve({
      kind: "answered",
      answer: name,
      usage: {
        providerCallId: name,
        inputTokens: null,
        outputTokens: null,
        costUsd: null,
      },
    });
}

Deno.test("the judge runs on the transport of the job's harness and refuses one this worker lacks", async () => {
  const transport = createHarnessJudgeTransport({
    claude_code: named("claude_code"),
    codex: named("codex"),
  });
  for (const harness of ["codex", "claude_code"]) {
    const result = await transport(judgeCall(harness));
    assertEquals(result.kind === "answered" && result.answer, harness);
  }
  const unpinned = await transport(judgeCall(null));
  assertEquals(unpinned.kind === "answered" && unpinned.answer, "claude_code");
  assertEquals(await transport(judgeCall("pi")), {
    kind: "unavailable",
    reason: "no judge for the pi harness is configured on this worker",
  });
});

async function fakeCodex(dir: string, body: string): Promise<string> {
  const executable = dir + "/fake-codex";
  await writeFile(
    executable,
    `#!/bin/sh
printf '%s\\n' "$@" > '${dir}/args.txt'
answer=''
schema=''
while [ $# -gt 0 ]; do
  case "$1" in
    --output-last-message) answer="$2"; shift ;;
    --output-schema) schema="$2"; shift ;;
  esac
  shift
done
cat "$schema" > '${dir}/schema.json'
${body}
`,
  );
  await chmod(executable, 0o755);
  return executable;
}

function codexJudge(dir: string, executable: string) {
  return createCodexJudgeTransport({
    codexExecutable: executable,
    authSourceDir: syntheticAuthSource("auth.json"),
    stateDir: dir + "/state",
  });
}

Deno.test({
  name:
    "the Codex judge passes the billed model and answer schema, and reports the answer and usage",
  ...RUN_PERMISSIONS,
  fn: async () => {
    const dir = await Deno.makeTempDir();
    try {
      const executable = await fakeCodex(
        dir,
        `echo '{"type":"thread.started","thread_id":"thread-1"}'
echo '{"type":"turn.completed","usage":{"input_tokens":12,"output_tokens":5}}'
printf '%s' '${JSON.stringify(ANSWER)}' > "$answer"
exit 0`,
      );
      const result = await codexJudge(dir, executable)(judgeCall("codex"));
      assertEquals(result, {
        kind: "answered",
        answer: ANSWER,
        usage: {
          providerCallId: "thread-1",
          inputTokens: 12,
          outputTokens: 5,
          costUsd: null,
        },
      });
      const args = (await readFile(dir + "/args.txt", "utf8")).split("\n");
      assertEquals(args[args.indexOf("--model") + 1], "gpt-6.2-sol");
      assertEquals(args[args.indexOf("--sandbox") + 1], "read-only");
      assertEquals(
        JSON.parse(await readFile(dir + "/schema.json", "utf8")),
        { type: "object" },
      );
    } finally {
      await rm(dir, { recursive: true });
    }
  },
});

Deno.test({
  name: "a Codex judge that exits non-zero or writes no JSON is a failed call",
  ...RUN_PERMISSIONS,
  fn: async () => {
    const dir = await Deno.makeTempDir();
    try {
      const crashed = await codexJudge(
        dir,
        await fakeCodex(dir, "exit 3"),
      )(judgeCall("codex"));
      assertEquals(
        crashed.kind === "failed" && crashed.reason,
        "codex exited with code 3",
      );
      const prose = await codexJudge(
        dir,
        await fakeCodex(dir, `printf 'looks good' > "$answer"; exit 0`),
      )(judgeCall("codex"));
      assertEquals(
        prose.kind === "failed" && prose.reason,
        "codex finished without a JSON answer",
      );
    } finally {
      await rm(dir, { recursive: true });
    }
  },
});
