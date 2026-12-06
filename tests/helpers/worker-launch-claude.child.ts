import process from "node:process";
import { createClaudeJudgeTransport } from "../../apps/worker/src/bounded-judge.ts";
import { startToolGateway } from "../../apps/worker/src/tool-gateway.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";

const [stateDir, authSourceDir] = process.argv.slice(2);

const gateway = await startToolGateway({
  listTools: () => Promise.resolve([]),
  invokeTool: () => Promise.reject(new Error("NO_TOOLS")),
});
await gateway.close();
console.log("TOOL_GATEWAY_LISTENED");

const judge = createClaudeJudgeTransport({
  stateDir,
  authSourceDir,
  claudeExecutable: "claude",
});
console.log(
  JSON.stringify(
    await judge({
      assignment: { attemptId: "attempt-1" } as unknown as JobAssignment,
      prompt: "score",
      answerSchema: {},
      maxOutputTokens: 16,
      timeLimitMs: 20_000,
      signal: new AbortController().signal,
    }),
  ),
);
