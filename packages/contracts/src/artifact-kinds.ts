import { z } from "zod";
import { canonicalJson } from "./workflow-compiler/canonical.ts";
import {
  PULL_REQUEST_EVIDENCE_RULE,
  PULL_REQUEST_TITLE_LINE_RULE,
  type PullRequestDescriptionRules,
  structuredPullRequestDescription,
} from "./pull-request-description.ts";
export {
  PULL_REQUEST_EVIDENCE_RULE,
  PULL_REQUEST_REPOSITORY_RULES,
  PULL_REQUEST_TITLE_LINE_RULE,
  pullRequestHeadContext,
  pullRequestRepositoryContext,
  structuredPullRequestDescription,
} from "./pull-request-description.ts";
export type {
  PullRequestDescriptionRules,
  StructuredPullRequestDescription,
} from "./pull-request-description.ts";
import type {
  ArtifactProbeKind,
  ArtifactProbeResult,
} from "./artifact-probe.ts";

/**
 * The closed set of rule types a kind may compose.
 *
 * This list IS the "no validator code" guarantee (chapter 25 §6, O6). A customer
 * cannot supply a validator: they name one of these platform-supplied types and
 * hand it bounded options. The types themselves are implemented by the platform,
 * run in the publication path, and never travel in a kind definition. Adding one
 * is a platform release, which is what keeps the publication path free of
 * customer logic while still letting a kind say what a document must contain.
 *
 * A type is deliberately coarse. `maxLength` says "this field is text of at most
 * N characters"; it does not say "and it must read like a marketing brief".
 * Anything that needs judgement is a sandboxed check action whose typed output
 * drives control flow (T1), not a validator.
 */
export const PLATFORM_RULE_TYPES = Object.freeze(
  [
    "maxLength",
    "nonEmpty",
    "mediaType",
    "maxBytes",
    "linesAtMost",
    "numberedPhases",
    "numberedScenes",
    "statedVerdict",
    "pullRequestDescription",
    "pullRequestEvidence",
    "pullRequestRepositoryRules",
    "probedMediaType",
    "maxPixels",
    "maxDurationSeconds",
  ] as const,
);
export type PlatformRuleType = typeof PLATFORM_RULE_TYPES[number];

/**
 * The rule types that read what the sandboxed probe measured (chapter 25
 * section 17.5, O29), not the bytes the publisher sent.
 *
 * They can never run in the publish transaction: the probe runs later, in a
 * sandbox, on the stored bytes. A version under a kind that has any of them is
 * written as staged and becomes current only when the probe answers and these
 * rules pass (`validateProbedArtifactKindDocument`).
 */
export const PROBE_BACKED_RULE_TYPES = Object.freeze(
  ["probedMediaType", "maxPixels", "maxDurationSeconds"] as const,
);
export type ProbeBackedRuleType = typeof PROBE_BACKED_RULE_TYPES[number];

export function isProbeBackedRuleType(
  value: unknown,
): value is ProbeBackedRuleType {
  return typeof value === "string" &&
    (PROBE_BACKED_RULE_TYPES as readonly string[]).includes(value);
}

/** Whether a kind version has any rule only a probe answer can evaluate. */
export function hasProbeBackedRules(
  definition: ArtifactKindDefinition,
): boolean {
  return definition.rules.some((rule) => isProbeBackedRuleType(rule.type));
}

export function isPlatformRuleType(value: unknown): value is PlatformRuleType {
  return typeof value === "string" &&
    (PLATFORM_RULE_TYPES as readonly string[]).includes(value);
}

/**
 * What a rule does with a failure.
 *
 * `require` refuses the publication; `warn` records the finding on the version
 * and lets it through. There is no `guide` here, unlike repository rules: a kind
 * validates a document's contents at publication, and "here is some context" is
 * not a verdict on a document.
 */
export const KIND_RULE_SEVERITIES = Object.freeze(["require", "warn"] as const);
export type KindRuleSeverity = typeof KIND_RULE_SEVERITIES[number];

/**
 * The fact types the engine may read from a published version.
 *
 * Closed for the same reason the rule types are: the interpreter branches on
 * facts, so every fact's shape must be known to the kernel. A kind can name
 * which facts it declares and what each means; it cannot invent a new shape the
 * interpreter would have to guess at (K1: the engine never branches on a name it
 * does not understand).
 */
export const FACT_TYPES = Object.freeze(
  ["string", "integer", "number", "boolean", "timestamp"] as const,
);
export type FactType = typeof FACT_TYPES[number];

export const MAX_DOCUMENT_PHASES = 12;
export const MAX_STORYBOARD_SCENES = 6;
export const MAX_DOCUMENT_PHASE_TITLE = 200;

export const DocumentPhaseSchema = z.object({
  number: z.number().int().min(1).max(MAX_DOCUMENT_PHASES).describe(
    "Position of the phase in the document, counted from 1.",
  ),
  total: z.number().int().min(1).max(MAX_DOCUMENT_PHASES).describe(
    "How many phases the document has.",
  ),
  title: z.string().min(1).max(MAX_DOCUMENT_PHASE_TITLE).describe(
    "Title written on the phase heading.",
  ),
}).strict().describe("One numbered phase of a plan or structure outline.");

export type DocumentPhase = Readonly<z.infer<typeof DocumentPhaseSchema>>;

export const DOCUMENT_VERDICTS = Object.freeze(
  ["approve", "changes"] as const,
);
export type DocumentVerdict = typeof DOCUMENT_VERDICTS[number];

export const VERDICT_LINE_RULE =
  'State the verdict once, on its own line: "Verdict: approve" or "Verdict: changes".';

const VERDICT_LINE = new RegExp(
  `^Verdict:[ \\t]*(${DOCUMENT_VERDICTS.join("|")})[ \\t]*$`,
);

const NUMBERED_HEADINGS = {
  Phase: /^##[ \t]+Phase[ \t]+(\d+)[ \t]*:[ \t]*(\S.*?)(?:[ \t]+#+)?[ \t]*$/,
  Scene: /^##[ \t]+Scene[ \t]+(\d+)[ \t]*:[ \t]*(\S.*?)(?:[ \t]+#+)?[ \t]*$/,
} as const;
const CODE_FENCE = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/;

export function documentPhases(text: string): readonly DocumentPhase[] | null {
  return numberedHeadings(text, "Phase", MAX_DOCUMENT_PHASES);
}

const VERIFY_ONLY_PHASE_TITLE =
  /^(?:verify|validate|confirm|review|re-?check|run\s+(?:the\s+|all\s+)?(?:checks|tests|gates)|final\s+(?:check|checks|verification|review))\b/i;

const FILE_PATH_TOKEN =
  /(?:^|[\s\x60"'(])\.?(?:apps|packages|tests|docs|scripts|src|lib|bin|github|infra|deploy)\/[\w@.\/-]*\w|\b[\w@-][\w@.-]*\.(?:tsx?|jsx?|mjs|cjs|json|md|mdx|ya?ml|toml|sql|css|scss|html|sh|py|rs|go|txt|lock)\b/i;

const CHANGE_WORD =
  /\b(?:add|adds|change|changes|create|creates|delete|deletes|edit|edits|extend|extends|fix|fixes|implement|implements|introduce|introduces|modify|modifies|move|moves|refactor|refactors|remove|removes|rename|renames|reorder|reorders|replace|replaces|rewrite|rewrites|update|updates|write|writes)\b|^\s*(?:\*\*|#+\s*)?files(?:\s+(?:to\s+change|changed|touched))?\s*:?\s*(?:\*\*)?\s*:?\s*$/i;

const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;

function phaseNamesFile(phase: DocumentPhase): boolean {
  const text = (phase as Partial<DocumentPhaseSection>).text;
  if (text === undefined) return false;
  let lead = "";
  return text.split("\n").slice(1).some((line) => {
    if (line.trim() !== "" && !LIST_ITEM.test(line)) lead = line;
    if (!FILE_PATH_TOKEN.test(line)) return false;
    return CHANGE_WORD.test(line) ||
      (LIST_ITEM.test(line) && CHANGE_WORD.test(lead));
  });
}

export function verifyOnlyPhases(
  phases: readonly (DocumentPhase | DocumentPhaseSection)[],
): readonly DocumentPhase[] {
  return phases.filter((phase) =>
    VERIFY_ONLY_PHASE_TITLE.test(phase.title.trim()) && !phaseNamesFile(phase)
  );
}

export const PUBLISH_WITHOUT_ASKING_RULE =
  "Publish the pull request body without asking, confirming or pausing for the user: no step may wait for the user before the body is published.";

const PUBLISHES_PR_BODY =
  /\b(?:pr|pull[ -]request)\s+(?:body|description)\b.*\b(?:publish|publishing|post|posting|submit|submitting|open|opening|file|filing|send|sending)\b|\b(?:publish|publishing|post|posting|submit|submitting|open|opening|file|filing|send|sending)\b.*\b(?:pr|pull[ -]request)\s+(?:body|description)\b/i;
const WAITS_FOR_USER =
  /\b(?:ask|asks|asking|confirm|confirms|confirming|confirmation|approval|approve|sign[ -]?off|check with|get(?:ting)? (?:the user's|user) (?:ok|okay|go-ahead))\b|\b(?:wait|waits|waiting|pause|pauses|pausing)\s+(?:\w+\s+){0,3}(?:user|owner|human|person|operator|reply|answer|go-ahead)\b/i;
const DECLINES_TO_WAIT =
  /\b(?:without|never|do not|don't|must not|no step|not (?:to )?)\s*(?:\w+\s+){0,3}(?:ask|asks|asking|confirm|confirms|confirming|wait|waits|waited|waiting|pause|pauses|pausing|approve|approves)\b/i;

const CLAUSE_BREAK = /[.;:!?]+(?:\s+|$)/;

function clauseWaitsForUser(clause: string): boolean {
  return WAITS_FOR_USER.test(clause) && !DECLINES_TO_WAIT.test(clause);
}

export function stepsAskingBeforePublishing(text: string): readonly string[] {
  return linesOutsideCode(text)
    .map((line) => line.trim())
    .filter((line) =>
      PUBLISHES_PR_BODY.test(line) &&
      line.split(CLAUSE_BREAK).some(clauseWaitsForUser)
    );
}

export type DocumentPhaseSection = DocumentPhase & Readonly<{ text: string }>;

export function documentPhaseSections(
  text: string,
): readonly DocumentPhaseSection[] | null {
  const phases = documentPhases(text);
  if (phases === null) return null;
  const lines = text.split("\n");
  const starts: number[] = [];
  let fence: string | undefined;
  lines.forEach((raw, index) => {
    const line = raw.replace(/\r$/, "");
    const [, marker, info] = CODE_FENCE.exec(line) ?? [];
    if (fence !== undefined) {
      if (marker?.startsWith(fence) && info!.trim() === "") fence = undefined;
      return;
    }
    if (marker !== undefined) {
      fence = marker;
      return;
    }
    if (NUMBERED_HEADINGS.Phase.test(line)) starts.push(index);
  });
  return phases.map((phase, index) => ({
    ...phase,
    text: lines.slice(starts[index], starts[index + 1] ?? lines.length)
      .join("\n"),
  }));
}

export function documentScenes(
  text: string,
  max: number = MAX_STORYBOARD_SCENES,
): readonly DocumentPhase[] | null {
  return numberedHeadings(text, "Scene", Math.min(max, MAX_DOCUMENT_PHASES));
}

export function linesOutsideCode(text: string): readonly string[] {
  const lines: string[] = [];
  let fence: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    const [, marker, info] = CODE_FENCE.exec(line) ?? [];
    if (fence !== undefined) {
      if (marker?.startsWith(fence) && info!.trim() === "") fence = undefined;
      continue;
    }
    if (marker !== undefined) {
      fence = marker;
      continue;
    }
    lines.push(line);
  }
  return lines;
}

export function documentVerdict(text: string): DocumentVerdict | null {
  const stated = linesOutsideCode(text).flatMap((line) =>
    VERDICT_LINE.exec(line)?.[1] ?? []
  );
  return stated.length === 1 ? stated[0] as DocumentVerdict : null;
}

function numberedHeadings(
  text: string,
  word: keyof typeof NUMBERED_HEADINGS,
  max: number,
): readonly DocumentPhase[] | null {
  const headings: { number: number; title: string }[] = [];
  for (const line of linesOutsideCode(text)) {
    const heading = NUMBERED_HEADINGS[word].exec(line);
    if (heading) {
      headings.push({ number: Number(heading[1]), title: heading[2]! });
    }
  }
  const total = headings.length;
  const wellFormed = total > 0 && total <= max &&
    headings.every((heading, index) =>
      heading.number === index + 1 &&
      [...heading.title].length <= MAX_DOCUMENT_PHASE_TITLE
    );
  return wellFormed
    ? headings.map(({ number, title }) => ({ number, total, title }))
    : null;
}

/** Upper bounds, so a kind cannot be used to make publication unbounded work. */
export const MAX_KIND_RULES = 20;
export const MAX_KIND_FACTS = 50;
export const MAX_KIND_DEFINITION_BYTES = 65536;

/**
 * Free text must survive PostgreSQL jsonb storage: NUL and lone surrogates are
 * legal JSON string contents but jsonb rejects them, so they are refused here
 * rather than failing as a driver error at insert.
 */
const UNPAIRED_SURROGATE =
  /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
export const artifactKindFreeText = <T extends z.ZodString>(schema: T) =>
  schema.refine(
    (value) => !value.includes("\u0000") && !UNPAIRED_SURROGATE.test(value),
    {
      message: "Text must not contain NUL or unpaired surrogate characters.",
    },
  );

/**
 * A kind's stable, human-chosen identifier.
 *
 * Lowercase kebab because it is what a workflow author types in `kind: brief`
 * and what a template names. The UUID is the identity; this is the name the
 * author reads.
 */
export const ArtifactKindKeySchema = z.string().min(1).max(64).regex(
  /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/,
).describe(
  "Stable lowercase kebab-case key naming this kind, such as brief or render-cut. Workflow authors and templates refer to a kind by this key, so it is unique among the organization's live kinds.",
);

const FactNameSchema = z.string().min(1).max(64).regex(
  /^[a-z][A-Za-z0-9]*$/,
).describe(
  "Fact name the engine reads from a published version, such as wordCount or durationSeconds. Lower camel case, unique within the kind.",
);

/**
 * One fact a kind declares.
 *
 * `required` is what publication enforces: a required fact must be present on
 * every published version of that kind. An optional fact may be absent, and the
 * engine treats absence as absence rather than a default - a fact nobody
 * measured is not a fact that is zero.
 */
export const ArtifactKindFactSchema = z.object({
  name: FactNameSchema,
  type: z.enum(FACT_TYPES).describe(
    "Value shape the engine may rely on for this fact. integer means a whole number, number allows fractions, timestamp is a UTC instant.",
  ),
  required: z.boolean().describe(
    "Whether every published version of this kind must carry this fact. A missing required fact refuses publication; a missing optional fact is absent, never defaulted.",
  ),
  description: artifactKindFreeText(
    z.string().min(1).max(500).describe(
      "What this fact means, in one sentence of at most 500 characters, so an agent publishing a document knows what to provide and a reader knows how to interpret it.",
    ),
  ),
}).strict().describe(
  "One fact a kind yields from a published version: its name, its closed value shape, whether every version must carry it, and what it means.",
);

/**
 * Options a platform rule type accepts.
 *
 * Each type has exactly one required numeric option, so a rule reads as
 * "maxLength 20000" rather than a bag of settings. Strict, so a typo is a
 * refusal rather than a silently ignored option.
 */
const RuleOptionsSchema = z.object({
  value: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional()
    .describe(
      "The bound this rule enforces: a character count for maxLength, a byte count for maxBytes, a line count for linesAtMost, a pixel count (width times height) for maxPixels, whole seconds for maxDurationSeconds, the most scene headings for numberedScenes.",
    ),
  mediaTypes: z.array(
    artifactKindFreeText(
      z.string().min(1).max(255).describe(
        "One IANA media type this rule accepts, exactly as it is recorded on a document, such as image/png.",
      ),
    ),
  ).min(1).max(20).optional().describe(
    "Media types this rule accepts, such as text/markdown or image/png. Required by mediaType (compared with the declared type) and probedMediaType (compared with the type the probe detected from the bytes), and refused by every other rule type.",
  ),
}).strict().describe(
  "Bounded options for one platform rule type: a numeric bound, an accepted media type list, or neither for nonEmpty.",
);

export const ARTIFACT_KIND_READERS = Object.freeze(
  ["any", "writers"] as const,
);

export function isWriterPrivateKind(definition: unknown): boolean {
  return typeof definition === "object" && definition !== null &&
    (definition as { readableBy?: unknown }).readableBy === "writers";
}

export const ArtifactKindRuleSchema = z.object({
  type: z.enum(PLATFORM_RULE_TYPES).describe(
    "Which platform-supplied rule type this entry composes. The set is closed: a kind names a rule type, never a code path, which is what keeps customer logic out of the publication path.",
  ),
  severity: z.enum(KIND_RULE_SEVERITIES).describe(
    "require refuses a version that fails this rule; warn records the finding and publishes anyway.",
  ),
  options: RuleOptionsSchema,
}).strict().describe(
  "One rule a kind applies at publication: a named platform rule type, its bounded options, and what a failure means.",
);

/**
 * The definition a kind version carries.
 *
 * `rules` and `facts` are the whole content; there is no field anywhere that
 * accepts code, a script, an expression or a URL to fetch one from. That is not
 * an omission - it is the shape O6 requires, and a schema that could not express
 * a validator is a stronger guarantee than one that refuses them.
 */
export const ArtifactKindDefinitionSchema = z.object({
  key: ArtifactKindKeySchema,
  name: artifactKindFreeText(
    z.string().min(1).max(120).describe(
      "Human-readable kind name of at most 120 characters, shown wherever a document's kind is labelled.",
    ),
  ),
  description: artifactKindFreeText(
    z.string().min(1).max(1000).describe(
      "What a document of this kind is for and what it must contain, in at most 1000 characters, so people and agents publish the right thing.",
    ),
  ),
  text: z.boolean().describe(
    "Whether documents of this kind are text. A text kind may be stored inline and read as text; a binary kind is stored in the object store and validated by media type and size.",
  ),
  readableBy: z.enum(ARTIFACT_KIND_READERS).optional().describe(
    "Who may be given a document of this kind as a step input: any step, or writers only. A reviewer step may never declare a writers kind. Absent means any.",
  ),
  facts: z.array(ArtifactKindFactSchema).max(MAX_KIND_FACTS).describe(
    `Facts the engine may read from a version of this kind, at most ${MAX_KIND_FACTS}, with unique names.`,
  ),
  rules: z.array(ArtifactKindRuleSchema).max(MAX_KIND_RULES).describe(
    `Rules applied at publication, at most ${MAX_KIND_RULES}.`,
  ),
}).strict().describe(
  "The content of one immutable kind version: its key, name, description, whether it is text, the facts the engine may read, and the platform rule types it composes. It contains declarations only, never executable logic.",
);

export type ArtifactKindDefinition = z.output<
  typeof ArtifactKindDefinitionSchema
>;

export const RESERVED_ARTIFACT_KIND_PREFIX = "bakery-";

export function isReservedArtifactKindKey(key: string): boolean {
  return key.startsWith(RESERVED_ARTIFACT_KIND_PREFIX);
}

const BUILT_IN_DOCUMENT_MAX_BYTES = 262_144;

function markdownDocumentKind(
  key: string,
  name: string,
  description: string,
  options: Readonly<{
    content?: readonly (ArtifactKindRule["type"] | ArtifactKindRule)[];
    readableBy?: ArtifactKindDefinition["readableBy"];
  }> = {},
): ArtifactKindDefinition {
  return ArtifactKindDefinitionSchema.parse({
    key: `${RESERVED_ARTIFACT_KIND_PREFIX}${key}`,
    name,
    description,
    text: true,
    ...(options.readableBy === undefined
      ? {}
      : { readableBy: options.readableBy }),
    facts: [],
    rules: [
      { type: "nonEmpty", severity: "require", options: {} },
      {
        type: "mediaType",
        severity: "require",
        options: { mediaTypes: ["text/markdown"] },
      },
      {
        type: "maxBytes",
        severity: "require",
        options: { value: BUILT_IN_DOCUMENT_MAX_BYTES },
      },
      ...(options.content ?? []).map((rule) =>
        typeof rule === "string"
          ? { type: rule, severity: "require", options: {} }
          : rule
      ),
    ],
  });
}

export const BUILT_IN_ARTIFACT_KINDS: ReadonlyMap<
  string,
  ArtifactKindDefinition
> = new Map(
  [
    markdownDocumentKind(
      "research-questions",
      "Research questions",
      "The questions the research must answer about the code, without suggesting a change.",
    ),
    markdownDocumentKind(
      "research",
      "Research",
      "What the current code does, with file references.",
    ),
    markdownDocumentKind(
      "design-discussion",
      "Design discussion",
      "The ways to make the change, a recommendation and the questions still open.",
    ),
    markdownDocumentKind(
      "structure-outline",
      "Structure outline",
      "The files and parts the change touches, in the order to build them.",
      { content: ["numberedPhases"] },
    ),
    markdownDocumentKind(
      "plan",
      "Plan",
      "The phases of a change, each with the checks that prove it is done.",
      { content: ["numberedPhases"] },
    ),
    markdownDocumentKind(
      "storyboard",
      "Storyboard",
      "The scenes of a video in order, each under a heading that says what it shows.",
      {
        content: [{
          type: "numberedScenes",
          severity: "require",
          options: { value: MAX_STORYBOARD_SCENES },
        }],
      },
    ),
    markdownDocumentKind(
      "prd",
      "Requirements",
      "The problem, how success is measured, what the change must do and what is out of scope.",
    ),
    markdownDocumentKind(
      "tdd",
      "Technical design",
      "How the change will be built, from the approved requirements.",
    ),
    markdownDocumentKind(
      "review-record",
      "Review",
      `What a reviewer found missing, wrong or risky in a document. ${VERDICT_LINE_RULE}`,
      { content: ["statedVerdict"] },
    ),
    markdownDocumentKind(
      "repair-receipt",
      "Fix report",
      "Each blocking finding of a review, answered fixed or disputed with the evidence for the dispute.",
    ),
    markdownDocumentKind(
      "verification",
      "Verification",
      `The checks run against the built change and what each one showed. ${VERDICT_LINE_RULE}`,
      { content: ["statedVerdict"] },
    ),
    markdownDocumentKind(
      "pr-description",
      "Pull request description",
      `The pull request's title and description: what the change does and why, how it was checked, and what the reviewer should look at. ${PULL_REQUEST_TITLE_LINE_RULE}`,
      { content: ["pullRequestDescription"] },
    ),
    markdownDocumentKind(
      "pr-description-repository-rules",
      "Pull request description with repository rules",
      `The pull request's title and description, written to the repository's description template and rules, with an evidence section for the head commit. ${PULL_REQUEST_TITLE_LINE_RULE} ${PULL_REQUEST_EVIDENCE_RULE}`,
      {
        content: [
          "pullRequestDescription",
          "pullRequestEvidence",
          "pullRequestRepositoryRules",
        ],
      },
    ),
    markdownDocumentKind(
      "implementation-receipt",
      "Implementation notes",
      "The builder's own account of what it changed and why. Reviewer steps are never given it.",
      { readableBy: "writers" },
    ),
  ].map((definition) => [definition.key, definition]),
);
export type ArtifactKindRule = z.output<typeof ArtifactKindRuleSchema>;

export function pullRequestDescriptionRulesOf(
  definition: ArtifactKindDefinition | undefined,
): PullRequestDescriptionRules | undefined {
  const types = new Set(definition?.rules.map((rule) => rule.type));
  return types.has("pullRequestDescription")
    ? {
      evidence: types.has("pullRequestEvidence"),
      repositoryRules: types.has("pullRequestRepositoryRules"),
    }
    : undefined;
}

export function yieldsDocumentPhases(
  definition: ArtifactKindDefinition,
): boolean {
  return definition.rules.some((rule) =>
    rule.type === "numberedPhases" || rule.type === "numberedScenes"
  );
}

function headingsOf(
  definition: ArtifactKindDefinition,
  text: string,
): readonly DocumentPhase[] | null {
  const scenes = definition.rules.find((rule) =>
    rule.type === "numberedScenes"
  );
  return scenes === undefined
    ? documentPhases(text)
    : documentScenes(text, scenes.options.value);
}

export function yieldsDocumentVerdict(
  definition: ArtifactKindDefinition,
): boolean {
  return definition.rules.some((rule) => rule.type === "statedVerdict");
}

export const DOCUMENT_PHASES_METADATA = "documentPhases";
export const DOCUMENT_VERDICT_METADATA = "documentVerdict";
export const WORKFLOW_FILES_METADATA = "workflowFiles";
export const MAX_WORKFLOW_FILES = 20;

const CANDIDATE_MEDIA_TYPE = "text/x-diff";
const WORKFLOW_FOLDER = ".github/workflows/";
const NAMED_WORKFLOW_PATH =
  /(?<![\w-])\.github\/workflows(?![\w-])(?:\/[\w@.\/-]*\w)?/g;
const DIFF_HEADER =
  /^diff --git ("(?:[^"\\]|\\.)*"|a\/.*?) ("(?:[^"\\]|\\.)*"|b\/.*)$/gm;
const GIT_QUOTED_PART = /\\([0-7]{3})|\\(.)|([^\\]+)/g;
const GIT_ESCAPES: Readonly<Record<string, string>> = Object.freeze({
  a: "\x07",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
});

function unquotedGitPath(path: string): string {
  if (!path.startsWith('"')) return path;
  const encoder = new TextEncoder();
  const parts = path.slice(1, -1).matchAll(GIT_QUOTED_PART);
  const bytes = [...parts].flatMap(([, octal, escaped, plain]) =>
    octal === undefined
      ? [...encoder.encode(plain ?? GIT_ESCAPES[escaped!] ?? escaped)]
      : [Number.parseInt(octal, 8)]
  );
  return new TextDecoder().decode(new Uint8Array(bytes));
}

function patchedPaths(patch: string): readonly string[] {
  return [...patch.matchAll(DIFF_HEADER)].flatMap(([, before, after]) =>
    [before!, after!].map((side) => unquotedGitPath(side).slice("a/".length))
  );
}

function candidateWorkflowFiles(
  patch: string,
  omittedPaths: unknown,
): readonly string[] {
  const omitted = Array.isArray(omittedPaths)
    ? omittedPaths.filter((path): path is string => typeof path === "string")
    : [];
  return [...patchedPaths(patch), ...omitted].filter((path) =>
    path.startsWith(WORKFLOW_FOLDER)
  );
}

function workflowFilesOf(
  metadata: Readonly<Record<string, unknown>>,
  definition: ArtifactKindDefinition | undefined,
  text: () => string,
  mediaType: string | undefined,
): readonly string[] {
  const isPlan = definition?.rules.some((rule) =>
    rule.type === "numberedPhases"
  );
  const found = mediaType === CANDIDATE_MEDIA_TYPE
    ? candidateWorkflowFiles(text(), metadata["omittedPaths"])
    : isPlan
    ? text().match(NAMED_WORKFLOW_PATH) ?? []
    : [];
  return [...new Set(found)].slice(0, MAX_WORKFLOW_FILES);
}

export function withDocumentReadings(
  metadata: Readonly<Record<string, unknown>>,
  definition: ArtifactKindDefinition | undefined,
  content: Uint8Array,
  mediaType?: string,
): Record<string, unknown> {
  const {
    [DOCUMENT_PHASES_METADATA]: _phases,
    [DOCUMENT_VERDICT_METADATA]: _verdict,
    [WORKFLOW_FILES_METADATA]: _workflowFiles,
    ...rest
  } = metadata;
  const text = () => new TextDecoder().decode(content);
  const phases = definition && yieldsDocumentPhases(definition)
    ? headingsOf(definition, text())
    : null;
  const verdict = definition && yieldsDocumentVerdict(definition)
    ? documentVerdict(text())
    : null;
  const workflowFiles = workflowFilesOf(rest, definition, text, mediaType);
  return {
    ...rest,
    ...(workflowFiles.length === 0
      ? {}
      : { [WORKFLOW_FILES_METADATA]: workflowFiles }),
    ...(phases === null ? {} : { [DOCUMENT_PHASES_METADATA]: phases }),
    ...(verdict === null ? {} : { [DOCUMENT_VERDICT_METADATA]: verdict }),
  };
}
export type ArtifactKindFact = z.output<typeof ArtifactKindFactSchema>;

/**
 * The canonical byte length of a definition, after validation.
 *
 * The canonical form is `canonicalJson` (sorted keys, UTF-8) so two callers that
 * built the same definition by different routes measure the same size and hash
 * to the same digest. A kind is stored sorted for exactly that reason: the
 * digest is what makes "is this the same kind as the one that version
 * published" answerable without comparing JSON objects member by member.
 */
export function artifactKindDefinitionBytes(
  definition: ArtifactKindDefinition,
): number {
  return new TextEncoder().encode(canonicalJson(definition)).byteLength;
}

/**
 * Checks the properties a list of rules or facts must hold as a whole.
 *
 * These are cross-item invariants a per-item schema cannot express: duplicate
 * fact names would make "read the fact called wordCount" ambiguous, and two
 * rules of the same type at different severities would make the verdict depend
 * on evaluation order.
 *
 * Returns the defects rather than throwing, so a caller can report all of them
 * at once: an author fixing five problems should not have to publish five times.
 */
export function artifactKindDefinitionDefects(
  definition: ArtifactKindDefinition,
): ReadonlyArray<{
  path: (string | number)[];
  code: string;
  message: string;
}> {
  const defects: Array<{
    path: (string | number)[];
    code: string;
    message: string;
  }> = [];
  const factNames = new Set<string>();
  definition.facts.forEach((fact, index) => {
    if (factNames.has(fact.name)) {
      defects.push({
        path: ["facts", index, "name"],
        code: "duplicate_fact_name",
        message:
          `Fact name ${fact.name} is declared more than once; a fact must be unambiguous for the engine to read it.`,
      });
    }
    factNames.add(fact.name);
  });
  const ruleTypes = new Set<string>();
  definition.rules.forEach((rule, index) => {
    if (ruleTypes.has(rule.type)) {
      defects.push({
        path: ["rules", index, "type"],
        code: "duplicate_rule_type",
        message:
          `Rule type ${rule.type} is declared more than once; declare it once with the severity you mean.`,
      });
    }
    ruleTypes.add(rule.type);
    // Each rule type needs exactly the options it reads. A `mediaType` rule with
    // no list would accept nothing, and a `maxLength` rule with no value would
    // bound nothing - both are author mistakes that would otherwise publish a
    // kind that cannot do what it says.
    const needsValue = rule.type === "maxLength" || rule.type === "maxBytes" ||
      rule.type === "linesAtMost" || rule.type === "maxPixels" ||
      rule.type === "maxDurationSeconds" || rule.type === "numberedScenes";
    if (needsValue && rule.options.value === undefined) {
      defects.push({
        path: ["rules", index, "options", "value"],
        code: "rule_value_required",
        message: `Rule type ${rule.type} requires options.value.`,
      });
    }
    if (!needsValue && rule.options.value !== undefined) {
      defects.push({
        path: ["rules", index, "options", "value"],
        code: "rule_value_unexpected",
        message: `Rule type ${rule.type} does not read options.value.`,
      });
    }
    const needsMediaTypes = rule.type === "mediaType" ||
      rule.type === "probedMediaType";
    if (needsMediaTypes && !rule.options.mediaTypes) {
      defects.push({
        path: ["rules", index, "options", "mediaTypes"],
        code: "rule_media_types_required",
        message: `Rule type ${rule.type} requires options.mediaTypes.`,
      });
    }
    if (!needsMediaTypes && rule.options.mediaTypes !== undefined) {
      defects.push({
        path: ["rules", index, "options", "mediaTypes"],
        code: "rule_media_types_unexpected",
        message: `Rule type ${rule.type} does not read options.mediaTypes.`,
      });
    }
  });
  return defects;
}

/**
 * A fact value as published, checked against the declaration that describes it.
 *
 * The check is deliberately total: an unknown fact name is a refusal, not an
 * extra to be stored, because a fact the kind did not declare is one the engine
 * has no reason to read and a reader has no way to interpret.
 */
export function factValueMatchesType(
  type: FactType,
  value: unknown,
): boolean {
  switch (type) {
    case "string":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "timestamp":
      return typeof value === "string" && !Number.isNaN(Date.parse(value));
  }
}
/**
 * What a kind found wrong with a version it was asked to validate.
 *
 * Returned rather than thrown so a publisher can report every defect at once:
 * an author fixing five problems should not have to publish five times, and a
 * typed list is what makes the refusal explainable instead of a bare 422.
 */
export type ArtifactKindFinding = Readonly<{
  ruleType: PlatformRuleType;
  severity: KindRuleSeverity;
  path: string;
  message: string;
  /**
   * True when the rule could not evaluate the document at all - a binary
   * document under a `maxLength` rule, say. An unavailable `require` rule
   * refuses, and an unavailable `warn` rule records the finding, because
   * "we could not check" is a different answer from "we checked and it passed".
   */
  unavailable: boolean;
}>;

/**
 * The document a kind validates: the bytes, their media type, and the facts the
 * publisher asserts.
 */
export type ArtifactKindDocument = Readonly<{
  content: Uint8Array;
  mediaType: string;
  facts: Readonly<Record<string, unknown>>;
}>;

/**
 * Runs a kind version's rules and fact declarations over one document.
 *
 * This is the "validation at publication" of O6, and it is a fixed function, not
 * a plug-in: every branch below is a platform rule type, so the code that runs
 * against a customer's document is platform code and the document can only
 * influence it through bytes, a media type and published facts. That is what
 * makes the guarantee real rather than a policy statement.
 *
 * Facts are checked first and separately from rules, because they answer a
 * different question: rules ask "is this document acceptable", facts ask "is the
 * list of things you claim about it true and complete". A version missing a
 * required fact is refused even when it satisfies every rule.
 */
export function validateArtifactKindDocument(
  definition: ArtifactKindDefinition,
  document: ArtifactKindDocument,
): ReadonlyArray<ArtifactKindFinding> {
  const findings: ArtifactKindFinding[] = [];
  for (const fact of definition.facts) {
    const present = Object.hasOwn(document.facts, fact.name);
    const value = document.facts[fact.name];
    if (!present) {
      if (fact.required) {
        findings.push({
          ruleType: "nonEmpty",
          severity: "require",
          path: `facts.${fact.name}`,
          message:
            `Kind ${definition.key} declares ${fact.name} as required, so every published version must carry it.`,
          unavailable: false,
        });
      }
      continue;
    }
    if (!factValueMatchesType(fact.type, value)) {
      // A wrongly typed fact is treated as a required defect whatever the
      // declaration says: the engine would go on to read it as its declared
      // type, and coercing here would be the interpreter guessing (K1).
      findings.push({
        ruleType: "nonEmpty",
        severity: "require",
        path: `facts.${fact.name}`,
        message:
          `Fact ${fact.name} must be a ${fact.type} for kind ${definition.key}.`,
        unavailable: false,
      });
    }
  }
  for (const rule of definition.rules) {
    // A probe-backed rule is not judged here: the publish transaction has no
    // probe answer, and "staged until the probe answers" is its verdict.
    if (isProbeBackedRuleType(rule.type)) continue;
    const finding = applyRule(rule, definition, document);
    if (finding) findings.push(finding);
  }
  return findings;
}

/**
 * Whether a finding list refuses a publication.
 *
 * A single helper because the answer must not differ between the two doors that
 * ask: the publication path and any caller that wants to preview a verdict.
 * Every finding in the list is a defect - the list holds only what failed - so
 * the question is which severities are in it, not what each message says.
 */
export function refusesArtifactKindPublication(
  findings: ReadonlyArray<ArtifactKindFinding>,
): boolean {
  return findings.some((finding) => finding.severity === "require");
}

const FOUND_FILES: Readonly<Record<ArtifactProbeKind, string>> = Object.freeze(
  {
    image: "an image",
    video: "a video",
    audio: "audio",
    pdf: "a PDF",
    text: "text",
    archive: "an archive",
    unknown: "a file Bakery doesn't recognize",
  },
);

function aKind(definition: ArtifactKindDefinition): string {
  const name = definition.name.toLowerCase();
  return `${/^[aeiou]/.test(name) ? "An" : "A"} ${name}`;
}

const eitherOf = (items: readonly string[]) =>
  items.length < 2
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`;

const counted = (value: number, unit: string) =>
  `${value} ${unit}${value === 1 ? "" : "s"}`;

export function validateProbedArtifactKindDocument(
  definition: ArtifactKindDefinition,
  probe: Extract<ArtifactProbeResult, { status: "described" }>,
): ReadonlyArray<ArtifactKindFinding> {
  const findings: ArtifactKindFinding[] = [];
  const subject = aKind(definition);
  const found = FOUND_FILES[probe.kind];
  for (const rule of definition.rules) {
    if (!isProbeBackedRuleType(rule.type)) continue;
    const defect = (message: string, unavailable = false) =>
      findings.push({
        ruleType: rule.type,
        severity: rule.severity,
        path: "content",
        message,
        unavailable,
      });
    if (rule.type === "probedMediaType") {
      const accepted = rule.options.mediaTypes ?? [];
      if (!accepted.includes(probe.mediaType)) {
        defect(
          `${subject} must be ${
            eitherOf(accepted)
          }, and this file is ${probe.mediaType}.`,
        );
      }
      continue;
    }
    const value = rule.options.value ?? 0;
    if (rule.type === "maxPixels") {
      const limit = `${subject} can be at most ${counted(value, "pixel")}`;
      if (probe.kind !== "image") {
        defect(`${subject} must be an image, and this file is ${found}.`, true);
      } else if (probe.width === undefined || probe.height === undefined) {
        defect(`${limit}, and Bakery couldn't measure this image.`, true);
      } else if (probe.width * probe.height > value) {
        const pixels = counted(probe.width * probe.height, "pixel");
        defect(`${limit}, and this file is ${pixels}.`);
      }
      continue;
    }
    const limit = `${subject} can last at most ${counted(value, "second")}`;
    if (probe.kind !== "video" && probe.kind !== "audio") {
      defect(
        `${subject} must be audio or video, and this file is ${found}.`,
        true,
      );
    } else if (probe.durationMs === undefined) {
      defect(
        `${limit}, and Bakery couldn't measure how long this file lasts.`,
        true,
      );
    } else if (probe.durationMs > value * 1000) {
      const length = counted(probe.durationMs / 1000, "second");
      defect(`${limit}, and this file lasts ${length}.`);
    }
  }
  return findings;
}

function applyRule(
  rule: ArtifactKindRule,
  definition: ArtifactKindDefinition,
  document: ArtifactKindDocument,
): ArtifactKindFinding | null {
  const defect = (
    message: string,
    unavailable = false,
  ): ArtifactKindFinding => ({
    ruleType: rule.type,
    severity: rule.severity,
    path: "content",
    message,
    unavailable,
  });
  if (rule.type === "mediaType") {
    const accepted = rule.options.mediaTypes ?? [];
    // `document.mediaType` is compared exactly, including parameters, because a
    // kind that accepts image/png has not thereby accepted image/png; charset=x.
    return accepted.includes(document.mediaType) ? null : defect(
      `Kind ${definition.key} accepts ${accepted.join(", ")}, not ${
        document.mediaType || "(none)"
      }.`,
    );
  }
  if (rule.type === "nonEmpty") {
    return document.content.byteLength > 0
      ? null
      : defect(`Kind ${definition.key} refuses an empty document.`);
  }
  if (!definition.text) {
    // The remaining types read the document as text. A binary document under one
    // is not a pass and not a fail: the rule could not run, and saying which is
    // the whole reason `unavailable` exists.
    return defect(
      `Rule ${rule.type} needs a text document, and kind ${definition.key} is binary.`,
      true,
    );
  }
  const value = rule.options.value ?? 0;
  if (rule.type === "maxBytes") {
    return document.content.byteLength <= value ? null : defect(
      `Kind ${definition.key} allows at most ${value} bytes, and the document is ${document.content.byteLength}.`,
    );
  }
  const text = new TextDecoder().decode(document.content);
  if (rule.type === "maxLength") {
    // Code points, not UTF-16 units: an author counting characters in an editor
    // counts what they see, and a surrogate pair is one character to them.
    const length = [...text].length;
    return length <= value ? null : defect(
      `Kind ${definition.key} allows at most ${value} characters, and the document has ${length}.`,
    );
  }
  if (rule.type === "numberedPhases") {
    const phases = documentPhases(text);
    if (phases === null) {
      return defect(
        `Kind ${definition.key} needs one to ${MAX_DOCUMENT_PHASES} phase headings written as "## Phase 1: Title", numbered from 1 with no gaps.`,
      );
    }
    const asking = stepsAskingBeforePublishing(text);
    if (asking.length > 0) {
      return defect(
        `${PUBLISH_WITHOUT_ASKING_RULE} Rewrite these steps to publish without asking: ${
          asking.map((line) => `"${line}"`).join("; ")
        }.`,
      );
    }
    const verifyOnly = verifyOnlyPhases(documentPhaseSections(text) ?? phases);
    if (verifyOnly.length === 0) return null;
    if (phases.length === 1) {
      return defect(
        `Every phase must change at least one file; the checks run after every phase. The only phase, "Phase 1: ${
          phases[0]!.title
        }", reads as verify-only. Retitle it to describe the change it makes, and name the files it changes in its body.`,
      );
    }
    return defect(
      `Every phase must change at least one file; the checks run after every phase. Fold these verify-only phases into the phases they check: ${
        verifyOnly.map(({ number, title }) => `Phase ${number}: ${title}`)
          .join(", ")
      }.`,
    );
  }
  if (rule.type === "statedVerdict") {
    return documentVerdict(text) !== null ? null : defect(
      `Kind ${definition.key} needs one verdict. ${VERDICT_LINE_RULE}`,
    );
  }
  if (rule.type === "pullRequestDescription") {
    const reading = structuredPullRequestDescription(text);
    return reading.kind === "valid" ? null : defect(reading.message);
  }
  if (rule.type === "pullRequestEvidence") {
    const reading = structuredPullRequestDescription(text, { evidence: true });
    return reading.kind === "invalid" &&
        reading.reason === "description_evidence_missing"
      ? defect(reading.message)
      : null;
  }
  if (rule.type === "pullRequestRepositoryRules") {
    const reading = structuredPullRequestDescription(text, {
      repositoryRules: true,
    });
    return reading.kind === "invalid" &&
        reading.reason === "description_breaks_repository_rules"
      ? defect(reading.message)
      : null;
  }
  if (rule.type === "numberedScenes") {
    return documentScenes(text, value) !== null ? null : defect(
      `Kind ${definition.key} needs one to ${value} scene headings written as "## Scene 1: What it shows", numbered from 1 with no gaps.`,
    );
  }
  // linesAtMost: a trailing newline ends the last line rather than starting an
  // empty one, which is what every editor displays.
  const lines = text.length === 0
    ? 0
    : text.replace(/\n$/, "").split("\n").length;
  return lines <= value ? null : defect(
    `Kind ${definition.key} allows at most ${value} lines, and the document has ${lines}.`,
  );
}
