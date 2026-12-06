const REASON_KEYS = {
  DELIVERY_TARGET_UNAVAILABLE: "tasks.run.stepReason.targetUnavailable",
  DELIVERY_REPOSITORY_MISMATCH: "tasks.run.stepReason.repositoryMismatch",
  DELIVERY_ENVIRONMENT_UNKNOWN: "tasks.run.stepReason.environmentUnknown",
  DELIVERY_ENVIRONMENT_MISMATCH: "tasks.run.stepReason.environmentMismatch",
  DELIVERY_RELEASE_UNKNOWN: "tasks.run.stepReason.releaseUnknown",
  DELIVERY_DEPLOY_REFUSED: "tasks.run.stepReason.deployRefused",
  DELIVERY_DEPLOY_FAILED: "tasks.run.stepReason.deployFailed",
  DELIVERY_DEPLOY_NOT_KNOWN: "tasks.run.stepReason.deploymentUnknown",
  DELIVERY_DEPLOYMENT_UNKNOWN: "tasks.run.stepReason.deploymentUnknown",
  DELIVERY_DEPLOY_NOT_STARTED: "tasks.run.stepReason.deployNotStarted",
  DELIVERY_NO_EVIDENCE: "tasks.run.stepReason.noEvidence",
  REPOSITORY_REQUIRED: "tasks.run.stepReason.repositoryRequired",
  PUBLISH_ARTIFACT_UNKNOWN: "tasks.run.stepReason.artifactUnknown",
  PUBLISH_ARTIFACT_MISMATCH: "tasks.run.stepReason.artifactMismatch",
  PUBLISH_ARTIFACT_OTHER_WORK_ITEM: "tasks.run.stepReason.artifactOtherTask",
  PUBLISH_ARTIFACT_NOT_CURRENT: "tasks.run.stepReason.artifactNotCurrent",
  WORKSPACE_FOLDER_TRASHED: "tasks.run.stepReason.folderTrashed",
  WORKSPACE_FOLDER_NOT_PERMITTED: "tasks.run.stepReason.folderNotPermitted",
  SPLIT_ACTOR_UNAVAILABLE: "tasks.run.stepReason.splitActor",
  SPLIT_PLAN_INVALID: "tasks.run.stepReason.planRefused",
  SPLIT_PLAN_FAILED: "tasks.run.stepReason.planFailed",
  SPLIT_PLAN_PARTIALLY_DELIVERED: "tasks.run.stepReason.planPartial",
  SPLIT_PLAN_CANCELED: "tasks.run.stepReason.planCanceled",
  SPLIT_PLAN_SUPERSEDED: "tasks.run.stepReason.planSuperseded",
  TAG_ACTOR_UNAVAILABLE: "tasks.run.stepReason.tagActor",
  TAG_RECIPIENT_UNKNOWN: "tasks.run.stepReason.tagRecipient",
  TAG_REFUSED: "tasks.run.stepReason.tagRefused",
  ATTEMPT_BUDGET_EXHAUSTED: "tasks.run.stepReason.attemptsUsed",
  WORKFLOW_STEP_BOUND_EXHAUSTED: "tasks.run.stepReason.stepLimit",
} as const;

const SETUP_CODES: readonly string[] = [
  "DELIVERY_STEP_INPUT_INVALID",
  "DELIVERY_ACTION_UNKNOWN",
  "STEP_INPUT_INVALID",
  "PUBLISH_INPUT_INVALID",
  "PUBLISH_ACTION_UNKNOWN",
  "SPLIT_INPUT_INVALID",
  "SPLIT_ACTION_UNKNOWN",
  "SPLIT_RUN_UNKNOWN",
  "TAG_INPUT_INVALID",
  "TAG_ACTION_UNKNOWN",
  "TAG_STEP_UNKNOWN",
  "ENGINE_STEP_UNAVAILABLE",
];

const PREPARE_PREFIX = "DELIVERY_PREPARE_";

export function bakeryReasonKey(code: string, startsRuns: boolean) {
  if (code.startsWith(PREPARE_PREFIX)) {
    return "tasks.run.stepReason.prepareFailed" as const;
  }
  if (SETUP_CODES.includes(code)) {
    return startsRuns
      ? "tasks.run.stepReason.setup" as const
      : "tasks.run.stepReason.setupAskOwner" as const;
  }
  return Object.hasOwn(REASON_KEYS, code)
    ? REASON_KEYS[code as keyof typeof REASON_KEYS]
    : undefined;
}
