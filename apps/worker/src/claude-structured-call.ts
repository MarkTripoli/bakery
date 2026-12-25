import { rm } from "node:fs/promises";
import type { NativeOutputSink } from "./native-output.ts";
import { runBoundedHarness } from "./harness-common.ts";
import {
  CLAUDE_MODEL_KEY_VARIABLES,
  CLAUDE_UUID_PATTERN,
  claudeConfigDirectory,
  type ClaudeHarnessOptions,
  claudeModelFor,
  ClaudeStreamParser,
  type ClaudeStreamState,
  type JsonObject,
  prepareClaudeAuth,
} from "./claude-harness.ts";
import {
  type ClaudeCallUsage,
  claudeCallUsage,
  recordClaudeRun,
} from "./measured-usage.ts";
import type { JobAssignment } from "./types.ts";
import { type MeteredModelKey, meteredModelKey } from "./model-key.ts";
import { CREDENTIAL_FAILURE_PATTERN } from "./claude-credential-failure.ts";

/**
 * One bounded, structured-output Claude Code CLI call: credentials staged into
 * a private config directory, `-p` with a JSON schema, a hard time limit, and
 * a stream that must end in exactly one consistent terminal result. Shared by
 * the coordinator turn and the evaluation judge so both pick the model,
 * credentials and bounds the same way.
 */

/** The harness options one structured call reads. */
export type ClaudeStructuredCallOptions = Pick<
  ClaudeHarnessOptions,
  | "authSourceDir"
  | "accountHomeFor"
  | "loginRenewer"
  | "claudeExecutable"
  | "model"
  | "stateDir"
  | "eventRecorder"
  | "readModelKey"
  | "onSignInExpired"
>;

export type ClaudeStructuredCallRequest = Readonly<{
  /** Directory the CLI runs in; the caller owns what it contains. */
  cwd: string;
  prompt: string;
  /** JSON schema the CLI enforces on the structured answer. */
  jsonSchema: unknown;
  /** Comma-separated tool names, or "" for no tools at all. */
  tools: string;
  effort: string;
  model?: string;
  timeLimitMs: number;
  /** Extra fixed child environment entries (for example an output-token cap). */
  environment?: Readonly<Record<string, string>>;
  signal: AbortSignal;
  output?: NativeOutputSink;
  resumeSessionId?: string;
}>;

function validSessionId(sessionId: string | undefined): string | undefined {
  return sessionId !== undefined && CLAUDE_UUID_PATTERN.test(sessionId)
    ? sessionId
    : undefined;
}

export type ClaudeStructuredCallResult =
  | Readonly<{ kind: "credential_unavailable" }>
  | Readonly<{ kind: "canceled" }>
  | Readonly<{ kind: "timeout" }>
  | Readonly<{
    kind: "exit_nonzero";
    code: number;
    sessionId?: string | undefined;
  }>
  | Readonly<{ kind: "usage_limited" }>
  | Readonly<{ kind: "invalid_stream"; sessionId?: string | undefined }>
  | Readonly<{ kind: "credential_rejected"; sessionId: string }>
  | Readonly<{ kind: "failure_result"; sessionId: string }>
  | Readonly<{
    kind: "answered";
    /** The structured answer, or undefined when the result held none. */
    structured: unknown;
    record: JsonObject;
    state: ClaudeStreamState;
    sessionId: string;
    claudeCodeVersion: string;
    model: string | undefined;
    usage: ClaudeCallUsage;
  }>;

/**
 * Escapes angle brackets so a JSON data block can never contain a forged
 * closing delimiter. The result stays valid JSON.
 */
export function dataBlockJson(value: unknown): string {
  return JSON.stringify(value, null, 2)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e");
}

function singleJsonObject(text: string): unknown {
  let body = text.trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/.exec(body);
  if (fenced) body = fenced[1]!.trim();
  if (!body.startsWith("{")) return undefined;
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

/** The structured answer of a terminal result record. */
export function structuredOutput(record: JsonObject): unknown {
  const structured = record.structured_output;
  if (structured !== undefined && structured !== null) return structured;
  return typeof record.result === "string"
    ? singleJsonObject(record.result)
    : undefined;
}

/** Runs one structured call and classifies how it ended. */
export async function runClaudeStructuredCall(
  assignment: JobAssignment,
  options: ClaudeStructuredCallOptions,
  request: ClaudeStructuredCallRequest,
): Promise<ClaudeStructuredCallResult> {
  const config = await claudeConfigDirectory(options, assignment);
  try {
    let metered: MeteredModelKey | null;
    try {
      metered = await meteredModelKey(
        assignment,
        options.readModelKey,
        CLAUDE_MODEL_KEY_VARIABLES,
      );
      if (metered === null) {
        const source = (await options.accountHomeFor?.(assignment)) ??
          options.authSourceDir;
        if (!source) {
          throw new Error("CLAUDE_HARNESS_AUTH_UNAVAILABLE");
        }
        await prepareClaudeAuth(source, config.path, {
          timeLimitMs: request.timeLimitMs,
          signal: request.signal,
          renewer: options.loginRenewer,
          onRefused: options.onSignInExpired,
        });
      }
    } catch {
      return {
        kind: request.signal.aborted ? "canceled" : "credential_unavailable",
      };
    }
    const model = request.model ?? claudeModelFor(assignment, options.model);
    const parser = new ClaudeStreamParser(options.eventRecorder);
    const args = [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--restricted",
      "--strict-mcp-config",
      "--tools",
      request.tools,
      ...(request.tools === "" ? [] : ["--allowedTools", request.tools]),
      "--permission-prompts",
      "none",
      "--json-schema",
      JSON.stringify(request.jsonSchema),
      ...(model === undefined ? [] : ["--model", model]),
      "--effort",
      request.effort,
      ...(request.resumeSessionId === undefined
        ? []
        : ["--resume", request.resumeSessionId]),
    ];
    const run = await runBoundedHarness({
      executable: options.claudeExecutable ?? "claude",
      cwd: request.cwd,
      prompt: request.prompt,
      timeLimitMs: request.timeLimitMs,
      signal: request.signal,
      output: request.output,
      environment: {
        ...request.environment,
        ...metered?.environment,
        HOME: config.home,
        CLAUDE_CONFIG_DIR: config.path,
      },
      onOutput: (channel, chunk) => {
        if (channel === "stdout") parser.feed(chunk);
      },
      args,
    });
    parser.finish();
    recordClaudeRun(parser.state, model);
    if (request.signal.aborted) return { kind: "canceled" };
    if (run.timedOut) return { kind: "timeout" };
    if (
      parser.state.quota !== undefined && parser.state.terminal !== "success"
    ) return { kind: "usage_limited" };
    if (run.code !== 0) {
      const failureText = parser.state.resultRecord?.result;
      if (
        parser.state.terminal !== "success" &&
        typeof failureText === "string" &&
        CREDENTIAL_FAILURE_PATTERN.test(failureText) &&
        validSessionId(parser.state.sessionId) !== undefined
      ) {
        options.onSignInExpired?.();
        return {
          kind: "credential_rejected",
          sessionId: validSessionId(parser.state.sessionId) as string,
        };
      }
      return {
        kind: "exit_nonzero",
        code: run.code,
        sessionId: validSessionId(parser.state.sessionId),
      };
    }
    const state = parser.state;
    const record = state.resultRecord;
    const sessionId = state.sessionId;
    if (
      state.malformed || state.truncated || state.contradictory ||
      !state.initialized || state.terminalRecords !== 1 || !record ||
      !state.claudeCodeVersion || !sessionId ||
      !CLAUDE_UUID_PATTERN.test(sessionId)
    ) {
      return { kind: "invalid_stream", sessionId: validSessionId(sessionId) };
    }
    if (state.terminal !== "success") {
      const text = typeof record.result === "string" ? record.result : "";
      if (!CREDENTIAL_FAILURE_PATTERN.test(text)) {
        return { kind: "failure_result", sessionId };
      }
      options.onSignInExpired?.();
      return { kind: "credential_rejected", sessionId };
    }
    return {
      kind: "answered",
      structured: structuredOutput(record),
      record,
      state,
      sessionId,
      claudeCodeVersion: state.claudeCodeVersion,
      model: state.model ?? model,
      usage: claudeCallUsage(record, state.totalCostUsd),
    };
  } finally {
    await rm(config.root, { recursive: true }).catch(() => undefined);
  }
}
