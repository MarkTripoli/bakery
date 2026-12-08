import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { compileWorkflowDocument } from "../../packages/contracts/src/workflow-compiler/mod.ts";
import {
  BUILT_IN_ARTIFACT_KINDS,
  isWriterPrivateKind,
} from "../../packages/contracts/src/artifact-kinds.ts";
import { defaultWorkflowCompilerCatalog } from "../../packages/contracts/src/workflow-compiler/default-catalog.ts";

const agent = (
  id: string,
  role: "writer" | "reviewer",
  extra: Record<string, unknown> = {},
) => ({
  id,
  uses: "agent.freeform",
  role,
  with: {
    prompt: "Do the step.",
    maxTurns: 5,
    timeout: "10m",
    maxCostUsd: 1,
    allowedTools: ["read"],
  },
  ...extra,
});

const writes = (id: string, kind: string) =>
  agent(id, "writer", { outputs: [{ name: id, kind }] });

const reads = (
  role: "writer" | "reviewer",
  from: string,
  needs = ["notes"],
) => agent("look", role, { needs, inputs: [{ name: "notes", from }] });

const compile = (steps: readonly unknown[]) =>
  compileWorkflowDocument(
    {
      apiVersion: "bakery.dev/v1",
      kind: "workflow",
      inputs: { gates: { type: "string", required: true } },
      steps,
    },
    { catalog: defaultWorkflowCompilerCatalog() },
  );

async function refusals(steps: readonly unknown[]): Promise<string[]> {
  const result = await compile(steps);
  return result.ok ? [] : result.diagnostics.map((item) => item.code);
}

test("the implementation notes kind is writers-only and every other built-in is open (#429)", () => {
  const closed = [...BUILT_IN_ARTIFACT_KINDS.values()]
    .filter(isWriterPrivateKind).map((kind) => kind.key);
  assertEquals(closed, ["bakery-implementation-receipt"]);
});

test("a reviewer step wired to a writers-only document does not compile (#429)", async () => {
  const notes = writes("notes", "bakery-implementation-receipt");
  for (
    const from of [
      "$step.notes.outputs.notes",
      "$step.notes.outputs.notes.versionId",
    ]
  ) {
    assertEquals(await refusals([notes, reads("reviewer", from)]), [
      "review_input_forbidden",
    ]);
  }
});

test("a writer step may read writers-only notes and a reviewer may read a plan (#429)", async () => {
  const notes = writes("notes", "bakery-implementation-receipt");
  const writer = await compile([
    notes,
    reads("writer", "$step.notes.outputs.notes"),
  ]);
  assert(writer.ok, writer.ok ? "" : JSON.stringify(writer.diagnostics));
  const open = await compile([
    writes("notes", "bakery-research"),
    reads("reviewer", "$step.notes.outputs.notes"),
  ]);
  assert(open.ok, open.ok ? "" : JSON.stringify(open.diagnostics));
});

test("the reviewer input rule reaches a step inside a branch (#429)", async () => {
  const codes = await refusals([
    writes("notes", "bakery-implementation-receipt"),
    {
      id: "later",
      needs: ["notes"],
      branch: {
        when: '$input.gates == "plan"',
        then: [reads("reviewer", "$step.notes.outputs.notes", [])],
        else: [],
      },
    },
  ]);
  assertEquals(codes, ["review_input_forbidden"]);
});
