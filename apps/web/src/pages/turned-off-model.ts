export type TurnedOffSentence = {
  readonly key: string;
  readonly agent?: string;
  readonly href?: string;
};

const DEFAULT_MODEL_REASONS: readonly string[] = [
  "default_writer_agent_unusable",
  "default_reviewer_agent_unusable",
];

const REPOSITORY_MODEL_REASON = "coding_agent_disabled";

function defaultModelsStep(isAdmin: boolean): TurnedOffSentence {
  return isAdmin
    ? {
      key: "issues.start.refused.chooseDefaultModel",
      href: "/settings/organization/default-agents",
    }
    : { key: "issues.start.refused.askDefaultModel" };
}

function repositoryModelStep(isAdmin: boolean): TurnedOffSentence {
  return {
    key: isAdmin
      ? "issues.start.refused.chooseRepositoryModel"
      : "issues.start.refused.askRepositoryModel",
  };
}

export function turnedOffModelSentences(
  reasons: readonly string[],
  modelName: string | null,
  isAdmin: boolean,
): readonly TurnedOffSentence[] {
  if (modelName === null) {
    return reasons[0] === REPOSITORY_MODEL_REASON
      ? [
        { key: "issues.start.refused.reason.coding_agent_disabled" },
        repositoryModelStep(isAdmin),
      ]
      : [];
  }
  const fromDefaults = reasons.some((reason) =>
    DEFAULT_MODEL_REASONS.includes(reason)
  );
  const fromRepository = reasons.includes(REPOSITORY_MODEL_REASON);
  if (!fromDefaults && !fromRepository) return [];
  return [
    { key: "issues.start.refused.agentOff", agent: modelName },
    ...(fromDefaults ? [defaultModelsStep(isAdmin)] : []),
    ...(fromRepository ? [repositoryModelStep(isAdmin)] : []),
  ];
}
