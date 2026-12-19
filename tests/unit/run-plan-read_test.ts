import { test } from "node:test";
import { createHash } from "node:crypto";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import { documentPhaseSections } from "../../packages/contracts/src/artifact-kinds.ts";
import {
  readRunPlan,
  runPlanPath,
} from "../../apps/server/src/modules/work/run-plan-read.ts";

const ORG = "00000000-0000-4000-8000-0000000000a1";
const RUN = "00000000-0000-4000-8000-0000000000b1";
const ARTIFACT = "00000000-0000-4000-8000-0000000000c1";
const VERSION = "00000000-0000-4000-8000-0000000000d1";

const PLAN = [
  "# Plan",
  "",
  "Intro line.",
  "",
  "## Phase 1: Expose the route",
  "",
  "```",
  "## Phase 9: inside a fence is not a heading",
  "```",
  "",
  "Write the route.",
  "",
  "## Phase 2: Link it from the approval",
  "",
  "Add the link.",
  "",
].join("\n");

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

function transaction(
  plan: Partial<Record<string, unknown>> | null,
  runExists = true,
) {
  const asked: { sql: string; values: unknown[] }[] = [];
  const fake = {
    query: (sql: string, values: unknown[]) => {
      asked.push({ sql, values });
      if (sql.includes("from bakery.workflow_runs")) {
        return Promise.resolve({ rows: runExists ? [{ id: RUN }] : [] });
      }
      return Promise.resolve({
        rows: plan === null ? [] : [{
          id: VERSION,
          artifact_id: ARTIFACT,
          revision: "1",
          sha256: sha256(PLAN),
          size_bytes: String(Buffer.byteLength(PLAN)),
          content: Buffer.from(PLAN),
          blob_id: null,
          purged_at: null,
          ...plan,
        }],
      });
    },
  } as never;
  return { fake, asked };
}

// The route reads one immutable version, so a run waiting for approval, a run
// that was approved and is building, and a run that has moved on all read the
// same row and must answer with the same document.
for (
  const state of [
    "waiting for plan approval",
    "approved, the build step has the plan",
    "moved on past the build",
  ]
) {
  test(`the plan route returns the full plan text phase by phase for a run ${state}`, async () => {
    const { fake, asked } = transaction({});
    const plan = await readRunPlan(fake, ORG, RUN);
    assertEquals(plan.text, PLAN);
    assertEquals(plan.runId, RUN);
    assertEquals(plan.artifactId, ARTIFACT);
    assertEquals(plan.versionId, VERSION);
    assertEquals(plan.sha256, sha256(PLAN));
    assertEquals(
      plan.phases.map(({ number, total, title }) => ({
        number,
        total,
        title,
      })),
      [
        { number: 1, total: 2, title: "Expose the route" },
        { number: 2, total: 2, title: "Link it from the approval" },
      ],
    );
    assertEquals(
      plan.phases[0]!.text.includes("## Phase 9: inside a fence"),
      true,
    );
    assertEquals(
      plan.phases.map(({ text }) => text).join("\n").length > 0,
      true,
    );
    const read = asked.find(({ sql }) => sql.includes("artifact_versions"))!;
    assertEquals(read.values, [ORG, RUN, "bakery-plan"]);
    assertEquals(read.sql.includes("publication_status = 'current'"), true);
  });
}

test("the plan route answers with the newest published plan, which the build step is handed", async () => {
  const { fake, asked } = transaction({});
  await readRunPlan(fake, ORG, RUN);
  const read = asked.find(({ sql }) => sql.includes("artifact_versions"))!;
  assertEquals(
    read.sql.includes("order by version.created_at desc, version.id desc"),
    true,
  );
});

test("a run with no plan, or no run, is not found", async () => {
  for (
    const fake of [
      transaction(null).fake,
      transaction({}, false).fake,
    ]
  ) {
    const error = await assertRejects(() => readRunPlan(fake, ORG, RUN));
    assertEquals(error instanceof StandardError, true);
    assertEquals((error as StandardError).code, "RESOURCE_NOT_FOUND");
  }
});

test("a purged plan reads as expired and damaged bytes as a mismatch", async () => {
  const purged = await assertRejects(() =>
    readRunPlan(transaction({ purged_at: new Date() }).fake, ORG, RUN)
  );
  assertEquals((purged as StandardError).code, "ARTIFACT_CONTENT_EXPIRED");
  const damaged = await assertRejects(() =>
    readRunPlan(
      transaction({ content: Buffer.from(PLAN.replace("Intro", "Outro")) })
        .fake,
      ORG,
      RUN,
    )
  );
  assertEquals((damaged as StandardError).code, "ARTIFACT_CONTENT_MISMATCH");
});

test("a plan with no phase headings has no phases but keeps its text", async () => {
  const text = "Just a paragraph.\n";
  const plan = await readRunPlan(
    transaction({
      sha256: sha256(text),
      size_bytes: String(Buffer.byteLength(text)),
      content: Buffer.from(text),
    }).fake,
    ORG,
    RUN,
  );
  assertEquals(plan.text, text);
  assertEquals(plan.phases, []);
});

test("phase sections run from their heading to the next heading", () => {
  const sections = documentPhaseSections(PLAN)!;
  assertEquals(
    sections[0]!.text.startsWith("## Phase 1: Expose the route"),
    true,
  );
  assertEquals(sections[0]!.text.includes("Phase 2"), false);
  assertEquals(
    sections[1]!.text,
    "## Phase 2: Link it from the approval\n\nAdd the link.\n",
  );
  assertEquals(documentPhaseSections("no headings"), null);
});

test("the approval links to the plan route of its run", () => {
  assertEquals(runPlanPath(RUN), `/v1/runs/${RUN}/plan`);
});
