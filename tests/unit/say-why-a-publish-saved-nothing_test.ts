import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { publishRefusal } from "../../apps/server/src/modules/work/artifact-publish-step.ts";
import { publishRefusal as shownRefusal } from "../../apps/web/src/pages/task-timeline.ts";
import { PUBLISH_REFUSAL_CODES } from "../../packages/contracts/src/publish-refusals.ts";
import { approverStanding } from "../../apps/server/src/modules/work/task-targets.ts";

test("a publish that saved nothing says why, with its own code for each reason (#442)", () => {
  assertEquals(publishRefusal("not_approved_by_person", null), {
    code: "PUBLISH_NOT_APPROVED_BY_PERSON",
    message:
      "Nothing was published: this run wasn't approved by a person. Start a new run, and have someone who can save documents approve it.",
  });
  assertEquals(publishRefusal("approver_inactive", "Dana Reed"), {
    code: "PUBLISH_APPROVER_INACTIVE",
    message:
      "Nothing was published: Dana Reed no longer has access. Start a new run, and have someone who can save documents approve it.",
  });
  assertEquals(publishRefusal("approver_cannot_see_task", "Dana Reed"), {
    code: "PUBLISH_APPROVER_CANNOT_SEE_TASK",
    message:
      "Nothing was published: Dana Reed can no longer see this task. Start a new run, and have someone who can save documents approve it.",
  });
  assertEquals(publishRefusal("approver_cannot_save", "Dana Reed"), {
    code: "ARTIFACT_PUBLISH_APPROVER_CANNOT_SAVE",
    message:
      "Nothing was published: Dana Reed's role can't save documents. Ask an administrator to let that role save documents, then start a new run.",
  });
});

test("an approver with no name is called the approver in every line that names one (#442)", () => {
  assertEquals(
    publishRefusal("approver_inactive", null).message,
    "Nothing was published: the approver no longer has access. Start a new run, and have someone who can save documents approve it.",
  );
  assertEquals(
    publishRefusal("approver_cannot_see_task", null).message,
    "Nothing was published: the approver can no longer see this task. Start a new run, and have someone who can save documents approve it.",
  );
  assertEquals(
    publishRefusal("approver_cannot_save", null).message,
    "Nothing was published: the approver's role can't save documents. Ask an administrator to let that role save documents, then start a new run.",
  );
});

test("an approver who was deactivated or removed no longer stands as an approver (#442)", () => {
  assertEquals(approverStanding({ enabled: true, status: "active" }), "active");
  assertEquals(
    approverStanding({ enabled: true, status: "inactive" }),
    "inactive",
  );
  assertEquals(approverStanding({ enabled: true, status: null }), "inactive");
  assertEquals(
    approverStanding({ enabled: false, status: "active" }),
    "inactive",
  );
});

test("every reason a publish saved nothing has a contract code the task page shows (#442)", () => {
  const reasons = [
    "not_approved_by_person",
    "approver_inactive",
    "approver_cannot_see_task",
    "approver_cannot_save",
  ] as const;
  const refusals = reasons.map((reason) => publishRefusal(reason, "Dana Reed"));
  assertEquals(
    refusals.map((refusal) => refusal.code).sort(),
    [...PUBLISH_REFUSAL_CODES].sort(),
  );
  for (const refusal of refusals) {
    assertEquals(shownRefusal({ error: refusal }), refusal.message);
  }
  assertEquals(
    shownRefusal({ error: { code: "TOOL_CALL_FAILED", message: "No." } }),
    undefined,
  );
});
