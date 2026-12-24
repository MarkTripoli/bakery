const REASON_KEYS = {
  DELIVERY_TARGET_UNAVAILABLE: "tasks.run.stepReason.targetUnavailable",
  DELIVERY_REPOSITORY_MISMATCH: "tasks.run.stepReason.repositoryMismatch",
  DELIVERY_ENVIRONMENT_UNKNOWN: "tasks.run.stepReason.environmentUnknown",
  DELIVERY_ENVIRONMENT_MISMATCH: "tasks.run.stepReason.environmentMismatch",
  DELIVERY_RELEASE_UNKNOWN: "tasks.run.stepReason.releaseUnknown",
  DELIVERY_DEPLOY_REFUSED: "tasks.run.stepReason.deployRefused",
  DELIVERY_DEPLOY_FAILED: "tasks.run.stepReason.deployFailed",
  RUN_BRANCH_PUSH_FAILED: "tasks.run.stepReason.branchPushFailed",
  RUN_BRANCH_WORKFLOWS_PERMISSION_MISSING:
    "tasks.run.stepReason.pushWorkflowsPermission",
  DELIVERY_DEPLOY_NOT_KNOWN: "tasks.run.stepReason.targetNoRecord",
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
  HUMAN_ASK_ANSWER_UNKNOWN: "tasks.run.stepReason.askAnswerUnknown",
  HUMAN_ASK_QUESTION_CLOSED: "tasks.run.stepReason.askClosed",
  HUMAN_ASK_INPUT_INVALID: "tasks.run.stepReason.askInvalid",
  HUMAN_ASK_STEP_UNKNOWN: "tasks.run.stepReason.stepUnknown",
  HUMAN_ASK_ACTION_UNKNOWN: "tasks.run.stepReason.stepUnknown",
  HUMAN_ASK_NO_INBOX: "tasks.run.stepReason.askNoInbox",
  HUMAN_ASK_NOBODY_TO_ASK: "tasks.run.stepReason.askNobody",
  HUMAN_ASK_REFUSED: "tasks.run.stepReason.askRefused",
  WORKFLOW_START_CHILD_STOPPED: "tasks.run.stepReason.startChildStopped",
  WORKFLOW_START_UNAVAILABLE: "tasks.run.stepReason.startUnavailable",
  WORKFLOW_START_NO_OWNER: "tasks.run.stepReason.startNoOwner",
  WORKFLOW_START_REFUSED: "tasks.run.stepReason.startRefused",
  WORKFLOW_START_INPUT_INVALID: "tasks.run.stepReason.startInvalid",
  WORKFLOW_START_STEP_UNKNOWN: "tasks.run.stepReason.stepUnknown",
  WORKFLOW_START_ACTION_UNKNOWN: "tasks.run.stepReason.stepUnknown",
  WORKFLOW_START_NOT_ALLOWED: "tasks.run.stepReason.startNotAllowed",
  WORKFLOW_START_LOOP: "tasks.run.stepReason.startLoop",
  WORKFLOW_START_TOO_DEEP: "tasks.run.stepReason.startTooDeep",
  RUN_BUNDLE_MISSING: "tasks.run.stepReason.pushNoCommits",
  RUN_BUNDLE_TOO_LARGE: "tasks.run.stepReason.pushTooLarge",
  RUN_BUNDLE_TIPS_MISMATCH: "tasks.run.stepReason.pushCommitMismatch",
  RUN_BUNDLE_BASE_MISSING: "tasks.run.stepReason.pushBaseMissing",
  RUN_BRANCH_EXISTS: "tasks.run.stepReason.pushBranchExists",
  OPEN_PULL_REQUEST_FAILED: "tasks.run.stepReason.pullRequestNotRecorded",
  PUBLICATION_GATE_REFUSED: "tasks.run.stepReason.publicationRefused",
  PULL_REQUEST_DESCRIPTION_REFUSED:
    "tasks.run.stepReason.pullRequestDescriptionRefused",
  PULL_REQUEST_BODY_MISMATCH: "tasks.run.stepReason.pullRequestBodyMismatch",
  PULL_REQUEST_REPOSITORY_MISMATCH:
    "tasks.run.stepReason.pullRequestOtherRepository",
  PULL_REQUEST_READ_AUTHORITY_MISSING:
    "tasks.run.stepReason.pullRequestNoReadAccess",
  PULL_REQUEST_NOT_FOUND: "tasks.run.stepReason.pullRequestNotFound",
  PULL_REQUEST_NOT_OPEN: "tasks.run.stepReason.pullRequestNotOpen",
  REVIEW_POST_UNCONFIRMED: "tasks.run.stepReason.reviewPostUnconfirmed",
  PULL_REQUEST_REVIEW_REFUSED: "tasks.run.stepReason.reviewPostRefused",
  DELIVERY_PUSH_AUTHORITY_MISSING: "tasks.run.stepReason.pushNotAllowed",
  MEMORY_SOURCE_NOT_APPROVED_BY_PERSON:
    "tasks.run.stepReason.memoryNotApproved",
  MEMORY_SOURCE_NOT_CURRENT: "tasks.run.stepReason.memoryNotCurrent",
  MEMORY_SOURCE_NOT_TEXT: "tasks.run.stepReason.memoryNotText",
  MEMORY_SOURCE_EXPIRED: "tasks.run.stepReason.memoryExpired",
  MEMORY_SOURCE_BLANK: "tasks.run.stepReason.memoryBlank",
  MEMORY_SOURCE_TOO_LARGE: "tasks.run.stepReason.memoryTooLarge",
  ATTEMPT_BUDGET_EXHAUSTED: "tasks.run.stepReason.attemptsUsed",
  WORKER_RESTARTED: "tasks.run.stepReason.workerRestarted",
  WORKFLOW_STEP_BOUND_EXHAUSTED: "tasks.run.stepReason.stepLimit",
  WORKFLOW_DATABASE_PERMISSION_DENIED: "tasks.run.stepReason.notSaved",
  ENGINE_STEP_TIMED_OUT: "tasks.run.stepReason.timedOut",
  APPROVAL_EXPIRED: "tasks.run.stepReason.approvalExpired",
  STEP_INPUT_UNAVAILABLE: "tasks.run.stepReason.inputUnavailable",
  REVIEW_INPUT_FORBIDDEN: "tasks.run.stepReason.reviewInput",
  ENGINE_STEP_REQUESTER_MISSING: "tasks.run.stepReason.requesterMissing",
  FREEFORM_HANDOFF_INVALID: "tasks.run.stepReason.notHandedOn",
  FREEFORM_STOPPED_AT_SPEND_LIMIT: "tasks.run.stepReason.spendLimit",
  CHECK_CONTEXT_CHANGED: "tasks.run.stepReason.inputsChanged",
  TOOL_CALL_CONNECTION_NOT_FOUND: "tasks.run.stepReason.connectionMissing",
  TOOL_CALL_MCP_UNAVAILABLE: "tasks.run.stepReason.mcpUnavailable",
  TOOL_CALL_MCP_OFFLINE: "tasks.run.stepReason.mcpNoAnswer",
  TOOL_CALL_MCP_HANDSHAKE_FAILED: "tasks.run.stepReason.mcpNoAnswer",
  TOOL_CALL_MCP_STEP_UNKNOWN: "tasks.run.stepReason.callNotRecorded",
  TOOL_CALL_MCP_CREDENTIAL_REVOKED: "tasks.run.stepReason.credentialRevoked",
  TOOL_CALL_EFFECT_FAILED: "tasks.run.stepReason.serviceUnfinished",
  TOOL_CALL_FILE_MISSING: "tasks.run.stepReason.fileMissing",
  TOOL_CALL_FILE_REFUSED_SHAPE: "tasks.run.stepReason.fileShape",
  HTTP_REQUEST_TOO_MANY_REDIRECTS: "tasks.run.stepReason.addressRedirects",
  HTTP_REQUEST_ADDRESS_REFUSED: "tasks.run.stepReason.addressRefused",
  HTTP_REQUEST_TIMED_OUT: "tasks.run.stepReason.addressTimedOut",
  HTTP_REQUEST_UNREACHABLE: "tasks.run.stepReason.addressUnreachable",
  DOCUMENT_WRITE_NOT_SAVED: "tasks.run.stepReason.documentNotSaved",
  STEP_RUN_OFFLINE: "tasks.run.stepReason.runOffline",
} as const;

const DETAILED_REASON_KEYS = {
  TOOL_CALL_PROVIDER_FAILED: "tasks.run.stepReason.serviceUnfinished",
  TOOL_CALL_REFUSED: "tasks.run.stepReason.callRefused",
  TOOL_CALL_MCP_REFUSED: "tasks.run.stepReason.callRefused",
  TOOL_CALL_FILE_REFUSED: "tasks.run.stepReason.fileNotSaved",
} as const;

const MCP_ANSWER_CODES: readonly string[] = [
  "connection_unavailable",
  "transport_unsupported",
  "config_missing_placeholder",
  "endpoint_invalid",
  "refused_address",
  "timeout",
  "network_error",
  "response_too_large",
  "auth_rejected",
  "endpoint_not_found",
  "redirect_refused",
  "http_status",
  "invalid_response",
  "server_error",
  "tool_failed",
  "result_too_large",
].map((reason) => `TOOL_CALL_MCP_${reason.toUpperCase()}`);

const WORKER_INPUT_FAULT =
  /^(?:(?:CLAUDE|CODEX|PI)_HARNESS|CHECK)_CONTEXT_(READER_MISSING|UNREADABLE|UNMATERIALIZABLE)$/;

const WORKER_START_FRESH_FAULT =
  /^(?:CLAUDE|CODEX|PI)_HARNESS_START_FRESH_(NO_BASE|BASE_MISSING|NOT_KEPT|FAILED)$/;

export function isStartFreshRefusal(code: string) {
  return WORKER_START_FRESH_FAULT.test(code);
}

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
  "RUN_BRANCH_IS_DEFAULT",
  "MEMORY_INPUT_INVALID",
  "MEMORY_ACTION_UNKNOWN",
  "MEMORY_RUN_UNKNOWN",
  "MEMORY_SEAT_REQUIRED",
  "MEMORY_SEAT_UNKNOWN",
  "MEMORY_SOURCE_UNKNOWN",
  "MEMORY_SOURCE_MISMATCH",
  "MEMORY_SOURCE_OTHER_WORK_ITEM",
  "MEMORY_SOURCE_NOT_FROM_A_STEP",
  "ENGINE_STEP_UNAVAILABLE",
  "PROJECTION_INPUT_INVALID",
  "WORKFLOW_STOP_INPUT_INVALID",
  "TOOL_CALL_ACTION_UNKNOWN",
  "TOOL_CALL_INPUT_INVALID",
  "TOOL_CALL_ARGUMENTS_REFUSED",
  "TOOL_CALL_MCP_NOT_PINNED",
  "TOOL_CALL_MCP_CLASSIFICATION_STALE",
  "TOOL_CALL_MCP_RECONCILE_UNPINNED",
  "TOOL_CALL_MCP_ASYNC_UNPINNED",
  "HTTP_REQUEST_INPUT_INVALID",
  "HTTP_REQUEST_ACTION_UNKNOWN",
  "MESSAGE_SEND_INPUT_INVALID",
  "MESSAGE_SEND_ACTION_UNKNOWN",
  "DOCUMENT_WRITE_INPUT_INVALID",
  "DOCUMENT_WRITE_ACTION_UNKNOWN",
];

const PREPARE_PREFIX = "DELIVERY_PREPARE_";

const HARNESS_TIMEOUT = /^(?:CLAUDE|CODEX|PI)_HARNESS_TIMEOUT$/;

function exactReasonKey(code: string) {
  return Object.hasOwn(REASON_KEYS, code)
    ? REASON_KEYS[code as keyof typeof REASON_KEYS]
    : undefined;
}

function detailedReasonKey(code: string) {
  const family = (Object.keys(
    DETAILED_REASON_KEYS,
  ) as (keyof typeof DETAILED_REASON_KEYS)[]).find((name) =>
    code === name || code.startsWith(`${name}_`)
  );
  return family === undefined ? undefined : DETAILED_REASON_KEYS[family];
}

function workerReasonKey(code: string) {
  const fault = WORKER_INPUT_FAULT.exec(code)?.[1];
  if (fault === undefined) return undefined;
  return fault === "UNMATERIALIZABLE"
    ? "tasks.run.stepReason.inputsNotSetUp" as const
    : "tasks.run.stepReason.inputsUnreadable" as const;
}

const START_FRESH_REASON_KEYS = {
  NO_BASE: "tasks.run.stepReason.startFreshNoBase",
  BASE_MISSING: "tasks.run.stepReason.startFreshBaseMissing",
  NOT_KEPT: "tasks.run.stepReason.startFreshNotKept",
  FAILED: "tasks.run.stepReason.startFreshFailed",
} as const;

function startFreshReasonKey(code: string) {
  const fault = WORKER_START_FRESH_FAULT.exec(code)?.[1];
  return fault === undefined
    ? undefined
    : START_FRESH_REASON_KEYS[fault as keyof typeof START_FRESH_REASON_KEYS];
}

export function bakeryReasonKey(code: string, fixesSetup: boolean) {
  if (code.startsWith(PREPARE_PREFIX)) {
    return "tasks.run.stepReason.prepareFailed" as const;
  }
  if (SETUP_CODES.includes(code)) {
    return fixesSetup
      ? "tasks.run.stepReason.setup" as const
      : "tasks.run.stepReason.setupAskEditor" as const;
  }
  if (MCP_ANSWER_CODES.includes(code)) {
    return "tasks.run.stepReason.mcpUnusableAnswer" as const;
  }
  if (HARNESS_TIMEOUT.test(code)) {
    return "tasks.run.stepReason.timedOut" as const;
  }
  return exactReasonKey(code) ?? detailedReasonKey(code) ??
    workerReasonKey(code) ?? startFreshReasonKey(code);
}
