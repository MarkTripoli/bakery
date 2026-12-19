import {
  fields,
  splitMessages,
  validateDescription,
} from "./description-policy.ts";

export const PULL_REQUEST_TITLE_MAX_CHARACTERS = 65;

export const CONVENTIONAL_COMMIT_TYPES = Object.freeze(
  [
    "feat",
    "fix",
    "docs",
    "style",
    "refactor",
    "perf",
    "test",
    "build",
    "ci",
    "chore",
    "revert",
  ] as const,
);

export const PULL_REQUEST_TITLE_LINE_RULE =
  `Write the pull request title on the first line as "Title: type(scope): summary", a Conventional Commits title of at most ${PULL_REQUEST_TITLE_MAX_CHARACTERS} characters whose type is one of ${
    CONVENTIONAL_COMMIT_TYPES.join(", ")
  }. Leave one blank line, then write the description itself, with no note before or after it and not wrapped in a code block.`;

export type PullRequestDescriptionRefusal =
  | "description_title_missing"
  | "description_title_too_long"
  | "description_title_not_conventional"
  | "description_body_blank"
  | "description_wrapped_in_code_block"
  | "description_has_placeholder"
  | "description_evidence_missing"
  | "description_breaks_repository_rules";

export type PullRequestDescriptionRules = Readonly<{
  evidence?: boolean;
  repositoryRules?: boolean;
}>;

export type StructuredPullRequestDescription =
  | Readonly<{
    kind: "valid";
    title: string;
    body: string;
    evidenceSha: string | undefined;
  }>
  | Readonly<{
    kind: "invalid";
    reason: PullRequestDescriptionRefusal;
    message: string;
  }>;

const TITLE_LINE = /^Title:[ \t]*(.*?)[ \t]*$/;
const CONVENTIONAL_TITLE = new RegExp(
  `^(?:${CONVENTIONAL_COMMIT_TYPES.join("|")})(?:\\([^()\\s]+\\))?!?: \\S`,
);
const FENCE_OPENER = /^[ \t]{0,3}(?:`{3,}|~{3,})[ \t]*([A-Za-z]*)/;
const MARKDOWN_FENCE_INFO = new Set(["markdown", "md"]);
const TEMPLATE_PLACEHOLDER = /\bOWNER\/REPOSITORY\b/;
const EVIDENCE_HEADING =
  /^##[ \t]+Evidence[ \t]+@[ \t]+`?([0-9a-f]{7,40})`?[ \t]*$/;

export const PULL_REQUEST_EVIDENCE_RULE =
  'Give the description one section headed "## Evidence @ <short-sha>" for the head commit, built from Bakery\'s recorded check and review evidence, where the template puts its evidence or else at the end.';

export const PULL_REQUEST_REPOSITORY_RULES =
  `Follow the repository's description template: a first line "Ticket: [#<issue>](<issue link>) | Task: [#<issue>](<issue link>) | Walkthrough: not requested" (or a walkthrough URL) standing alone, so the next text is the "## Purpose" heading, then the sections ${
    fields.pr.slice(3).map((name) => `"## ${name}"`).join(", ")
  } in that order. Purpose and Change outline prose at most 40 words each; Risk starts "Level: Low", "Level: Medium" or "Level: High" then one to three bullets of at most 25 words; Special things to note has one to four bullets of at most 25 words, or "- None."; Change outline holds one to three fenced views or a line "No structural change: <reason>"; Decisions has one to three bullets of at most 30 words, or "- None."; Evidence lists at most eight items with at most 60 words of prose and never names routine checks such as fmt, lint, typecheck or tsc; Verification keeps the template's four unticked lines. At most four images and 300 words of prose in all. The Walkthrough value must be a URL or the words "not requested", nothing else. Put "Closes #<issue>" at the end of Purpose, never under the first line.`;

function evidenceShaOf(lines: readonly string[]): string | undefined {
  const headings = lines.flatMap((line) => {
    const sha = EVIDENCE_HEADING.exec(line)?.[1];
    return sha === undefined ? [] : [sha];
  });
  return headings.length === 1 ? headings[0] : undefined;
}

function invalid(
  reason: PullRequestDescriptionRefusal,
  message: string,
): StructuredPullRequestDescription {
  return { kind: "invalid", reason, message };
}

function wrapsInCodeBlock(lines: readonly string[]): boolean {
  const first = lines.find((line) => line.trim() !== "");
  if (first !== undefined && FENCE_OPENER.test(first)) return true;
  return lines.some((line) => {
    const info = FENCE_OPENER.exec(line)?.[1];
    return info !== undefined && MARKDOWN_FENCE_INFO.has(info.toLowerCase());
  });
}

export function structuredPullRequestDescription(
  text: string,
  rules: PullRequestDescriptionRules = {},
): StructuredPullRequestDescription {
  const [first = "", ...rest] = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const title = TITLE_LINE.exec(first)?.[1];
  if (title === undefined || title === "") {
    return invalid(
      "description_title_missing",
      `The pull request description has no title line. ${PULL_REQUEST_TITLE_LINE_RULE}`,
    );
  }
  const length = [...title].length;
  if (length > PULL_REQUEST_TITLE_MAX_CHARACTERS) {
    return invalid(
      "description_title_too_long",
      `The pull request title has ${length} characters; it may have at most ${PULL_REQUEST_TITLE_MAX_CHARACTERS}.`,
    );
  }
  if (!CONVENTIONAL_TITLE.test(title)) {
    return invalid(
      "description_title_not_conventional",
      `The pull request title "${title}" is not a Conventional Commits title. ${PULL_REQUEST_TITLE_LINE_RULE}`,
    );
  }
  const body = rest.join("\n").replace(/^(?:[ \t]*\n)+/, "");
  if (body.trim() === "") {
    return invalid(
      "description_body_blank",
      "The pull request description has a title but no description under it.",
    );
  }
  if (wrapsInCodeBlock(rest)) {
    return invalid(
      "description_wrapped_in_code_block",
      "The pull request description is wrapped in a code block. Write the description itself, not a copy of it inside a code block.",
    );
  }
  if (TEMPLATE_PLACEHOLDER.test(text)) {
    return invalid(
      "description_has_placeholder",
      "The pull request description still has the template's OWNER/REPOSITORY placeholder. Link to the repository the step names.",
    );
  }
  const evidenceSha = evidenceShaOf(rest);
  if (rules.evidence === true && evidenceSha === undefined) {
    return invalid(
      "description_evidence_missing",
      `The pull request description needs exactly one evidence section. ${PULL_REQUEST_EVIDENCE_RULE}`,
    );
  }
  const { errors } = rules.repositoryRules === true
    ? splitMessages(validateDescription("pr", body))
    : { errors: [] };
  if (errors.length > 0) {
    return invalid(
      "description_breaks_repository_rules",
      `The pull request description breaks the repository's description rules: ${
        errors.join(" ")
      }`,
    );
  }
  return { kind: "valid", title, body, evidenceSha };
}

export function pullRequestRepositoryContext(
  owner: string,
  name: string,
  rules: PullRequestDescriptionRules = {},
): string {
  const links =
    `The repository is ${owner}/${name} on GitHub. Link its issues as https://github.com/${owner}/${name}/issues/<number> and its files as https://github.com/${owner}/${name}/blob/<commit>/<path>.`;
  return rules.repositoryRules === true
    ? `${links} ${PULL_REQUEST_REPOSITORY_RULES}`
    : links;
}

export function pullRequestHeadContext(revision: string): string {
  return `The head commit is ${revision}, so the evidence section is headed "## Evidence @ ${
    revision.slice(0, 10)
  }".`;
}
