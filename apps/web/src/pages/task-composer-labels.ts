import { createElement } from "react";
import type {
  TaskComposerLabels,
  TaskComposerSetupReason,
} from "@/components/new-task/composer-types";
import type { Translator } from "@bakery/i18n";
import { InlineRouterLink } from "../app/router-link.tsx";
import { LINK_SLOT, withLink } from "./with-link.tsx";
import { MAX_ATTACHMENTS } from "./task-attachments/attachments.ts";

/** The reasons whose fix is made in Projects, where the sentence links to it. */
const PROJECTS_REASONS: ReadonlySet<TaskComposerSetupReason> = new Set([
  "repository_archived",
  "application_archived",
  "no_active_profile",
]);

export const VIDEO_PRESET_ID = "video-factory";

export function isRepositoryFreePreset(presetId: string): boolean {
  return presetId === "content-factory" || presetId === VIDEO_PRESET_ID;
}

/** Every availability reason the contract defines, each with its own copy. */
export const SETUP_REASONS: readonly TaskComposerSetupReason[] = [
  "repository_archived",
  "application_archived",
  "no_active_profile",
  "coding_agent_unbound",
  "coding_agent_disabled",
  "coding_agent_unbilled",
  "coding_agent_capability_denied",
  "coding_agent_unpriced",
  "review_agent_unavailable",
  "repair_agent_unavailable",
  "profile_effect_denied",
  "required_check_missing",
  "default_writer_agent_unset",
  "default_writer_agent_unusable",
  "default_reviewer_agent_unset",
  "default_reviewer_agent_unusable",
  "budget_below_reservation",
  "budget_policy_unavailable",
  "media_connection_missing",
  "media_connection_ambiguous",
];

/** Display copy for a code-owned preset id; an unknown id shows its id. */
export function presetCopy(t: Translator, id: string) {
  switch (id) {
    case "fixed-coding":
      return {
        title: t("tasks.preset.fixedCoding.title"),
        description: t("tasks.preset.fixedCoding.description"),
      };
    case "fixed-coding-reviewed":
      return {
        title: t("tasks.preset.fixedCodingReviewed.title"),
        description: t("tasks.preset.fixedCodingReviewed.description"),
      };
    case "review-pull-request":
      return {
        title: t("tasks.preset.reviewPullRequest.title"),
        description: t("tasks.preset.reviewPullRequest.description"),
      };
    case "deliver-oneshot":
      return {
        title: t("tasks.preset.deliverOneshot.title"),
        description: t("tasks.preset.deliverOneshot.description"),
      };
    case "deliver-lean":
      return {
        title: t("tasks.preset.deliverLean.title"),
        description: t("tasks.preset.deliverLean.description"),
      };
    case "deliver-full":
      return {
        title: t("tasks.preset.deliverFull.title"),
        description: t("tasks.preset.deliverFull.description"),
      };
    case "deliver-prd":
      return {
        title: t("tasks.preset.deliverPrd.title"),
        description: t("tasks.preset.deliverPrd.description"),
      };
    case "content-factory":
      return {
        title: t("tasks.preset.contentFactory.title"),
        description: t("tasks.preset.contentFactory.description"),
      };
    case "video-factory":
      return {
        title: t("tasks.preset.videoFactory.title"),
        description: t("tasks.preset.videoFactory.description"),
      };
    default:
      return { title: id, description: undefined };
  }
}

type TargetSaves = Readonly<
  { name: string; revision: number; currentRevision: number }
>;

export function targetNote(
  t: Translator,
  { name, revision, currentRevision }: TargetSaves,
): string {
  return revision < currentRevision
    ? t("tasks.composer.target.olderNote", { name, number: revision })
    : t("tasks.composer.target.startNote", {
      name,
      number: currentRevision + 1,
    });
}

export function composerLabels(
  t: Translator,
  /** The smallest budget that works, already formatted, when the server says. */
  minimumBudget: string | null = null,
  repositoryFree = false,
  target: Readonly<{ saves: TargetSaves | null }> | null = null,
  videoBudget: string | null = null,
  savesOnly = false,
): TaskComposerLabels {
  const video = videoBudget !== null;
  const brief = target !== null
    ? t("tasks.composer.target.brief")
    : t(video ? "tasks.composer.videoBrief" : "tasks.composer.brief");
  const briefHint = target !== null
    ? t("tasks.composer.target.briefHint")
    : t(video ? "tasks.composer.videoBriefHint" : "tasks.composer.briefHint");
  return {
    form: t("tasks.composer.heading"),
    heading: t("tasks.composer.question"),
    intro: t("tasks.composer.intro"),
    placeholder: repositoryFree || target !== null
      ? briefHint
      : t("tasks.composer.placeholder"),
    description: t("tasks.composer.question"),
    brief,
    repository: t("tasks.composer.repository"),
    repositoryPlaceholder: t("tasks.composer.repositoryPlaceholder"),
    branch: t("tasks.composer.branch"),
    dropFiles: t("tasks.composer.drop.files"),
    dropMoreFiles: t("tasks.composer.drop.more"),
    browse: t("tasks.composer.drop.browse"),
    dropHint: t("tasks.composer.drop.hint", { count: MAX_ATTACHMENTS }),
    dropActive: t("tasks.composer.drop.active"),
    attachedList: t("tasks.composer.attach.list"),
    more: t("tasks.composer.more"),
    moreSummary: t("tasks.composer.moreSummary"),
    workflow: t("tasks.composer.preset"),
    workflowHelp: t("tasks.composer.workflow.help"),
    budget: t("tasks.composer.budget"),
    budgetHint: video
      ? t("tasks.composer.videoBudgetHint", { max: videoBudget })
      : t("tasks.composer.budgetHint"),
    submit: t(savesOnly ? "tasks.composer.save" : "tasks.composer.start"),
    submitting: t("tasks.composer.submitting"),
    retry: t("tasks.composer.retry"),
    discard: t("tasks.composer.discard"),
    loading: t("tasks.composer.loading"),
    empty: t("tasks.composer.empty"),
    offline: t("tasks.composer.offline"),
    reconnecting: t("tasks.composer.reconnecting"),
    unknown: t("tasks.composer.unknown"),
    conflict: t("tasks.composer.conflict"),
    forbidden: t(
      repositoryFree
        ? "tasks.composer.forbiddenAnywhere"
        : "tasks.composer.forbidden",
    ),
    error: t("tasks.composer.error"),
    setupHeading: t("tasks.composer.setupHeading"),
    setupNoWorkflow: t("tasks.composer.setupNoWorkflow"),
    setupUnknown: repositoryFree
      ? t("tasks.composer.setup.unknownOrganization")
      : withLink(
        t("tasks.composer.setup.unknown", { projects: LINK_SLOT }),
        projectsLink(t),
      ),
    setupRequired: Object.fromEntries(
      SETUP_REASONS.map((reason) => [
        reason,
        PROJECTS_REASONS.has(reason)
          ? withLink(
            t(`tasks.composer.setup.${reason}`, { projects: LINK_SLOT }),
            projectsLink(t),
          )
          : reason === "required_check_missing"
          ? withLink(
            t("tasks.composer.setup.required_check_missing", {
              rules: LINK_SLOT,
            }),
            createElement(
              InlineRouterLink,
              { to: "/settings/organization/repository-rules" },
              t("tasks.composer.setup.rulesPage"),
            ),
          )
          : reason === "budget_below_reservation" && minimumBudget !== null
          ? `${t(`tasks.composer.setup.${reason}`)} ${
            t("tasks.composer.budgetMinimum", { amount: minimumBudget })
          }`
          : reason.startsWith("default_")
          ? withLink(
            t(`tasks.composer.setup.${reason}`, { defaultAgents: LINK_SLOT }),
            createElement(
              InlineRouterLink,
              { to: "/settings/organization/default-agents" },
              t("tasks.composer.setup.defaultAgentsPage"),
            ),
          )
          : t(`tasks.composer.setup.${reason}`),
      ]),
    ) as TaskComposerLabels["setupRequired"],
  };
}

/** The link to the Projects page that the setup reasons put where they name it. */
function projectsLink(t: Translator) {
  return createElement(
    InlineRouterLink,
    { to: "/projects" },
    t("tasks.composer.setup.projectsPage"),
  );
}

/** The budget cap and shape the contract accepts (`RunCreate.budgetLimitUsd`). */
export function validBudget(value: string): boolean {
  const text = value.trim();
  return /^(?:0|[1-9][0-9]{0,2})(?:\.[0-9]{1,6})?$/.test(text) &&
    Number(text) <= 200;
}

/** Micro-USD of a decimal string, by integer math so no float rounds money. */
function microUsd(value: string): bigint {
  const [whole = "0", fraction = ""] = value.trim().split(".");
  return BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
}

/**
 * The setup reasons that apply to the budget the user typed. The server
 * computes `budget_below_reservation` for the preset's default budget, so the
 * composer replaces it with the same comparison against the typed budget and
 * the server's minimum. Unknown reasons stay first so they still render as
 * unknown; known reasons keep the SETUP_REASONS order.
 */
export function composerSetupReasons(
  serverReasons: readonly TaskComposerSetupReason[],
  budget: string,
  minimumBudgetLimitUsd: string | null,
): readonly TaskComposerSetupReason[] {
  const rest = serverReasons.filter((reason) =>
    reason !== "budget_below_reservation"
  );
  const below = minimumBudgetLimitUsd !== null && validBudget(budget) &&
    microUsd(budget) < microUsd(minimumBudgetLimitUsd);
  const known = new Set<TaskComposerSetupReason>(rest);
  if (below) known.add("budget_below_reservation");
  return [
    ...rest.filter((reason) => !SETUP_REASONS.includes(reason)),
    ...SETUP_REASONS.filter((reason) => known.has(reason)),
  ];
}
