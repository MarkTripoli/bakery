import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  briefInstructions,
  implementCommitMessage,
  repairCommitMessage,
} from "../../apps/worker/src/commit-message.ts";
import { isSemanticCommitSubject } from "../../scripts/ci/validate-semantic.ts";

const TRAILER = "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>";
const PLAN = "71446892-ba14-491a-987b-b2cb829055fb";

const BRIEF = [
  "Task: Fix #2293: commit message from the brief",
  "",
  "fix(web): keep the brief subject on the commit",
  "",
  `Commit with a Conventional Commits subject, trailer "${TRAILER}".`,
].join("\n");

const REPAIR = {
  findings: [{
    blocking: true,
    detail: "The merge diagnostic dropped the git version. Restore it.",
  }],
  failedChecks: [{ checkId: "unit" }],
};

for (const harness of ["claude", "codex", "pi"]) {
  test(`the ${harness} harness implement commit keeps the brief subject and trailer`, () => {
    const input = { instructions: BRIEF };
    assertEquals(
      implementCommitMessage(PLAN, briefInstructions(input)),
      `fix(web): keep the brief subject on the commit\n\n${TRAILER}`,
    );
  });

  test(`the ${harness} harness repair commit names the fix and keeps the trailer`, () => {
    const input = { instructions: BRIEF };
    assertEquals(
      repairCommitMessage(REPAIR, briefInstructions(input)),
      `fix: the merge diagnostic dropped the git version\n\n${TRAILER}`,
    );
  });
}

test("an implement commit without an explicit subject is built from the task title", () => {
  const message = implementCommitMessage(
    PLAN,
    "Task: Fix #2293: commit message from the brief, round 3",
  );
  assertEquals(message, "fix: commit message from the brief, round 3");
});

test("an implement commit with no brief falls back to a valid subject", () => {
  const message = implementCommitMessage(PLAN, undefined);
  assert(isSemanticCommitSubject(message));
});

test("a long subject is cut to at most 72 characters", () => {
  const message = implementCommitMessage(
    PLAN,
    `Task: ${"describe a very long change ".repeat(6)}`,
  );
  const subject = message.split("\n", 1)[0];
  assert(subject.length <= 72);
  assert(isSemanticCommitSubject(subject));
});

test("a standalone Fixes line in the description is not a trailer", () => {
  const instructions = [
    "Task: Fix the cache",
    "",
    "Fixes: #2293",
    "Signed-off-by: Someone <someone@example.com>",
    "",
    "Description of the change.",
  ].join("\n");
  assertEquals(
    implementCommitMessage(PLAN, instructions),
    "fix: the cache",
  );
});

test("a trailer line the brief asks for is kept", () => {
  const instructions = [
    "Task: Fix the cache",
    "Trailer: Reviewed-by: Someone <someone@example.com>",
  ].join("\n");
  assertEquals(
    implementCommitMessage(PLAN, instructions),
    "fix: the cache\n\nReviewed-by: Someone <someone@example.com>",
  );
});

test("a repair with only a failed check names the check, not the revision", () => {
  assertEquals(
    repairCommitMessage({ findings: [], failedChecks: [{ checkId: "lint" }] }),
    "fix: make the lint check pass",
  );
});
