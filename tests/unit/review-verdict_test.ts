import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { join } from "node:path";
import {
  BUILT_IN_ARTIFACT_KINDS,
  documentVerdict,
  validateArtifactKindDocument,
  withDocumentReadings,
} from "../../packages/contracts/src/artifact-kinds.ts";
import { deliverTemplateDefinition } from "../../packages/contracts/src/deliver-templates.ts";
import { compileWorkflowDocumentDetailed } from "../../packages/contracts/src/workflow-compiler/compile.ts";
import { defaultWorkflowCompilerCatalog } from "../../packages/contracts/src/workflow-compiler/default-catalog.ts";
import { pinWorkflowRuntime } from "../../packages/contracts/src/workflow-interpreter/mod.ts";
import {
  nextPlanStep,
  planRuntimeFromSnapshot,
  type PlanStepRow,
  recordsFromRows,
} from "../../apps/server/src/modules/workflow-adapter/plan-state.ts";
import {
  ticketProgressLabelOfCode,
  ticketProgressPhase,
} from "../../apps/server/src/modules/work/ticket-progress.ts";
import { withFreeformWorkspace } from "../../apps/worker/src/freeform-checkout.ts";
import {
  type FreeformRequest,
  freeformTools,
} from "../../apps/worker/src/harness-freeform.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";
import { candidateRepository } from "../helpers/review-repair/worker-fixtures.ts";
import { lstat, symlink, mkdir, readFile, writeFile } from "node:fs/promises";

const encoder = new TextEncoder();
const REVIEW_KINDS = ["bakery-review-record", "bakery-verification"] as const;

test("a review states one verdict on its own line, and lines inside code do not count (#429)", () => {
  assertEquals(documentVerdict("# Review\n\nVerdict: approve\n"), "approve");
  assertEquals(documentVerdict("Verdict: changes  \r\nbody"), "changes");
  assertEquals(
    documentVerdict("```\nVerdict: changes\n```\nVerdict: approve"),
    "approve",
  );
  for (
    const text of [
      "",
      "Verdict: maybe",
      "The Verdict: approve line",
      "Verdict: approve\nVerdict: changes",
      "```\nVerdict: approve\n```",
    ]
  ) {
    assertEquals(documentVerdict(text), null, text);
  }
});

test("Review and Verification documents are refused without a verdict, and the server's reading replaces a claimed one (#429)", () => {
  for (const key of REVIEW_KINDS) {
    const kind = BUILT_IN_ARTIFACT_KINDS.get(key)!;
    const findings = (text: string) =>
      validateArtifactKindDocument(kind, {
        content: encoder.encode(text),
        mediaType: "text/markdown",
        facts: {},
      });
    assert(JSON.stringify(findings("# Done")).includes("needs one verdict"));
    assert(
      !JSON.stringify(findings("# Done\n\nVerdict: approve"))
        .includes("needs one verdict"),
    );
    assertEquals(
      withDocumentReadings(
        { documentVerdict: "approve" },
        kind,
        encoder.encode("Verdict: changes"),
      ),
      { documentVerdict: "changes" },
    );
  }
  assertEquals(
    withDocumentReadings(
      { documentVerdict: "approve" },
      BUILT_IN_ARTIFACT_KINDS.get("bakery-research"),
      encoder.encode("Verdict: approve"),
    ),
    {},
  );
});

test("a step's output carries the verdict the server read as its status (#429)", () => {
  const record = recordsFromRows([{
    stepKey: "review",
    iteration: 0,
    status: "completed",
    output: { artifacts: [{ versionId: "v", facts: { status: "claimed" } }] },
    documentVerdict: "changes",
  }], new Map([["review", "review"]])).get("review");
  assert(record?.status === "completed");
  assertEquals(
    (record.output as { outputs: { review: unknown } }).outputs.review,
    { versionId: "v", facts: { status: "changes" } },
  );
});

async function leanRuntime() {
  const { result } = await compileWorkflowDocumentDetailed(
    deliverTemplateDefinition("deliver-lean"),
    { catalog: defaultWorkflowCompilerCatalog() },
  );
  assert(result.ok);
  return await planRuntimeFromSnapshot(JSON.parse(JSON.stringify({
    schemaVersion: 1,
    inputs: {},
    runtime: {
      pin: await pinWorkflowRuntime(result.document),
      document: result.document,
    },
  })));
}

function completedRow(stepKey: string, verdict: string): PlanStepRow {
  return {
    stepKey,
    iteration: 0,
    status: "completed",
    output: stepKey === "brief"
      ? { artifact: { versionId: "brief" } }
      : { artifacts: [{ versionId: stepKey }] },
    ...(stepKey === "outline"
      ? { documentPhases: [{ number: 1, total: 1, title: "All of it" }] }
      : {}),
    ...(stepKey === "outline_review" ? { documentVerdict: verdict } : {}),
  };
}

async function afterOutlineReview(gates: string, verdict: string) {
  const runtime = await leanRuntime();
  const rows: PlanStepRow[] = [];
  for (let asked = 0; asked < 12; asked++) {
    const answer = JSON.stringify(nextPlanStep(runtime, {
      inputs: { gates, repositoryId: crypto.randomUUID(), brief: {} },
      task: {},
      run: { decisions: { versionId: "decisions" } },
      rows,
    }));
    const key = /"key":"([^"]+)"/.exec(answer)?.[1];
    assert(key, answer);
    if (rows.some((row) => row.stepKey === "outline_review")) {
      return { key, answer };
    }
    rows.push(completedRow(key, verdict));
  }
  throw new Error("the outline review was never asked for");
}

test("an outline review that asks for changes stops a run with sign-off off before the build (#429)", async () => {
  const stopped = await afterOutlineReview("none", "changes");
  assertEquals(stopped.key, "outline_review_verdict.stop_on_outline_review");
  assert(stopped.answer.includes('"outcome":"needs_human"'), stopped.answer);
  assertEquals(
    (await afterOutlineReview("none", "approve")).key,
    "phases@1.build_the_phase",
  );
  assertEquals(
    (await afterOutlineReview("plan", "changes")).key,
    "outline_signoff.approve",
  );
});

test("the ticket note says the review asked for changes only for that stop (#429)", () => {
  const verdict = {
    delivered: false,
    waitingFor: "work",
    closedUnmerged: false,
  } as const;
  const stopped = ticketProgressPhase(
    "failed",
    verdict,
    "verifier_requested_changes",
  )!;
  assertEquals(stopped.headline, "Stopped: the review asked for changes.");
  assertEquals(ticketProgressLabelOfCode(stopped.code), "bakery:blocked");
  for (const reason of [null, "dispute_upheld"]) {
    assertEquals(
      ticketProgressPhase("failed", verdict, reason)!.headline,
      "Stopped: the run did not succeed.",
    );
  }
});

test("a template's read, grep and glob reach a coding harness under its own tool names (#429)", () => {
  const naming = { prefix: "CLAUDE", title: "t" };
  const offered = ["Read", "Glob", "Grep", "Write"];
  const ask = (allowedTools: string[]) =>
    freeformTools(
      { allowedTools } as unknown as FreeformRequest,
      offered,
      naming,
    );
  assertEquals(ask(["read", "grep", "glob", "Read"]), ["Read", "Grep", "Glob"]);
  const refused = ask(["read", "shell"]);
  assert(!Array.isArray(refused));
  assert(JSON.stringify(refused).includes("CLAUDE_FREEFORM_TOOL_REFUSED"));
});

const reading = (input: Record<string, unknown>) =>
  ({ attemptId: crypto.randomUUID(), input }) as unknown as JobAssignment;

const exists = (path: string) => lstat(path).then(() => true, () => false);

test("a reviewing step reads a throwaway checkout of the named commit (#429)", async () => {
  const repository = await candidateRepository(undefined, async ({ dir }) => {
    await symlink("/etc/hostname", join(dir, "outside"));
  });
  const stateDir = join(repository.aux, "state");
  await mkdir(stateDir, { mode: 0o700 });
  const host = {
    repository: () => Promise.resolve(repository.dir),
    stateDir,
  };
  const signal = new AbortController().signal;
  const done = { status: "completed", result: {} } as const;
  const seen: { workspace?: string; source?: string; outside?: boolean } = {};
  const read = await withFreeformWorkspace(
    reading({
      repositoryId: crypto.randomUUID(),
      revision: repository.revision,
    }),
    host,
    signal,
    async (workspace) => {
      seen.workspace = workspace;
      seen.source = await readFile(join(workspace!, "src/feature.ts"), "utf8");
      seen.outside = await exists(join(workspace!, "outside"));
      return done;
    },
  );
  assertEquals(read, done);
  assert(seen.source?.includes("feature"));
  assertEquals(seen.outside, false);
  assertEquals(await exists(seen.workspace!), false);

  const base = await withFreeformWorkspace(
    reading({
      repositoryId: crypto.randomUUID(),
      repositoryProfile: { baseSha: repository.baseSha },
    }),
    host,
    signal,
    async (workspace) => {
      assertEquals(await exists(join(workspace!, "src/feature.ts")), false);
      await writeFile(join(workspace!, "written.txt"), "x");
      return done;
    },
  );
  assert(JSON.stringify(base).includes('"code":"FREEFORM_CHECKOUT_CHANGED"'));

  const missing = await withFreeformWorkspace(
    reading({ repositoryId: crypto.randomUUID(), revision: "0".repeat(40) }),
    host,
    signal,
    () => Promise.reject(new Error("no model may start")),
  );
  assert(
    JSON.stringify(missing).includes(
      '"code":"FREEFORM_CHECKOUT_REVISION_UNAVAILABLE"',
    ),
  );

  assertEquals(
    await withFreeformWorkspace(reading({}), host, signal, (workspace) => {
      assertEquals(workspace, undefined);
      return Promise.resolve(done);
    }),
    done,
  );
});
