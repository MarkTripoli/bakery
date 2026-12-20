import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  ArtifactKindDefinitionSchema,
  refusesArtifactKindPublication,
  validateArtifactKindDocument,
  verifyOnlyPhases,
} from "../../packages/contracts/src/artifact-kinds.ts";

const outlineKind = ArtifactKindDefinitionSchema.parse({
  key: "structure-outline",
  name: "Structure outline",
  description:
    "The files and parts the change touches, in the order to build them.",
  text: true,
  facts: [],
  rules: [{ type: "numberedPhases", severity: "require", options: {} }],
});

function publish(outline: string) {
  return validateArtifactKindDocument(outlineKind, {
    content: new TextEncoder().encode(outline),
    mediaType: "text/markdown",
    facts: {},
  });
}

test("the planner's outline is refused when a phase only verifies", () => {
  const findings = publish(
    "# Outline\n\n## Phase 1: Allow no-change phases\n\nEdit harness-common.ts.\n\n## Phase 2: Verify the change\n\nRun the checks.\n",
  );
  assertEquals(refusesArtifactKindPublication(findings), true);
  assert(findings[0]!.message.includes("Phase 2: Verify the change"));
});

test("the planner's outline is accepted when every phase changes a file", () => {
  const findings = publish(
    "# Outline\n\n## Phase 1: Allow no-change phases\n\nEdit harness-common.ts.\n\n## Phase 2: Add the phase tests\n\nAdd tests/unit/phase_test.ts.\n",
  );
  assertEquals(findings, []);
});

test("a single phase titled Review is accepted when it lists files to edit", () => {
  const findings = publish(
    "# Outline\n\n## Phase 1: Review each fix head before the verifier judges it\n\nReorder the steps in `packages/contracts/src/deliver-templates.ts`.\n",
  );
  assertEquals(findings, []);
});

test("a single phase with no file to change is told to retitle, not fold", () => {
  const findings = publish(
    "# Outline\n\n## Phase 1: Run the checks\n\nRun everything and read the output.\n",
  );
  assertEquals(refusesArtifactKindPublication(findings), true);
  assert(findings[0]!.message.includes("Retitle"));
  assert(!findings[0]!.message.includes("Fold"));
});

test("a slash in prose does not count as naming a file", () => {
  const findings = publish(
    "# Outline\n\n## Phase 1: Run the checks\n\nRun the checks and report pass/fail and/or flakes.\n",
  );
  assertEquals(refusesArtifactKindPublication(findings), true);
});

test("a directory path with no extension counts as naming a file", () => {
  const findings = publish(
    "# Outline\n\n## Phase 1: Review the worker scripts\n\nRewrite apps/worker/bin/run-step so it exits early.\n",
  );
  assertEquals(findings, []);
});

test("a check phase that only runs a test file is still refused", () => {
  const findings = publish(
    "# Outline\n\n## Phase 1: Allow no-change phases\n\nEdit harness-common.ts.\n\n## Phase 2: Run the checks\n\nRun `deno test tests/unit/phase_test.ts` and read `package.json`.\n",
  );
  assertEquals(refusesArtifactKindPublication(findings), true);
  assert(findings[0]!.message.includes("Phase 2: Run the checks"));
});

test("a Review phase whose files sit in a list under a change line is accepted", () => {
  const findings = publish(
    "# Outline\n\n## Phase 1: Review each fix head\n\nFiles:\n\n- `packages/contracts/src/deliver-templates.ts`\n- `tests/unit/deliver_test.ts`\n",
  );
  assertEquals(findings, []);
});

test("verify-only titles are told apart from phases that change files", () => {
  const titles = [
    "Verify the change",
    "Run the checks",
    "Final review",
    "Validate everything",
    "Add the verification step to the build",
    "Test fixtures for the parser",
    "Reviewer queue page",
  ];
  const flagged = verifyOnlyPhases(
    titles.map((title, index) => ({
      number: index + 1,
      total: titles.length,
      title,
    })),
  ).map(({ title }) => title);
  assertEquals(flagged, [
    "Verify the change",
    "Run the checks",
    "Final review",
    "Validate everything",
  ]);
});

test("the outline skill tells the planner every phase changes a file", async () => {
  const text = await readFile(
    new URL(
      "../../apps/server/src/modules/catalog/bundled-skills/bakery-outline-the-change/SKILL.md",
      import.meta.url,
    ),
    "utf8",
  );
  const flat = text.replace(/\s+/g, " ");
  assert(flat.includes("Every phase must change at least one file."));
});
