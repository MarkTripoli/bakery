import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  BUILT_IN_ARTIFACT_KINDS,
  PULL_REQUEST_REPOSITORY_RULES,
  pullRequestDescriptionRulesOf,
  pullRequestHeadContext,
  pullRequestRepositoryContext,
  structuredPullRequestDescription,
  validateArtifactKindDocument,
} from "../../packages/contracts/src/artifact-kinds.ts";
import {
  splitMessages,
  validateDescription,
} from "../../scripts/authoring/validate.ts";
import {
  DELIVER_TEMPLATE_IDS,
  deliverTemplateDefinition,
} from "../../packages/contracts/src/deliver-templates.ts";
import {
  descriptionMismatch,
} from "../../apps/server/src/modules/delivery/pull-request-description.ts";

const VERIFICATION = [
  "## Verification",
  "",
  "- [ ] Backend verified (reviewer): contracts, data, permissions and errors behave as described.",
  "- [ ] UI verified (design-ux): no duplicate of an existing screen or component.",
  "- [ ] Implementation clean (reviewer): follows existing patterns, no dead code.",
  "- [ ] Tests cover the change (qa): new behavior has tests that fail without it.",
  "",
].join("\n");

const BEFORE_VERIFICATION = [
  "Ticket: [#60](https://github.com/MarkTripoli/bakery/issues/60) | Task: [#60](https://github.com/MarkTripoli/bakery/issues/60) | Walkthrough: not requested",
  "",
  "## Purpose",
  "",
  "The build step knows it has no shell.",
  "",
  "Closes #60",
  "",
  "## Risk",
  "",
  "Level: Low",
  "",
  "- A build that needs a shell fails early; revert the commit to roll back.",
  "",
  "## Special things to note",
  "",
  "- None.",
  "",
  "## Change outline",
  "",
  "No structural change: the build step reads one more flag from its input.",
  "",
  "## Decisions",
  "",
  "- None.",
  "",
  "## Evidence @ cd2600435",
  "",
  "| test | proves |",
  "| --- | --- |",
  "| tests/unit/build-shell_test.ts | the build step refuses without a shell |",
  "",
].join("\n");

const BODY = BEFORE_VERIFICATION + VERIFICATION;

const document = (title: string, body = BODY) => `Title: ${title}\n\n${body}`;
const STRICT = { evidence: true, repositoryRules: true } as const;
const reason = (text: string, rules = {}) => {
  const reading = structuredPullRequestDescription(text, rules);
  return reading.kind === "invalid" ? reading.reason : reading.kind;
};
const kindFindings = (key: string, text: string) =>
  validateArtifactKindDocument(BUILT_IN_ARTIFACT_KINDS.get(key)!, {
    mediaType: "text/markdown",
    content: new TextEncoder().encode(text),
    facts: {},
  }).map((finding) => finding.ruleType);

test("a title line and a description split into the pull request's title and body", () => {
  assertEquals(
    structuredPullRequestDescription(
      document("fix(worker): tell the build it has no shell"),
    ),
    {
      kind: "valid",
      title: "fix(worker): tell the build it has no shell",
      body: BODY,
      evidenceSha: "cd2600435",
    },
  );
});

test("a description with no title line, such as the brief's first line, is refused", () => {
  assertEquals(reason(BODY), "description_title_missing");
  assertEquals(reason("Part of #60\n\n" + BODY), "description_title_missing");
  assertEquals(
    reason(document("Part of #60")),
    "description_title_not_conventional",
  );
  assertEquals(
    reason(document("feature: no such type")),
    "description_title_not_conventional",
  );
});

test("a Conventional Commits title over 65 characters is refused, and 65 is accepted", () => {
  const at = "fix: " + "a".repeat(60);
  assertEquals(reason(document(at)), "valid");
  assertEquals(reason(document(at + "b")), "description_title_too_long");
  assertEquals(reason(document("feat(api)!: drop the old route")), "valid");
});

test("chatter with the description inside a code block is refused", () => {
  const wrapped = [
    "Here is the pull request description:",
    "",
    "```markdown",
    BODY,
    "```",
    "",
    "I did not run the checks.",
  ].join("\n");
  assertEquals(
    reason(document("fix: x", wrapped)),
    "description_wrapped_in_code_block",
  );
  assertEquals(
    reason(
      document("fix: x", "```\n" + BODY + "\n```\n## Evidence @ abcdef1\n"),
    ),
    "description_wrapped_in_code_block",
  );
  assertEquals(
    reason(document("fix: x", "Code:\n\n```ts\nconst a = 1;\n```\n\n" + BODY)),
    "valid",
  );
});

test("the template's OWNER/REPOSITORY placeholder is refused", () => {
  assertEquals(
    reason(
      document(
        "fix: x",
        BODY.replace("MarkTripoli/bakery", "OWNER/REPOSITORY"),
      ),
    ),
    "description_has_placeholder",
  );
});

test("a blank body, or one without exactly one evidence section when evidence is asked for, is refused", () => {
  assertEquals(reason("Title: fix: x\n\n  \n"), "description_body_blank");
  assertEquals(
    reason(document("fix: x", "## Purpose\n\nWhy.\n"), { evidence: true }),
    "description_evidence_missing",
  );
  assertEquals(
    reason(
      document(
        "fix: x",
        "## Evidence @ cd2600435\n\n## Evidence @ abcdef1\n\nTwice.\n",
      ),
      { evidence: true },
    ),
    "description_evidence_missing",
  );
});

test("with no rules asked for, a title and a plain description are valid", () => {
  const plain = document("fix: x", "Fixes the build step.\n");
  assertEquals(structuredPullRequestDescription(plain), {
    kind: "valid",
    title: "fix: x",
    body: "Fixes the build step.\n",
    evidenceSha: undefined,
  });
  assertEquals(
    reason(plain, { repositoryRules: true }),
    "description_breaks_repository_rules",
  );
  const reading = structuredPullRequestDescription(plain);
  if (reading.kind !== "valid") throw new Error(reading.message);
  assertEquals(descriptionMismatch(reading, "a".repeat(40)), null);
});

test("each pull request description kind says which rules a workflow asked for", () => {
  const plain = document("fix: x", "Fixes the build step.\n");
  assertEquals(
    pullRequestDescriptionRulesOf(
      BUILT_IN_ARTIFACT_KINDS.get("bakery-pr-description"),
    ),
    { evidence: false, repositoryRules: false },
  );
  assertEquals(
    pullRequestDescriptionRulesOf(
      BUILT_IN_ARTIFACT_KINDS.get("bakery-pr-description-repository-rules"),
    ),
    { evidence: true, repositoryRules: true },
  );
  assertEquals(
    pullRequestDescriptionRulesOf(BUILT_IN_ARTIFACT_KINDS.get("bakery-plan")),
    undefined,
  );
  assertEquals(kindFindings("bakery-pr-description", plain), []);
  assertEquals(
    kindFindings("bakery-pr-description-repository-rules", plain),
    ["pullRequestEvidence", "pullRequestRepositoryRules"],
  );
  assertEquals(
    kindFindings("bakery-pr-description-repository-rules", document("fix: x")),
    [],
  );
});

test("the evidence section must name the head commit the pull request opens from", () => {
  const reading = structuredPullRequestDescription(document("fix: x"));
  if (reading.kind !== "valid") throw new Error(reading.message);
  assertEquals(
    descriptionMismatch(reading, "cd2600435" + "0".repeat(31)),
    null,
  );
  assertEquals(
    descriptionMismatch(reading, "a".repeat(40)),
    "description_evidence_not_for_head",
  );
});

test("the built-in pull request description kinds apply their rules and say the format", () => {
  const kind = BUILT_IN_ARTIFACT_KINDS.get("bakery-pr-description")!;
  assertEquals(
    kind.rules.some((rule) => rule.type === "pullRequestDescription"),
    true,
  );
  assertEquals(
    kind.description.includes('"Title: type(scope): summary"'),
    true,
  );
  assertEquals(kind.description.includes("## Evidence @ <short-sha>"), false);
  const strict = BUILT_IN_ARTIFACT_KINDS.get(
    "bakery-pr-description-repository-rules",
  )!;
  assertEquals(strict.description.includes("## Evidence @ <short-sha>"), true);
});

test("every deliver template asks for the title line, the template, Closes and the evidence section", () => {
  for (const id of DELIVER_TEMPLATE_IDS) {
    const text = JSON.stringify(deliverTemplateDefinition(id));
    for (
      const phrase of [
        "Title: type(scope): summary",
        "pull request template",
        "Closes #<number>",
        "## Evidence @ <short-sha>",
        "OWNER/REPOSITORY",
      ]
    ) {
      assertEquals(text.includes(phrase), true, `${id}: ${phrase}`);
    }
  }
});

test("the description step is told the real repository and the head commit", () => {
  assertEquals(
    pullRequestRepositoryContext("MarkTripoli", "bakery", STRICT),
    "The repository is MarkTripoli/bakery on GitHub. Link its issues as https://github.com/MarkTripoli/bakery/issues/<number> and its files as https://github.com/MarkTripoli/bakery/blob/<commit>/<path>. " +
      PULL_REQUEST_REPOSITORY_RULES,
  );
  assertEquals(
    pullRequestRepositoryContext("MarkTripoli", "bakery"),
    "The repository is MarkTripoli/bakery on GitHub. Link its issues as https://github.com/MarkTripoli/bakery/issues/<number> and its files as https://github.com/MarkTripoli/bakery/blob/<commit>/<path>.",
  );
  assertEquals(
    pullRequestHeadContext("cd2600435" + "0".repeat(31)),
    "The head commit is cd2600435" + "0".repeat(31) +
      ', so the evidence section is headed "## Evidence @ cd26004350".',
  );
});

test("the evidence section may sit before the template's Verification section", () => {
  assertEquals(
    reason(
      document(
        "fix: x",
        BEFORE_VERIFICATION + VERIFICATION,
      ),
    ),
    "valid",
  );
});

test("a body that lists routine checks in Evidence fails with the repository validator's message", () => {
  const reading = structuredPullRequestDescription(
    document(
      "fix: x",
      BODY.replace(
        "| tests/unit/build-shell_test.ts | the build step refuses without a shell |",
        "| pnpm fmt, pnpm lint, pnpm typecheck | pass |",
      ),
    ),
    STRICT,
  );
  assertEquals(reading.kind, "invalid");
  if (reading.kind !== "invalid") return;
  assertEquals(reading.reason, "description_breaks_repository_rules");
  for (
    const message of splitMessages(validateDescription(
      "pr",
      BODY.replace(
        "| tests/unit/build-shell_test.ts | the build step refuses without a shell |",
        "| pnpm fmt, pnpm lint, pnpm typecheck | pass |",
      ),
    )).errors
  ) {
    assertEquals(reading.message.includes(message), true, message);
  }
  assertEquals(
    reading.message.includes(
      "Evidence: drop routine checks (fmt, lint, typecheck)",
    ),
    true,
  );
});

test("a body that breaks the Walkthrough rule fails, and the repository validator passes the fixture", () => {
  assertEquals(validateDescription("pr", BODY), [
    'Verification pending: "backend verified" is not ticked or marked N/A: <reason>.',
    'Verification pending: "ui verified" is not ticked or marked N/A: <reason>.',
    'Verification pending: "implementation clean" is not ticked or marked N/A: <reason>.',
    'Verification pending: "tests cover" is not ticked or marked N/A: <reason>.',
  ]);
  const reading = structuredPullRequestDescription(
    document(
      "fix: x",
      BODY.replace("Walkthrough: not requested", "Walkthrough: later"),
    ),
    STRICT,
  );
  assertEquals(
    reading.kind === "invalid" &&
      reading.message.includes(
        "Walkthrough must be a URL or explicitly say not requested.",
      ),
    true,
  );
});

test("a Closes line under the Ticket line is refused with what to move, and moving it passes", () => {
  const ticket = BODY.split("\n", 1)[0]!;
  const reading = structuredPullRequestDescription(
    document(
      "fix: x",
      BODY.replace(ticket, `${ticket}\n\nCloses #60`).replace(
        "\nCloses #60\n\n## Risk",
        "\n## Risk",
      ),
    ),
    STRICT,
  );
  assertEquals(reading.kind, "invalid");
  const message = reading.kind === "invalid" ? reading.message : "";
  assertEquals(
    message.includes(
      'it also took the text under the Ticket line: "Closes #60"',
    ),
    true,
  );
  assertEquals(message.includes("move that text into Purpose"), true);
  assertEquals(reason(document("fix: x"), STRICT), "valid");
});

test("a Walkthrough value that is not a URL or not requested keeps the plain message", () => {
  const reading = structuredPullRequestDescription(
    document(
      "fix: x",
      BODY.replace("Walkthrough: not requested", "Walkthrough: later"),
    ),
    STRICT,
  );
  assertEquals(
    reading.kind === "invalid" &&
      reading.message.includes(
        "Walkthrough must be a URL or explicitly say not requested.",
      ) &&
      !reading.message.includes("it also took"),
    true,
  );
});

test("the strict rules tell the writer the Ticket line stands alone and Closes ends Purpose", () => {
  assertEquals(
    PULL_REQUEST_REPOSITORY_RULES.includes(
      'standing alone, so the next text is the "## Purpose" heading',
    ),
    true,
  );
  assertEquals(
    PULL_REQUEST_REPOSITORY_RULES.includes(
      'Put "Closes #<issue>" at the end of Purpose',
    ),
    true,
  );
});

test("evidence prose of 84 words is refused with the count 84", () => {
  const words = Array.from({ length: 84 }, (_, index) => `proof${index + 1}`)
    .join(" ");
  const errors = validateDescription(
    "pr",
    BODY.replace("| test | proves |", words + "\n\n| test | proves |"),
  );
  assertEquals(
    errors.includes(
      "Too long: evidence prose must be at most 60 words; it has 84.",
    ),
    true,
    JSON.stringify(errors),
  );
});

test("a refusal names the bullet, the word count and the routine check it found", () => {
  const longBullet =
    "risk1 risk2 risk3 risk4 risk5 risk6 risk7 risk8 risk9 risk10 risk11 risk12 risk13 risk14 risk15 risk16 risk17 risk18 risk19 risk20 risk21 risk22 risk23 risk24 risk25 risk26 risk27 risk28 risk29 risk30 risk31";
  const longEvidence =
    "proof1 proof2 proof3 proof4 proof5 proof6 proof7 proof8 proof9 proof10 proof11 proof12 proof13 proof14 proof15 proof16 proof17 proof18 proof19 proof20 proof21 proof22 proof23 proof24 proof25 proof26 proof27 proof28 proof29 proof30 proof31 proof32 proof33 proof34 proof35 proof36 proof37 proof38 proof39 proof40 proof41 proof42 proof43 proof44 proof45 proof46 proof47 proof48 proof49 proof50 proof51 proof52 proof53 proof54 proof55 proof56 proof57 proof58 proof59 proof60 proof61 proof62 proof63 proof64 proof65 proof66 proof67 proof68 proof69 proof70 proof71 proof72 proof73 proof74 proof75 proof76 proof77 proof78 proof79 proof80 proof81 proof82 proof83 proof84";
  const errors = validateDescription(
    "pr",
    BODY.replace(
      "- A build that needs a shell fails early; revert the commit to roll back.",
      "- A build that needs a shell fails early.\n- " + longBullet,
    ).replace(
      "| test | proves |",
      longEvidence + " and lint passes.\n\n| test | proves |",
    ),
  );
  assertEquals(
    errors.includes(
      'Too long: each risk bullet must be at most 25 words; bullet 2 has 31: "risk1 risk2 risk3 risk4 risk5 risk6 risk7 risk8…".',
    ),
    true,
    JSON.stringify(errors),
  );
  assertEquals(
    errors.includes(
      "Too long: evidence prose must be at most 60 words; it has 87.",
    ),
    true,
    JSON.stringify(errors),
  );
  assertEquals(
    errors.some((error) =>
      error.startsWith("Evidence: drop routine checks") &&
      error.endsWith('Found "lint".')
    ),
    true,
    JSON.stringify(errors),
  );
});

test("evidence prose naming a date format or a worker install is not refused", () => {
  const errors = validateDescription(
    "pr",
    BODY.replace(
      "| test | proves |",
      "The date format and the worker install both keep their proof.\n\n| test | proves |",
    ),
  );
  assertEquals(
    errors.some((error) => error.startsWith("Evidence: drop routine checks")),
    false,
    JSON.stringify(errors),
  );
});
