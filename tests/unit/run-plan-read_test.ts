import { test } from "node:test";
import { createHash } from "node:crypto";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import { documentPhaseSections } from "../../packages/contracts/src/artifact-kinds.ts";
import {
  readRunPlan,
  runPlanPath,
} from "../../apps/server/src/modules/work/run-plan-read.ts";

const RUN = "00000000-0000-4000-8000-0000000000b1";
const VERSION = "00000000-0000-4000-8000-0000000000d1";

const PLAN = [
  "# Plan",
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

function transaction(version: Record<string, unknown>) {
  return {
    query: (sql: string) => {
      if (sql.includes("from bakery.workflow_runs")) {
        return Promise.resolve({ rows: [{ id: RUN }] });
      }
      if (sql.includes("from bakery.questions")) {
        return Promise.resolve({ rows: [{ plan_version_id: VERSION }] });
      }
      return Promise.resolve({
        rows: [{
          id: VERSION,
          artifact_id: "00000000-0000-4000-8000-0000000000c1",
          revision: "1",
          sha256: sha256(PLAN),
          size_bytes: String(Buffer.byteLength(PLAN)),
          content: null,
          blob_id: null,
          purged_at: null,
          ...version,
        }],
      });
    },
  } as never;
}

test("a plan stored as a blob is read from the blob store", async () => {
  const reads: unknown[][] = [];
  const plan = await readRunPlan(
    transaction({ blob_id: "00000000-0000-4000-8000-0000000000e1" }),
    "00000000-0000-4000-8000-0000000000a1",
    RUN,
    {
      read: (...args: unknown[]) => {
        reads.push(args);
        return Promise.resolve(new Uint8Array(Buffer.from(PLAN)));
      },
    } as never,
  );
  assertEquals(plan.text, PLAN);
  assertEquals(plan.versionId, VERSION);
  assertEquals(reads, [[
    "00000000-0000-4000-8000-0000000000a1",
    sha256(PLAN),
    Buffer.byteLength(PLAN),
  ]]);
});

test("a plan whose bytes cannot be read is expired, and damaged bytes are a mismatch", async () => {
  const unreadable = await assertRejects(() =>
    readRunPlan(
      transaction({ blob_id: "00000000-0000-4000-8000-0000000000e1" }),
      "00000000-0000-4000-8000-0000000000a1",
      RUN,
    )
  );
  assertEquals((unreadable as StandardError).code, "ARTIFACT_CONTENT_EXPIRED");
  const damaged = await assertRejects(() =>
    readRunPlan(
      transaction({ content: Buffer.from(PLAN.replace("Write", "Wrote")) }),
      "00000000-0000-4000-8000-0000000000a1",
      RUN,
    )
  );
  assertEquals((damaged as StandardError).code, "ARTIFACT_CONTENT_MISMATCH");
});

test("a purged plan reads as expired", async () => {
  const purged = await assertRejects(() =>
    readRunPlan(
      transaction({ content: Buffer.from(PLAN), purged_at: new Date() }),
      "00000000-0000-4000-8000-0000000000a1",
      RUN,
    )
  );
  assertEquals((purged as StandardError).code, "ARTIFACT_CONTENT_EXPIRED");
});

test("a plan with no phase headings has no phases but keeps its text", async () => {
  const text = "Just a paragraph.\n";
  const plan = await readRunPlan(
    transaction({
      sha256: sha256(text),
      size_bytes: String(Buffer.byteLength(text)),
      content: Buffer.from(text),
    }),
    "00000000-0000-4000-8000-0000000000a1",
    RUN,
  );
  assertEquals(plan.text, text);
  assertEquals(plan.phases, []);
});

test("phase sections run from their heading to the next heading and ignore fenced headings", () => {
  const sections = documentPhaseSections(PLAN)!;
  assertEquals(sections.length, 2);
  assertEquals(
    sections[0]!.text.startsWith("## Phase 1: Expose the route"),
    true,
  );
  assertEquals(
    sections[0]!.text.includes("## Phase 9: inside a fence"),
    true,
  );
  assertEquals(sections[0]!.text.includes("Phase 2"), false);
  assertEquals(
    sections[1]!.text,
    "## Phase 2: Link it from the approval\n\nAdd the link.\n",
  );
  assertEquals(documentPhaseSections("no headings"), null);
});

test("the plan route path names the run", () => {
  assertEquals(runPlanPath(RUN), `/v1/runs/${RUN}/plan`);
});
