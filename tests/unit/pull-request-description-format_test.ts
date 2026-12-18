import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  BUILT_IN_ARTIFACT_KINDS,
  pullRequestHeadContext,
  pullRequestRepositoryContext,
  structuredPullRequestDescription,
} from "../../packages/contracts/src/artifact-kinds.ts";
import {
  DELIVER_TEMPLATE_IDS,
  deliverTemplateDefinition,
} from "../../packages/contracts/src/deliver-templates.ts";
import {
  descriptionMismatch,
} from "../../apps/server/src/modules/delivery/pull-request-description.ts";

const BODY = [
  "Ticket: [#60](https://github.com/MarkTripoli/bakery/issues/60)",
  "",
  "## Purpose",
  "",
  "The build step knows it has no shell.",
  "",
  "Closes #60",
  "",
  "## Evidence @ cd2600435",
  "",
  "| check | result |",
  "| --- | --- |",
  "| lint | pass |",
  "",
].join("\n");

const document = (title: string, body = BODY) => `Title: ${title}\n\n${body}`;
const reason = (text: string) => {
  const reading = structuredPullRequestDescription(text);
  return reading.kind === "invalid" ? reading.reason : reading.kind;
};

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

test("a blank body, or one without exactly one evidence section, is refused", () => {
  assertEquals(reason("Title: fix: x\n\n  \n"), "description_body_blank");
  assertEquals(
    reason(document("fix: x", "## Purpose\n\nWhy.\n")),
    "description_evidence_missing",
  );
  assertEquals(
    reason(
      document(
        "fix: x",
        "## Evidence @ cd2600435\n\n## Evidence @ abcdef1\n\nTwice.\n",
      ),
    ),
    "description_evidence_missing",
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

test("the built-in pull request description kind applies the rule and says the format", () => {
  const kind = BUILT_IN_ARTIFACT_KINDS.get("bakery-pr-description")!;
  assertEquals(
    kind.rules.some((rule) => rule.type === "pullRequestDescription"),
    true,
  );
  assertEquals(
    kind.description.includes('"Title: type(scope): summary"'),
    true,
  );
  assertEquals(kind.description.includes("## Evidence @ <short-sha>"), true);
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
        BODY + "\n## Verification\n\n- [ ] Backend verified (reviewer).\n",
      ),
    ),
    "valid",
  );
});
