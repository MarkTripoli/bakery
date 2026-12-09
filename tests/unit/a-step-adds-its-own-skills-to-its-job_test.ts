import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import type { WorkflowSemanticDocument } from "../../packages/contracts/src/workflow-compiler/schema.ts";
import { stepSkillsOf } from "../../packages/contracts/src/workflow-compiler/step-skills.ts";
import { stepSkillPins } from "../../packages/persistence/src/repository-admission.ts";

const agentSkill = {
  versionId: "0a1b2c3d-0000-8000-8000-000000000001",
  digest: "a".repeat(64),
};
const stepSkill = {
  versionId: "0a1b2c3d-0000-8000-8000-000000000002",
  digest: "b".repeat(64),
};
const taskSkill = {
  versionId: "0a1b2c3d-0000-8000-8000-000000000003",
  digest: "c".repeat(64),
};

test("a step's skills are found by the qualified id of the step, lanes included", () => {
  const document = {
    steps: [
      {
        kind: "action",
        id: "plan",
        action: "rpi.plan",
        skills: [stepSkill.versionId],
      },
      { kind: "action", id: "bare", action: "rpi.plan" },
      {
        kind: "parallel",
        id: "fan",
        lanes: [{
          id: "left",
          steps: [{
            kind: "action",
            id: "build",
            action: "harness.implement",
            skills: [taskSkill.versionId],
          }],
        }],
      },
    ],
  } as unknown as WorkflowSemanticDocument;
  assertEquals(
    [...stepSkillsOf(document)],
    [["plan", [stepSkill.versionId]], ["fan.left.build", [
      taskSkill.versionId,
    ]]],
  );
});

test("a step's pinned skills are added to its agent's, once, on that step only", () => {
  const snapshot = { stepSkills: { plan: [stepSkill, agentSkill] } };
  assertEquals(
    stepSkillPins("rpi.plan", [agentSkill], snapshot, "plan"),
    [agentSkill, stepSkill],
  );
  assertEquals(
    stepSkillPins("rpi.plan", [agentSkill], snapshot, "plan@2"),
    [agentSkill, stepSkill],
  );
  assertEquals(
    stepSkillPins("rpi.plan", [agentSkill], snapshot, "other"),
    [agentSkill],
  );
});

test("a step's skills do not reach an action that runs no model", () => {
  const snapshot = { stepSkills: { plan: [stepSkill] } };
  assertEquals(stepSkillPins("check.run", [], snapshot, "plan"), []);
});

test("a task skill that replaces an agent's skill still wins beside a step skill", () => {
  const snapshot = {
    taskSkills: [{ ...taskSkill, replaces: [agentSkill.versionId] }],
    stepSkills: { plan: [stepSkill] },
  };
  assertEquals(
    stepSkillPins("rpi.plan", [agentSkill], snapshot, "plan"),
    [stepSkill, taskSkill],
  );
});
