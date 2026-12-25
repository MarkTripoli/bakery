import { z } from "zod";
import {
  REPOSITORY_RULE_MODES,
  RepositoryRuleOverridesSchema,
} from "./repository-rules.ts";

export const REPOSITORY_FIXED_POLICY_ACTION_EFFECTS = Object.freeze(
  {
    "rpi.design": "artifact_only",
    "harness.implement": "workspace_revision",
    "harness.repair": "workspace_revision",
    "quality.check": "evidence_only",
    "delivery.merge_target": "workspace_revision",
    "review.independent": "review_evidence",
    "agent.freeform": "artifact_only",
    "mcp.discover": "projection_only",
    "task.brief": "artifact_only",
  } as const,
);

const policyId = z.string().min(1).max(100).regex(/^[a-z][a-z0-9._-]*$/)
  .describe("Stable fixed-policy command identity.");
const policyDigest = z.string().regex(/^[0-9a-f]{64}$/).describe(
  "Lowercase SHA-256 digest of canonical trusted checker configuration.",
);
const repositoryActionName = z.string().min(1).max(100).regex(
  /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)+$/,
).describe("Registered action name selected by a repository profile.");
const immutableAgentVersionId = z.uuid().describe(
  "Exact immutable agent-version identifier selected for an action.",
);
const RepositoryAgentBindingsSchema = z.record(
  repositoryActionName,
  immutableAgentVersionId,
).refine((bindings) => Object.keys(bindings).length <= 17, {
  message: "Repository profiles may bind at most 17 actions.",
}).describe(
  "Optional bounded action-to-immutable-agent-version selector map.",
);

export const RepositoryPolicyEffectSchema = z.enum([
  "artifact_only",
  "workspace_revision",
  "evidence_only",
  "review_evidence",
  "projection_only",
]).describe(
  "Finite effect class an admitted fixed-workflow action may produce.",
);

const RepositoryPolicyCommandSchema = z.object({
  id: policyId,
  argv: z.array(
    z.string().min(1).max(255).refine(
      (value) =>
        [...value].every((character) =>
          character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127
        ),
      "Command argument contains a control character.",
    ).describe(
      "One immutable command argument; argv is evidence and never shell text.",
    ),
  ).min(1).max(32).describe(
    "Exact fixed argv required by this policy command; no shell expansion.",
  ),
}).strict().describe("One immutable named repository command.");

const RepositoryPolicyDecisionSchema = z.object({
  commandId: policyId.describe(
    "Fixed command governed by this enforcement decision.",
  ),
  mode: z.enum(REPOSITORY_RULE_MODES).describe(
    "Guide supplies context, warn retains nonblocking evidence, and require blocks absent or failed evidence.",
  ),
}).strict().describe("One immutable guide, warn, or require decision.");

const RepositoryFixedPolicyCoreSchema = z.object({
  schemaVersion: z.literal(1).describe(
    "Fixed repository policy schema version.",
  ),
  commands: z.array(RepositoryPolicyCommandSchema).min(1).max(32).describe(
    "Unique fixed commands available to the repository check runner.",
  ),
  allowedEffects: z.array(RepositoryPolicyEffectSchema).min(1).max(5).describe(
    "Unique effect classes permitted for this repository profile.",
  ),
  lockedConfiguration: z.object({
    branches: z.literal(true).describe(
      "Branch boundary is immutable for this policy revision.",
    ),
    worktree: z.literal(true).describe(
      "Worktree boundary is immutable for this policy revision.",
    ),
    checker: z.literal(true).describe(
      "Trusted checker configuration cannot be supplied or weakened by a run, worker, or import.",
    ),
  }).strict().describe(
    "Configuration locks enforced by publication and every execution admission.",
  ),
  decisions: z.array(RepositoryPolicyDecisionSchema).min(1).max(32).describe(
    "Exactly one enforcement decision for each fixed command.",
  ),
}).strict().describe("Validated fields shared by draft and effective policy.");

type RepositoryFixedPolicyCore = z.output<
  typeof RepositoryFixedPolicyCoreSchema
>;

function validateRepositoryFixedPolicy(
  policy: RepositoryFixedPolicyCore,
  context: z.RefinementCtx,
): void {
  const commandIds = new Set<string>();
  policy.commands.forEach((command, index) => {
    if (commandIds.has(command.id)) {
      context.addIssue({
        code: "custom",
        path: ["commands", index, "id"],
        message: "Duplicate policy command identity.",
      });
    }
    commandIds.add(command.id);
  });
  const effects = new Set<string>();
  policy.allowedEffects.forEach((effect, index) => {
    if (effects.has(effect)) {
      context.addIssue({
        code: "custom",
        path: ["allowedEffects", index],
        message: "Duplicate allowed effect.",
      });
    }
    effects.add(effect);
  });
  const decisions = new Set<string>();
  policy.decisions.forEach((decision, index) => {
    if (!commandIds.has(decision.commandId)) {
      context.addIssue({
        code: "custom",
        path: ["decisions", index, "commandId"],
        message: "Decision references an unknown policy command.",
      });
    }
    if (decisions.has(decision.commandId)) {
      context.addIssue({
        code: "custom",
        path: ["decisions", index, "commandId"],
        message: "Duplicate policy command decision.",
      });
    }
    decisions.add(decision.commandId);
  });
  policy.commands.forEach((command, index) => {
    if (!decisions.has(command.id)) {
      context.addIssue({
        code: "custom",
        path: ["commands", index, "id"],
        message: "Every policy command requires one enforcement decision.",
      });
    }
  });
}

export const RepositoryFixedPolicyDraftSchema = RepositoryFixedPolicyCoreSchema
  .superRefine(validateRepositoryFixedPolicy)
  .describe(
    "Admin-authored fixed policy draft; trusted checker identity is server-derived after inspection.",
  );

export const RepositoryFixedPolicySchema = RepositoryFixedPolicyCoreSchema
  .extend({
    trustedChecker: z.object({
      kind: z.literal("repository-inspection").describe(
        "Server-owned checker authority; imports and workers cannot replace it.",
      ),
      configDigest: policyDigest,
    }).strict().describe(
      "Exact trusted checker configuration bound by server inspection.",
    ),
  }).strict().superRefine(validateRepositoryFixedPolicy).describe(
    "Effective immutable fixed repository policy with trusted checker digest.",
  );

const stillViewport = (name: string) =>
  z.object({
    width: z.number().int().min(320).max(3840).describe(
      `Width in CSS pixels of the ${name} still.`,
    ),
    height: z.number().int().min(320).max(4000).describe(
      `Height in CSS pixels of the ${name} still.`,
    ),
  }).strict().describe(`Window size of the ${name} still.`);

export const RepositoryStillsSettingsSchema = z.object({
  enabled: z.boolean().describe(
    "False turns the still capture off: the check step runs browser specs without a stills directory.",
  ),
  desktop: stillViewport("desktop").optional().describe(
    "Desktop window size; absent means 1440x900.",
  ),
  phone: stillViewport("phone").optional().describe(
    "Phone window size; absent means 390x844. The width must stay at most 743 so specs treat it as a phone.",
  ),
}).strict().refine(
  (settings) => settings.phone === undefined || settings.phone.width <= 743,
  { message: "The phone still width must be at most 743.", path: ["phone"] },
).refine(
  (settings) => settings.desktop === undefined || settings.desktop.width > 743,
  {
    message: "The desktop still width must be more than 743.",
    path: ["desktop"],
  },
).describe("Repository settings for the evidence stills of UI changes.");

export type RepositoryStillsSettings = z.output<
  typeof RepositoryStillsSettingsSchema
>;

export const REPOSITORY_TOOL_REQUIREMENTS_MAX = 16;

const DOTTED_VERSION_IN_TEXT = /\d+(?:\.\d+)+/;

export const RepositoryToolRequirementSchema = z.object({
  tool: z.string().min(1).max(64).regex(/^[a-z][a-z0-9._-]*$/).describe(
    "Name of a tool a machine reports in its inventory, such as git.",
  ),
  minimumVersion: z.string().min(1).max(32).regex(/^\d+(?:\.\d+){0,3}$/)
    .describe(
      "Lowest dotted version the repository's checks work with, such as 2.40.",
    ),
}).strict().describe(
  "One tool the repository's checks use and the lowest version they need.",
);

export type RepositoryToolRequirement = z.output<
  typeof RepositoryToolRequirementSchema
>;

export const RepositoryToolRequirementsSchema = z.array(
  RepositoryToolRequirementSchema,
).min(1).max(REPOSITORY_TOOL_REQUIREMENTS_MAX).refine(
  (requirements) =>
    new Set(requirements.map((requirement) => requirement.tool)).size ===
      requirements.length,
  { message: "Each tool may be listed once." },
).describe(
  "Lowest tool versions the repository's checks need, one entry per tool.",
);

export type ReportedToolVersion = Readonly<{
  tool: string;
  version: string;
}>;

export type ToolVersionShortfall = Readonly<{
  tool: string;
  minimumVersion: string;
  reportedVersion: string;
}>;

export function reportedToolVersion(text: string): string | null {
  return DOTTED_VERSION_IN_TEXT.exec(text)?.[0] ?? null;
}

function versionParts(version: string): number[] {
  return version.split(".").map(Number);
}

export function versionIsAtLeast(version: string, minimum: string): boolean {
  const left = versionParts(version);
  const right = versionParts(minimum);
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index++) {
    const have = left[index] ?? 0;
    const need = right[index] ?? 0;
    if (have !== need) return have > need;
  }
  return true;
}

export function toolVersionShortfalls(
  requirements: readonly RepositoryToolRequirement[],
  reported: readonly ReportedToolVersion[],
): ToolVersionShortfall[] {
  return requirements.flatMap((requirement) => {
    const found = reported.find((entry) => entry.tool === requirement.tool);
    const version = found === undefined
      ? null
      : reportedToolVersion(found.version);
    if (
      version === null ||
      versionIsAtLeast(version, requirement.minimumVersion)
    ) {
      return [];
    }
    return [{
      tool: requirement.tool,
      minimumVersion: requirement.minimumVersion,
      reportedVersion: version,
    }];
  });
}

export function toolVersionShortfallMessage(
  repository: string,
  shortfall: ToolVersionShortfall,
): string {
  return `Runs for ${repository} skip this machine: it has ${shortfall.tool} ${shortfall.reportedVersion}, but the repository needs ${shortfall.tool} ${shortfall.minimumVersion} or newer.`;
}

export function configToolRequirements(
  config: unknown,
): RepositoryToolRequirement[] {
  if (config === null || typeof config !== "object") return [];
  const parsed = RepositoryToolRequirementsSchema.safeParse(
    (config as { toolRequirements?: unknown }).toolRequirements,
  );
  return parsed.success ? parsed.data : [];
}

export function profileToolRequirements(
  repositoryProfile: unknown,
): RepositoryToolRequirement[] {
  if (repositoryProfile === null || typeof repositoryProfile !== "object") {
    return [];
  }
  return configToolRequirements(
    (repositoryProfile as { config?: unknown }).config,
  );
}

const RepositoryProfileBaseConfigSchema = z.object({
  workflow: z.object({
    kind: z.literal("fixed").describe(
      "Fixed workflow; no toolchain discovery.",
    ),
    affectedTestsCommandId: z.string().min(1).max(100).describe(
      "Id of a fixed policy command that runs the affected unit tests.",
    ).optional().describe(
      "Id of the fixed policy command that runs the affected unit tests for the changed files; when set, the check step uses it instead of built-in selection. Absent means built-in selection and leaves the profile digest unchanged.",
    ),
    stills: RepositoryStillsSettingsSchema.optional().describe(
      "Evidence stills a run takes when it changes visible UI. Absent means stills are on at desktop 1440x900 and phone 390x844, and leaves the profile digest unchanged.",
    ),
  }).strict().describe("Workflow selection."),
  branches: z.object({
    base: z.string().min(1).max(255).describe(
      "Base branch; every profile publish must match the repository default branch, and activation/default-branch changes validate the match.",
    ),
    allowedPatterns: z.array(
      z.string().min(1).max(255).describe(
        "Branch name or glob a run may create or update.",
      ),
    ).min(1).max(32).describe("Allowed branch patterns."),
  }).strict().describe("Branch boundary."),
  worktree: z.object({
    root: z.string().min(1).max(255).regex(
      /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$)).*$/,
    ).describe(
      "Relative worktree root; no absolute path and no '..' segment.",
    ),
  }).strict().describe("Worktree boundary."),
  toolRequirements: RepositoryToolRequirementsSchema.optional().describe(
    "Lowest tool versions the repository's checks need; dispatch skips a machine that reports an older version. Absent means no minimum and leaves the profile digest unchanged.",
  ),
}).strict().describe("Shared fixed-workflow repository profile fields.");

export const RepositoryProfileConfigSchema = RepositoryProfileBaseConfigSchema
  .extend({
    schemaVersion: z.literal(1).describe("Profile config schema version."),
    agentBindings: RepositoryAgentBindingsSchema.optional().describe(
      "Pinned agent selectors used only after an explicit step or workflow selector is absent.",
    ),
    fallbackAgentBindings: RepositoryAgentBindingsSchema.optional().describe(
      "Agent selectors by action whose model a step switches to on a quota stop, used only after a step or workflow fallback is absent; absent leaves the profile digest unchanged.",
    ),
    fixedPolicy: RepositoryFixedPolicyDraftSchema.optional().describe(
      "Optional fixed policy draft; profiles without one retain the legacy onboarding contract.",
    ),
    repositoryRules: RepositoryRuleOverridesSchema.optional().describe(
      "Optional explicit repository rule overrides layered over the organization rules; absent means the repository follows the organization baseline and the profile digest is unchanged.",
    ),
  }).strict().describe("Version 1 fixed-workflow repository profile config.");

export type RepositoryProfileConfig = z.output<
  typeof RepositoryProfileConfigSchema
>;
