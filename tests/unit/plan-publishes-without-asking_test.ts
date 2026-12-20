import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  ArtifactKindDefinitionSchema,
  PUBLISH_WITHOUT_ASKING_RULE,
  refusesArtifactKindPublication,
  stepsAskingBeforePublishing,
  validateArtifactKindDocument,
} from "../../packages/contracts/src/artifact-kinds.ts";
import {
  DELIVER_TEMPLATE_IDS,
  deliverTemplateDefinition,
} from "../../packages/contracts/src/deliver-templates.ts";

const planKind = ArtifactKindDefinitionSchema.parse({
  key: "plan",
  name: "Plan",
  description: "The phases that build the change.",
  text: true,
  facts: [],
  rules: [{ type: "numberedPhases", severity: "require", options: {} }],
});

function check(plan: string) {
  return validateArtifactKindDocument(planKind, {
    content: new TextEncoder().encode(plan),
    mediaType: "text/markdown",
    facts: {},
  });
}

const NEGATED_FIXTURE =
  "Publish the pull request body as soon as the checks pass. No step waits for the user to confirm or approve it.";
const WAITING_FIXTURE =
  "Ask the user to confirm the body before publishing the pull request body.";

test("a step that says no step waits for the user passes the check", () => {
  assertEquals(
    check(`## Phase 1: Add the check\n\n1. ${NEGATED_FIXTURE}\n`),
    [],
  );
  assertEquals(stepsAskingBeforePublishing(NEGATED_FIXTURE), []);
});

test("a step that asks the user to confirm the body is still refused", () => {
  const findings = check(
    `## Phase 1: Add the check\n\n1. ${WAITING_FIXTURE}\n`,
  );
  assertEquals(refusesArtifactKindPublication(findings), true);
  assert(findings[0]!.message.includes(PUBLISH_WITHOUT_ASKING_RULE));
  assertEquals(stepsAskingBeforePublishing(WAITING_FIXTURE), [
    WAITING_FIXTURE,
  ]);
});

test("each negated waiting verb declines to wait", () => {
  for (
    const step of [
      "Publish the PR body; no step asks the user first.",
      "Publish the PR body; no step confirms it with the user.",
      "Publish the PR body; no step waited on the user.",
      "Publish the PR body; no step pauses for the user.",
      "Publish the PR body; no step approves it with the user.",
    ]
  ) {
    assertEquals(stepsAskingBeforePublishing(step), [], step);
  }
});

test("a negated clause does not excuse a waiting clause on the same line", () => {
  const step =
    "Ask the user to confirm the PR body before publishing; no step approves it on its own.";
  assertEquals(stepsAskingBeforePublishing(step), [step]);
  const later =
    "Never pause for CI. Wait for the user to reply before posting the PR description.";
  assertEquals(stepsAskingBeforePublishing(later), [later]);
});

test("a plan step that asks the user before publishing the PR body is sent back", () => {
  const findings = check(
    "## Phase 1: Add the check\n\n1. Edit the validator.\n2. Ask the user to approve the PR body before publishing.\n",
  );
  assertEquals(refusesArtifactKindPublication(findings), true);
  assert(findings[0]!.message.includes(PUBLISH_WITHOUT_ASKING_RULE));
  assert(
    findings[0]!.message.includes(
      "Ask the user to approve the PR body before publishing.",
    ),
  );
});

test("a plan that publishes the PR body directly passes", () => {
  assertEquals(
    check(
      "## Phase 1: Add the check\n\n1. Edit the validator.\n2. Publish the PR body, which says Closes #2003.\n3. Ask the reviewer about naming in the code review.\n",
    ),
    [],
  );
});

test("a step that says to publish without asking is not flagged", () => {
  assertEquals(
    stepsAskingBeforePublishing(
      "Publish the pull request body without asking the user.\nNever wait for confirmation before publishing the PR description.",
    ),
    [],
  );
});

test("a step that waits for the user before publishing the PR body is flagged, and waiting for CI is not", () => {
  assertEquals(
    stepsAskingBeforePublishing(
      "Wait for the user to reply before posting the PR description.\nPublish the PR body, then wait for CI to finish.\nOpen the PR description and pause until the checks pass.",
    ),
    ["Wait for the user to reply before posting the PR description."],
  );
});

test("a step inside a code block is not flagged", () => {
  assertEquals(
    stepsAskingBeforePublishing(
      "```md\nAsk the user before publishing the PR body.\n```\n",
    ),
    [],
  );
});

test("every Deliver planning prompt tells the planner to publish without asking", () => {
  const plans = DELIVER_TEMPLATE_IDS
    .map((id) => JSON.stringify(deliverTemplateDefinition(id)));
  for (const definition of plans) {
    assert(definition.includes(PUBLISH_WITHOUT_ASKING_RULE));
  }
});

test("a plan with a Set aside section before the first phase passes the phase check", () => {
  assertEquals(
    check(
      '## Set aside\n\n- "Add no code comments": nothing set aside.\n\n## Phase 1: Add the check\n\n1. Edit the validator.\n',
    ),
    [],
  );
});

test("the plan skill tells the planner to publish without asking", async () => {
  const text = await readFile(
    new URL(
      "../../apps/server/src/modules/catalog/bundled-skills/bakery-write-the-plan/SKILL.md",
      import.meta.url,
    ),
    "utf8",
  );
  assert(
    text.replace(/\s+/g, " ").includes(
      "Publish the pull request body without asking, confirming or pausing for the user.",
    ),
  );
});
