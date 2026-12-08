import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { publishesAfterApproval } from "../../apps/server/src/modules/work/task-targets.ts";
import { CONTENT_FACTORY_DEFINITION } from "../../packages/contracts/src/content-factory-template.ts";
import { compileWorkflowDocumentDetailed } from "../../packages/contracts/src/workflow-compiler/compile.ts";
import { defaultWorkflowCompilerCatalog } from "../../packages/contracts/src/workflow-compiler/default-catalog.ts";

type Step = Readonly<Record<string, unknown>>;

const [brief, draft, review, revise, approve, publish] =
  CONTENT_FACTORY_DEFINITION
    .steps as readonly Step[];

const redraft: Step = {
  ...draft,
  id: "redraft",
  needs: ["approve"],
  outputs: [{ name: "redraft", kind: "redraft" }],
};

const publishAfter = (needs: string, artifact?: string): Step => ({
  ...publish,
  needs: [needs],
  ...(artifact === undefined ? {} : { with: { artifact } }),
});

async function offers(...steps: readonly (Step | undefined)[]) {
  const { result } = await compileWorkflowDocumentDetailed(
    { ...CONTENT_FACTORY_DEFINITION, steps },
    { catalog: defaultWorkflowCompilerCatalog() },
  );
  assert(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics));
  return publishesAfterApproval(result.document);
}

test("a target takes the result an approval that always runs came after (#446)", async () => {
  assertEquals(
    await offers(brief, draft, review, revise, approve, publish),
    true,
  );
  assertEquals(
    await offers(
      brief,
      draft,
      review,
      revise,
      {
        id: "gate",
        needs: ["revise"],
        steps: [{ ...approve, needs: [] }],
      },
      publishAfter("gate"),
    ),
    true,
  );
});

test("a result written after the approval is not offered to a target (#446)", async () => {
  assertEquals(
    await offers(
      brief,
      draft,
      review,
      revise,
      approve,
      redraft,
      publishAfter("redraft", "$step.redraft.outputs.redraft"),
    ),
    false,
  );
});

test("an approval that can be skipped covers nothing for a target (#446)", async () => {
  assertEquals(
    await offers(
      brief,
      draft,
      review,
      revise,
      {
        id: "gate",
        needs: ["revise"],
        branch: {
          when: '$input.brief.title == "plan"',
          then: [{ ...approve, needs: [] }],
          else: [],
        },
      },
      publishAfter("gate"),
    ),
    false,
  );
  assertEquals(
    await offers(
      brief,
      draft,
      review,
      revise,
      { ...approve, if: '$input.brief.title == "plan"' },
      publish,
    ),
    false,
  );
});

const onlyPlan = { if: '$input.brief.title == "plan"' };

const write = (
  id: string,
  needs: readonly string[],
  extra: Step = {},
): Step => ({
  id,
  needs,
  uses: "task.brief",
  with: { brief: "$input.brief" },
  ...extra,
});

const ask = (id: string, needs: readonly string[]): Step => ({
  ...approve,
  id,
  needs,
});

test("an approval that needs a step that may not run covers nothing for a target (#446)", async () => {
  const start = write("brief", []);
  assertEquals(
    await offers(
      start,
      ask("approve", ["brief"]),
      write("later", ["approve"]),
      write("extra", ["approve"], onlyPlan),
      ask("approve2", ["extra"]),
      publishAfter("later", "$step.later.artifact"),
    ),
    false,
  );
  assertEquals(
    await offers(
      start,
      write("extra", ["brief"], onlyPlan),
      ask("approve", ["extra"]),
      publishAfter("brief", "$step.brief.artifact"),
    ),
    false,
  );
  assertEquals(
    await offers(
      start,
      write("extra", ["brief"], onlyPlan),
      { id: "gate", needs: ["extra"], steps: [ask("approve", [])] },
      publishAfter("brief", "$step.brief.artifact"),
    ),
    false,
  );
  assertEquals(
    await offers(
      start,
      write("extra", ["brief"], onlyPlan),
      write("between", ["extra"]),
      ask("approve", ["between"]),
      publishAfter("brief", "$step.brief.artifact"),
    ),
    false,
  );
  assertEquals(
    await offers(
      start,
      write("extra", ["brief"], onlyPlan),
      ask("approve", ["brief"]),
      publishAfter("approve", "$step.brief.artifact"),
    ),
    true,
  );
});
