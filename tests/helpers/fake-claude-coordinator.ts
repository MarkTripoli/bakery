import {
  type ClaudeHarnessEventRecorder,
  createClaudeHarnessExecutor,
} from "../../apps/worker/src/claude-harness.ts";
import { prepareScratchRepository } from "./harness.ts";
import { makeTempDir } from "./temp.ts";
import { SYNTHETIC_CLAUDE_CREDENTIALS } from "./harness-auth.ts";
import { mkdir, writeFile, chmod } from "node:fs/promises";

export const SESSION_ID = "00000000-0000-4000-8000-000000000003";

export type Fixture = {
  readonly repo: string;
  readonly aux: string;
  readonly argsPath: string;
  readonly promptPath: string;
  readonly ranPath: string;
};

export async function fixture(): Promise<Fixture> {
  const scratch = await prepareScratchRepository("bakery-coordinator-repo-");
  const aux = await makeTempDir({ prefix: "bakery-coordinator-aux-" });
  await mkdir(`${aux}/auth-source`, { recursive: true, mode: 0o700 });
  await writeFile(
    `${aux}/auth-source/.credentials.json`,
    SYNTHETIC_CLAUDE_CREDENTIALS,
  );
  return {
    repo: scratch.dir,
    aux,
    argsPath: `${aux}/args.txt`,
    promptPath: `${aux}/prompt.txt`,
    ranPath: `${aux}/ran`,
  };
}

export function initLine(): string {
  return JSON.stringify({
    type: "system",
    subtype: "init",
    session_id: SESSION_ID,
    claude_code_version: "2.1.296",
    model: "claude-opus-5-5",
    tools: ["Read", "Glob", "Grep"],
  });
}

export function resultLine(extra: Record<string, unknown>): string {
  return JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    session_id: SESSION_ID,
    total_cost_usd: 0.5,
    ...extra,
  });
}

export async function fakeClaude(
  f: Fixture,
  stream: readonly string[],
  middle = "",
  exitCode = 0,
): Promise<string> {
  await writeFile(`${f.aux}/stream.jsonl`, stream.join("\n") + "\n");
  const path = `${f.aux}/fake-claude`;
  await writeFile(
    path,
    `#!/bin/sh
touch '${f.ranPath}'
printf '%s\\n' "$@" > '${f.argsPath}'
cat > '${f.promptPath}'
${middle}
cat '${f.aux}/stream.jsonl'
exit ${exitCode}
`,
  );
  await chmod(path, 0o755);
  return path;
}

export function executorFor(
  f: Fixture,
  executable: string,
  options: {
    readonly timeLimitMs?: number;
    readonly authSourceDir?: string;
    readonly eventRecorder?: ClaudeHarnessEventRecorder;
  } = {},
) {
  return createClaudeHarnessExecutor({
    publishFor: () => () => Promise.reject(new Error("unexpected publish")),
    repositoryFor: () => f.repo,
    claudeExecutable: executable,
    stateDir: `${f.aux}/worker-state`,
    authSourceDir: options.authSourceDir ?? `${f.aux}/auth-source`,
    coordinatorTimeLimitMs: options.timeLimitMs ?? 30_000,
    coordinatorRetryDelaysMs: [0, 0],
    eventRecorder: options.eventRecorder,
    model: "claude-opus-5-5",
  });
}
