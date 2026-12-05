import { assertEquals } from "@std/assert";
import {
  publishRowKey,
  publishStepId,
  targetChoice,
} from "../../apps/web/src/pages/task-targets/choice.ts";

const base = "00000000-0000-4000-8000-000000000001";
const moved = "00000000-0000-4000-8000-000000000002";
const file = "00000000-0000-4000-8000-000000000003";
const copy = "00000000-0000-4000-8000-000000000004";

const target = {
  fileId: file,
  fileName: "report.md",
  fileState: "present" as const,
  baseVersionId: base,
  baseRevision: 2,
  currentVersionId: base,
  currentRevision: 2,
  state: "awaiting_result" as const,
  resultVersionId: null,
  savedFileId: null,
  savedFileName: null,
  savedVersionId: null,
  savedRevision: null,
  maySave: true,
};
const changed = { ...target, currentVersionId: moved, currentRevision: 3 };

Deno.test("an unchanged file asks nothing before approval", () => {
  assertEquals(targetChoice(null), { kind: "quiet" });
  assertEquals(targetChoice(target), { kind: "quiet" });
  assertEquals(targetChoice({ ...changed, fileState: "trashed" }), {
    kind: "quiet",
  });
});

Deno.test("a file that moved warns before approval", () => {
  assertEquals(targetChoice(changed), {
    kind: "movedBeforeApproval",
    name: "report.md",
    base: 2,
    current: 3,
  });
});

Deno.test("an approved result waits for a choice and says whether the file moved", () => {
  assertEquals(targetChoice({ ...changed, state: "needs_choice" }), {
    kind: "choose",
    name: "report.md",
    base: 2,
    current: 3,
    currentVersionId: moved,
    moved: true,
  });
  assertEquals(targetChoice({ ...target, state: "needs_choice" }), {
    kind: "choose",
    name: "report.md",
    base: 2,
    current: 2,
    currentVersionId: base,
    moved: false,
  });
});

Deno.test("a trashed or deleted file offers no save", () => {
  assertEquals(
    targetChoice({ ...target, state: "needs_choice", fileState: "trashed" }),
    { kind: "trashed", name: "report.md" },
  );
  assertEquals(
    targetChoice({
      ...target,
      state: "needs_choice",
      fileState: "removed",
      fileName: null,
      currentVersionId: null,
      currentRevision: null,
    }),
    { kind: "removed" },
  );
});

Deno.test("a file the approver can no longer open offers no save and is not called deleted", () => {
  const hidden = {
    ...target,
    fileState: "hidden" as const,
    fileName: null,
    currentVersionId: null,
    currentRevision: null,
    baseRevision: null,
  };
  assertEquals(targetChoice(hidden), { kind: "quiet" });
  assertEquals(targetChoice({ ...hidden, state: "needs_choice" }), {
    kind: "unseen",
  });
  assertEquals(
    publishStepId(
      { ...hidden, state: "needs_choice", resultVersionId: copy },
      [{ id: "publish", output: { artifact: { versionId: copy } } }],
    ),
    "publish",
  );
});

Deno.test("the step that published the result is the one that waits", () => {
  const waiting = {
    ...changed,
    state: "needs_choice" as const,
    resultVersionId: copy,
  };
  const steps = [
    { id: "draft", output: { outputs: {} } },
    { id: "publish", output: { artifact: { versionId: copy } } },
    { id: "after", output: null },
  ];
  assertEquals(publishStepId(waiting, steps), "publish");
  assertEquals(publishStepId({ ...waiting, state: "saved" }, steps), null);
  assertEquals(
    publishStepId({ ...waiting, fileState: "removed" }, steps),
    "publish",
  );
  assertEquals(publishStepId(null, steps), null);
});

Deno.test("the publish step says whether a choice is still possible", () => {
  const waiting = targetChoice({ ...changed, state: "needs_choice" });
  assertEquals(publishRowKey(waiting, false), "tasks.target.stepRow");
  assertEquals(publishRowKey(waiting, true), "tasks.target.stepRowUnsaved");
  for (const fileState of ["trashed", "removed", "hidden"] as const) {
    const lost = targetChoice({
      ...changed,
      state: "needs_choice",
      fileState,
    });
    assertEquals(publishRowKey(lost, false), "tasks.target.stepRowUnsaved");
  }
});

Deno.test("a saved result names the version or the new file", () => {
  const saved = { ...target, state: "saved" as const, savedVersionId: moved };
  assertEquals(
    targetChoice({
      ...saved,
      savedFileId: file,
      savedFileName: "report.md",
      savedRevision: 3,
    }),
    { kind: "savedVersion", name: "report.md", number: 3, versionId: moved },
  );
  assertEquals(
    targetChoice({
      ...saved,
      savedFileId: copy,
      savedFileName: "report (from Tighten).md",
      savedRevision: 1,
    }),
    { kind: "savedFile", name: "report (from Tighten).md", versionId: moved },
  );
  assertEquals(targetChoice({ ...saved, savedVersionId: null }), {
    kind: "savedUnseen",
  });
});

Deno.test("a person who may only view the file is not offered the save choices (#446)", () => {
  const waiting = { ...changed, state: "needs_choice" as const };
  assertEquals(targetChoice({ ...waiting, maySave: false }), {
    kind: "readOnly",
    name: "report.md",
  });
  assertEquals(
    publishRowKey(targetChoice({ ...waiting, maySave: false }), false),
    "tasks.target.stepRowUnsaved",
  );
  assertEquals(targetChoice(waiting).kind, "choose");
});
