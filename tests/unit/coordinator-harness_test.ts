import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  canAnswerLiveTurn,
  COORDINATOR_HARNESS_UNSUPPORTED_MESSAGE,
  LIVE_COORDINATOR_HARNESSES,
} from "../../apps/server/src/modules/conversation/coordinator-harness.ts";

test("only harnesses that can answer a live turn are listed", () => {
  assertEquals([...LIVE_COORDINATOR_HARNESSES], ["claude_code"]);
  assert(canAnswerLiveTurn("claude_code"));
  assert(!canAnswerLiveTurn("codex"));
});

test("a refused turn says what to do and names no harness code", () => {
  assertEquals(
    COORDINATOR_HARNESS_UNSUPPORTED_MESSAGE,
    "Switch this chat to Claude Code with Change below",
  );
  assert(
    !COORDINATOR_HARNESS_UNSUPPORTED_MESSAGE.includes("claude_code harness"),
  );
});
