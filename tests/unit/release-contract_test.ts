import { test } from "node:test";
import { assertEquals, assertStrictEquals } from "../helpers/assert.ts";
import {
  BLOCKED_RESUME_CODES,
  FAILURE_EVENT_KINDS,
  MOVE_EVENT_KINDS,
  UPDATE_EVENT_KINDS,
  UPDATE_FLAGS,
  UPDATE_REFUSAL_EXIT_CODES,
} from "../../scripts/deploy/release-contract.mjs";
import { updateStateMovement } from "../../apps/server/src/platform/update-checkpoint.ts";
import {
  FAILURE_KINDS,
  MOVE_KINDS,
  UpdateEventKind,
} from "../../apps/server/src/platform/update-history.ts";
import {
  parseUpdateArgs,
  UPDATE_REFUSAL_EXIT_CODES as SERVER_REFUSAL_EXIT_CODES,
} from "../../apps/server/src/platform/update-task.ts";

const quiet = {
  runs: [],
  questionIds: [],
  approvalIds: [],
  uncertainEffectIds: [],
};

test("the server's update history kinds are the release contract's", () => {
  assertStrictEquals(UpdateEventKind, UPDATE_EVENT_KINDS);
  assertEquals(MOVE_KINDS, MOVE_EVENT_KINDS);
  assertEquals(FAILURE_KINDS, FAILURE_EVENT_KINDS);
});

test("the server's refusal exit codes are the release contract's", () => {
  assertEquals(SERVER_REFUSAL_EXIT_CODES, UPDATE_REFUSAL_EXIT_CODES);
  assertEquals(SERVER_REFUSAL_EXIT_CODES.UPDATE_STATE_MOVED, 77);
});

test("the server's update flags are the release contract's", () => {
  assertEquals(parseUpdateArgs(["pause", UPDATE_FLAGS.Rollback]), {
    name: "pause",
    rollback: true,
  });
  assertEquals(parseUpdateArgs(["resume", UPDATE_FLAGS.AcceptMoved]), {
    name: "resume",
    acceptMoved: true,
  });
});

test("a blocked resume names the release contract's code", () => {
  assertEquals(
    updateStateMovement(quiet, { ...quiet, questionIds: ["q"] }),
    BLOCKED_RESUME_CODES.UPDATE_STATE_MOVED,
  );
  assertEquals(
    updateStateMovement(quiet, { ...quiet, uncertainEffectIds: ["e"] }),
    BLOCKED_RESUME_CODES.UPDATE_EFFECT_UNCERTAIN,
  );
});
