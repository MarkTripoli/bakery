import assert from "node:assert/strict";
import { test } from "node:test";
import * as contract from "./release-contract.mjs";
import {
  ACCEPT_MOVED,
  BLOCKED_RESUMES,
  refusalFor,
  ROLLBACK_PAUSE,
} from "./release.mjs";

test("the release contract pins every value the launcher and server share", () => {
  assert.deepEqual(contract.UPDATE_EVENT_KINDS, {
    Installed: "installed",
    Updated: "updated",
    RolledBack: "rolled_back",
    WentBack: "went_back",
    Refused: "refused",
    DecidedGoBack: "decided_go_back",
    DecidedStay: "decided_stay",
    Interrupted: "interrupted",
  });
  assert.deepEqual(contract.MOVE_EVENT_KINDS, [
    "installed",
    "updated",
    "rolled_back",
  ]);
  assert.deepEqual(contract.FAILURE_EVENT_KINDS, [
    "went_back",
    "decided_go_back",
    "decided_stay",
    "interrupted",
  ]);
  assert.deepEqual(contract.DECISION_EVENT_KINDS, [
    "decided_go_back",
    "decided_stay",
  ]);
  assert.deepEqual(contract.UPDATE_REFUSAL_EXIT_CODES, {
    DRAIN_TIMEOUT: 74,
    INSTALLATION_RESTORING: 75,
    MAINTENANCE_HELD: 76,
    UPDATE_STATE_MOVED: 77,
    UPDATE_EFFECT_UNCERTAIN: 78,
  });
  assert.deepEqual(Object.keys(contract.PAUSE_REFUSAL_CODES), [
    "DRAIN_TIMEOUT",
    "INSTALLATION_RESTORING",
    "MAINTENANCE_HELD",
  ]);
  assert.deepEqual(Object.keys(contract.BLOCKED_RESUME_CODES), [
    "UPDATE_STATE_MOVED",
    "UPDATE_EFFECT_UNCERTAIN",
  ]);
  assert.deepEqual(contract.UPDATE_FLAGS, {
    AcceptMoved: "--accept-moved",
    Rollback: "--rollback",
  });
  assert.deepEqual(Object.values(contract.JOURNAL_PHASES), [
    "preparing",
    "migrating",
    "switching",
    "enrollment",
    "background",
    "committed",
  ]);
});

test("each refusal name map names exactly the codes its exit-code map numbers", () => {
  for (
    const [names, exits] of [
      [contract.PAUSE_REFUSAL_CODES, contract.PAUSE_REFUSAL_EXIT_CODES],
      [contract.BLOCKED_RESUME_CODES, contract.RESUME_REFUSAL_EXIT_CODES],
    ]
  ) {
    assert.deepEqual(Object.keys(names).sort(), Object.keys(exits).sort());
    for (const [key, value] of Object.entries(names)) {
      assert.equal(value, key);
    }
  }
});

test("every export of the release contract is frozen", () => {
  for (const value of Object.values(contract)) {
    assert.equal(Object.isFrozen(value), true);
  }
});

test("the launcher reads refusals and flags from the release contract", () => {
  for (
    const [code, exit] of Object.entries(contract.PAUSE_REFUSAL_EXIT_CODES)
  ) {
    assert.equal(refusalFor("pause", exit), code);
    assert.equal(refusalFor("resume", exit), undefined);
  }
  for (
    const [code, exit] of Object.entries(contract.RESUME_REFUSAL_EXIT_CODES)
  ) {
    assert.equal(refusalFor("resume", exit), code);
    assert.equal(refusalFor("pause", exit), undefined);
  }
  assert.deepEqual(
    [...BLOCKED_RESUMES],
    Object.values(contract.BLOCKED_RESUME_CODES),
  );
  assert.equal(ACCEPT_MOVED, contract.UPDATE_FLAGS.AcceptMoved);
  assert.equal(ROLLBACK_PAUSE, contract.UPDATE_FLAGS.Rollback);
});
