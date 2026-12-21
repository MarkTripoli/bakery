import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  answererFallbackNotice,
  type AnsweringCandidate,
  canAnswerLiveTurn,
  failureMovesToNextAgent,
  COORDINATOR_HARNESS_UNSUPPORTED_MESSAGE,
  LIVE_COORDINATOR_HARNESSES,
  pickAnsweringAgent,
} from "../../apps/server/src/modules/conversation/coordinator-harness.ts";

const codex: AnsweringCandidate = {
  agentId: "codex-agent",
  versionId: "codex-v1",
  name: "Codex agent",
  answers: false,
  preferred: true,
};
const claude: AnsweringCandidate = {
  agentId: "claude-agent",
  versionId: "claude-v1",
  name: "Claude Code",
  answers: true,
  preferred: false,
};
const spare: AnsweringCandidate = {
  agentId: "spare-agent",
  versionId: "spare-v1",
  name: "Spare Claude",
  answers: true,
  preferred: false,
};

test("only harnesses that can answer a live turn are listed", () => {
  assertEquals([...LIVE_COORDINATOR_HARNESSES], ["claude_code"]);
  assert(canAnswerLiveTurn("claude_code"));
  assert(!canAnswerLiveTurn("codex"));
});

test("a refused turn says what to do, never asks to switch and names no harness code", () => {
  assertEquals(
    COORDINATOR_HARNESS_UNSUPPORTED_MESSAGE,
    "None of your agents can answer chat. Add a Claude Code agent to answer",
  );
  assert(!COORDINATOR_HARNESS_UNSUPPORTED_MESSAGE.includes("Change below"));
  assert(
    !COORDINATOR_HARNESS_UNSUPPORTED_MESSAGE.includes("claude_code harness"),
  );
});

test("a chosen Codex agent falls back to the next agent that can answer and names both", () => {
  assertEquals(pickAnsweringAgent([codex, claude, spare]), {
    agentId: "claude-agent",
    versionId: "claude-v1",
    name: "Claude Code",
    insteadOf: "Codex agent",
  });
  assertEquals(
    answererFallbackNotice("Codex agent", "Claude Code"),
    "Codex agent can't answer here, so Claude Code answered.",
  );
});

test("a chosen agent that can answer answers with no fallback line", () => {
  assertEquals(
    pickAnsweringAgent([{ ...claude, preferred: true }, spare])?.insteadOf,
    null,
  );
});

test("an agent nobody chose gives no fallback line when another answers", () => {
  assertEquals(
    pickAnsweringAgent([{ ...codex, preferred: false }, claude])?.insteadOf,
    null,
  );
});

test("an agent that already failed this turn is skipped for the next one", () => {
  assertEquals(
    pickAnsweringAgent([codex, claude, spare], ["claude-agent"])?.agentId,
    "spare-agent",
  );
});

test("usage, rate-limit, credential, harness and billing failures move the turn to the next agent", () => {
  for (
    const code of [
      "coordinator_usage_limited",
      "coordinator_credential_unavailable",
      "coordinator_harness_unsupported",
      "coordinator_billing_unsupported",
    ]
  ) assert(failureMovesToNextAgent(code), code);
  for (
    const code of [
      "coordinator_timeout",
      "coordinator_output_invalid",
      "coordinator_aborted",
      "coordinator_worker_busy",
    ]
  ) assert(!failureMovesToNextAgent(code), code);
});

test("no agent answers when none can answer chat", () => {
  assertEquals(pickAnsweringAgent([codex]), null);
  assertEquals(pickAnsweringAgent([]), null);
  assertEquals(pickAnsweringAgent([codex, claude], ["claude-agent"]), null);
});
