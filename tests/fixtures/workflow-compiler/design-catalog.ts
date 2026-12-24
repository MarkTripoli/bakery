import {
  createWorkflowCompilerCatalog,
  type WorkflowCompilerCatalog,
  type WorkflowLimitField,
} from "../../../packages/contracts/src/workflow-compiler/mod.ts";
import {
  WORKFLOW_ACTION_NAMES,
  type WorkflowActionName,
} from "../../../packages/contracts/src/workflow-action-registry.ts";
import { HTTP_MAX_REDIRECTS } from "../../../packages/contracts/src/workflow-steps.ts";

/**
 * JSON Schema mirror of the IO types in docs/technical-design/
 * 06-workflows-delivery-and-acceptance.md ("The referenced schemas define
 * required fields, types, nullability, and bounds"). Every object is closed;
 * strings carry maxLength 65536 and arrays maxItems 1000 unless narrowed.
 */
type Schema = Record<string, unknown>;

export const uuid = (): Schema => ({
  type: "string",
  format: "uuid",
  pattern: "^[0-9a-f-]{36}$",
});
export const str = (extra: Schema = {}): Schema => ({
  type: "string",
  maxLength: 65536,
  ...extra,
});
export const nonEmpty = (extra: Schema = {}): Schema =>
  str({ minLength: 1, ...extra });
export const int = (extra: Schema = {}): Schema => ({
  type: "integer",
  ...extra,
});
export const num = (extra: Schema = {}): Schema => ({
  type: "number",
  ...extra,
});
export const bool = (): Schema => ({ type: "boolean" });
export const enumOf = (...values: string[]): Schema => ({
  type: "string",
  enum: values,
});
export const arr = (item: Schema, extra: Schema = {}): Schema => ({
  type: "array",
  items: item,
  maxItems: 1000,
  ...extra,
});
export const nullable = (inner: Schema): Schema => ({
  anyOf: [inner, { type: "null" }],
});
export const obj = (
  properties: Record<string, Schema>,
  required: string[] = Object.keys(properties),
): Schema => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
/** The recursive JSON-value union contracts emit for opaque `json` fields. */
export const jsonValue = (): Schema => ({
  anyOf: [
    { type: "string" },
    { type: "number" },
    { type: "boolean" },
    { type: "null" },
    { type: "array", items: { $ref: "#/$defs/json" } },
    {
      type: "object",
      propertyNames: { type: "string" },
      additionalProperties: { $ref: "#/$defs/json" },
    },
  ],
});

export const artifactRef = (): Schema =>
  obj({
    artifactId: uuid(),
    versionId: uuid(),
    sha256: str({ pattern: "^[0-9a-f]{64}$" }),
  });
export const finding = (): Schema =>
  obj({
    fingerprint: nonEmpty(),
    blocking: bool(),
    detail: nonEmpty(),
  });
export const candidateEvidence = (): Schema =>
  obj({
    headSha: nonEmpty(),
    baseSha: nonEmpty(),
    policyDigest: nonEmpty(),
    checksPassed: bool(),
    checkRunIds: arr(uuid(), { minItems: 1 }),
    failedCheckIds: arr(uuid()),
    blockingFindings: int({ minimum: 0 }),
    reviewId: uuid(),
    findings: arr(finding()),
  });

const repairInput = (minFindings: number, minFailed: number): Schema =>
  obj({
    repositoryId: uuid(),
    currentCandidate: candidateEvidence(),
    findings: arr(finding(), { minItems: minFindings }),
    failedCheckIds: arr(uuid(), { minItems: minFailed }),
  });

export const designSchemas: Readonly<Record<string, Schema>> = Object.freeze({
  ResearchInput: obj({ taskId: uuid(), repositoryId: uuid() }),
  ResearchOutput: obj({
    artifact: artifactRef(),
    repositoryRevision: nonEmpty(),
  }),
  DesignInput: obj({ researchArtifact: artifactRef() }),
  PlanInput: obj({ designArtifact: artifactRef() }),
  ArtifactOutput: obj({ artifact: artifactRef() }),
  ImplementInput: obj({
    repositoryId: uuid(),
    planArtifact: artifactRef(),
    instructions: nonEmpty({ maxLength: 32000 }),
  }, ["repositoryId", "planArtifact"]),
  RepairInput: { anyOf: [repairInput(1, 0), repairInput(0, 1)] },
  HarnessOutput: obj({
    headSha: nonEmpty(),
    baseSha: nonEmpty(),
    sessionId: uuid(),
    checkpoint: obj({ cursor: nonEmpty() }),
    piVersion: nullable(str()),
    codexVersion: nullable(str()),
    artifacts: arr(artifactRef()),
    claudeCodeVersion: nullable(str()),
    model: nullable(str()),
    capabilities: arr(str()),
    events: arr(jsonValue()),
    telemetry: jsonValue(),
  }, ["headSha", "baseSha", "sessionId", "artifacts"]),
  CheckInput: obj({
    repositoryId: uuid(),
    revision: nonEmpty(),
    checks: arr(str(), { minItems: 1 }),
  }),
  CheckOutput: obj({
    allRequired: bool(),
    checkRunIds: arr(uuid(), { minItems: 1 }),
    failedCheckIds: arr(uuid()),
    headSha: nonEmpty(),
    baseSha: nonEmpty(),
    policyDigest: nonEmpty(),
  }),
  ReviewInput: obj({
    revision: nonEmpty(),
    evidence: arr(uuid(), { minItems: 1 }),
  }, ["revision"]),
  ReviewOutput: obj({
    reviewId: uuid(),
    headSha: nonEmpty(),
    baseSha: nonEmpty(),
    policyDigest: nonEmpty(),
    findings: arr(finding()),
    blockingFindings: int({ minimum: 0 }),
  }),
  ToolCallInput: obj({
    connectionId: uuid(),
    tool: nonEmpty(),
    toolVersion: int({ minimum: 1 }),
    resourceId: uuid(),
    arguments: jsonValue(),
  }, ["connectionId", "tool", "arguments"]),
  ToolCallOutput: jsonValue(),
  SplitInput: obj({
    split: jsonValue(),
    budgetLimitUsd: nonEmpty(),
  }, ["split"]),
  SplitOutput: obj({
    planId: uuid(),
    status: nonEmpty(),
    lanes: int({ minimum: 1 }),
    completedLanes: int({ minimum: 0 }),
  }),
  CandidateEvidence: candidateEvidence(),
  OpenPullRequestInput: obj({
    repositoryId: uuid(),
    headBranch: nonEmpty({ maxLength: 250 }),
    baseBranch: nonEmpty({ maxLength: 250 }),
    title: nonEmpty({ maxLength: 256 }),
    body: str({ maxLength: 65536 }),
  }, ["headBranch"]),
  MergeTargetInput: obj({
    repositoryId: uuid(),
    headSha: nonEmpty({ minLength: 40, maxLength: 40 }),
  }),
  MergeTargetOutput: obj({
    repositoryId: uuid(),
    headSha: nonEmpty({ minLength: 40, maxLength: 40 }),
    previousHeadSha: nonEmpty({ minLength: 40, maxLength: 40 }),
    targetSha: nonEmpty({ minLength: 40, maxLength: 40 }),
    changed: bool(),
    conflictingFiles: arr(nonEmpty({ maxLength: 500 }), { maxItems: 20 }),
    omittedConflictingFiles: int({ minimum: 0 }),
  }),
  PushRunBranchInput: obj({
    repositoryId: uuid(),
    branch: nonEmpty({ maxLength: 250 }),
    headSha: nonEmpty({ minLength: 40, maxLength: 40 }),
  }, ["branch", "headSha"]),
  PushRunBranchOutput: obj({
    repositoryId: uuid(),
    branch: nonEmpty({ maxLength: 250 }),
    headSha: nonEmpty({ minLength: 40, maxLength: 40 }),
  }),
  CheckoutPullRequestInput: obj({
    repositoryId: uuid(),
    pullRequest: nonEmpty({ maxLength: 500 }),
  }, ["pullRequest"]),
  CheckoutPullRequestOutput: obj({
    repositoryId: uuid(),
    number: int({ minimum: 1 }),
    headSha: nonEmpty({ minLength: 40, maxLength: 40 }),
  }),
  PostPullRequestReviewInput: obj({
    repositoryId: uuid(),
    number: int({ minimum: 1 }),
    headSha: nonEmpty({ minLength: 40, maxLength: 40 }),
    findings: arr(finding(), { maxItems: 25 }),
  }, ["number", "headSha", "findings"]),
  PostPullRequestReviewOutput: obj({
    repositoryId: uuid(),
    number: int({ minimum: 1 }),
    headSha: nonEmpty({ minLength: 40, maxLength: 40 }),
    providerReviewId: nonEmpty(),
    findingCount: int({ minimum: 0 }),
  }),
  PullRequest: obj({
    id: uuid(),
    providerNumber: int({ minimum: 1 }),
    url: nonEmpty(),
    status: enumOf("open", "merged", "closed"),
  }),
  PrepareInput: obj({
    repositoryId: uuid(),
    headSha: nonEmpty(),
    profileRevision: int({ minimum: 1 }),
  }),
  PrepareOutput: obj({
    releaseId: nonEmpty(),
    artifactDigest: nonEmpty(),
    environment: nonEmpty(),
    status: enumOf("prepared"),
  }),
  MergeInput: obj({
    repositoryId: uuid(),
    candidate: candidateEvidence(),
    effectKey: nonEmpty(),
  }),
  MergeOutput: obj({
    commitSha: nonEmpty(),
    providerEffectId: nonEmpty(),
    status: enumOf("confirmed"),
  }),
  DeployInput: obj({
    releaseId: nonEmpty(),
    environment: nonEmpty(),
    effectKey: nonEmpty(),
  }),
  DeployOutput: obj({
    deploymentId: uuid(),
    commitSha: nonEmpty(),
    status: enumOf("accepted", "queued", "deploying"),
    providerEffectId: nonEmpty(),
  }),
  HealthInput: obj({ deploymentId: uuid() }),
  HealthOutput: obj({
    deploymentId: uuid(),
    status: enumOf("healthy", "degraded", "failed"),
    checkedAt: str({ format: "date-time" }),
    evidenceArtifact: artifactRef(),
  }),
  FreeformInput: obj({
    prompt: nonEmpty(),
    maxTurns: int({ minimum: 1, maximum: 50 }),
    timeout: str(),
    maxCostUsd: num({ minimum: 0, maximum: 100 }),
    allowedTools: arr(str(), { maxItems: 20 }),
  }),
  FreeformOutput: obj({
    sessionId: uuid(),
    artifacts: arr(artifactRef()),
    status: enumOf("completed", "failed", "canceled", "timed_out"),
  }),
  EmptyInput: obj({}),
  EmptyOutput: obj({}),
  ArtifactPublishInput: obj({ artifact: artifactRef() }),
  MemoryPromoteInput: obj({
    artifact: artifactRef(),
    sourceRevision: nonEmpty(),
  }),
  MemoryOutput: obj({ memoryId: uuid(), status: enumOf("promoted") }),
  EvaluationInput: obj({
    runId: uuid(),
    sampleRate: num({ minimum: 0, maximum: 1 }),
  }),
  EvaluationOutput: obj({
    evaluationId: uuid(),
    status: enumOf("completed", "failed"),
    measured: bool(),
  }),
  // Shapes mirror the EvaluationCheckInput / EvaluationScoreInput inventory
  // entries in docs/technical-design/transport-schemas.json and the pinned
  // output contracts in packages/contracts/src/contracts.ts.
  EvaluationCheckInput: obj({
    evaluationResultId: uuid(),
    outputArtifactVersionId: uuid(),
    check: obj({
      kind: enumOf("json_schema", "contains", "equals"),
      config: jsonValue(),
    }),
  }),
  EvaluationCheckOutput: obj({
    state: enumOf("passed", "failed", "error"),
    score: nullable(num()),
    reason: nullable(str()),
  }),
  EvaluationScoreInput: obj({
    evaluationResultId: uuid(),
    outputArtifactVersionId: uuid(),
    rubric: nonEmpty({ maxLength: 20000 }),
    outputSchema: jsonValue(),
  }),
  EvaluationScoreOutput: obj({
    state: enumOf("passed", "failed", "unscored", "error"),
    score: nullable(num()),
    reason: nullable(str()),
    judgeOutput: jsonValue(),
  }),
  TaskBriefInput: obj({ taskId: uuid() }),
  SecretIdentityReadInput: obj({ identityRef: uuid() }),
  SecretIdentityOutput: obj({
    status: enumOf("completed", "denied", "uncertain"),
    accountId: str({ minLength: 1, maxLength: 16 }),
    login: nonEmpty({ maxLength: 39 }),
    code: nonEmpty({ maxLength: 64 }),
  }, ["status"]),
  // #554 added these two actions to the registry without adding their IO here,
  // so the design catalog could not resolve them and this test went red on
  // main. Shapes mirror docs/technical-design/transport-schemas.json and the
  // pinned output contracts in packages/contracts/generated/contracts.json.
  WorkflowStopInput: obj({
    outcome: str({ maxLength: 100 }),
    reason: str({ maxLength: 2000 }),
  }),
  WorkflowStopOutput: obj({
    outcome: nonEmpty({ maxLength: 100 }),
    reason: str({ maxLength: 2000 }),
  }),
  HumanApprovalInput: obj({
    prompt: nonEmpty({ maxLength: 2000 }),
    audience: jsonValue(),
  }),
  HumanApprovalOutput: obj({
    decision: enumOf("approve", "request_changes", "reject"),
    note: str({ maxLength: 4000 }),
    decidedBy: uuid(),
    decidedAt: str({ format: "date-time" }),
    approvalId: uuid(),
  }),
  PeopleTagInput: obj({
    recipientId: uuid(),
    recipientRoleKey: str({ maxLength: 80 }),
    recipientGroupId: uuid(),
    recipientRunRole: enumOf("starter", "task_owner"),
    intent: enumOf("fyi", "review"),
    artifactVersionId: uuid(),
    note: str({ maxLength: 280 }),
    wait: bool(),
  }, ["intent"]),
  PeopleTagOutput: obj({
    outcome: enumOf("sent", "responded", "expired"),
    asked: int(),
    respondedBy: uuid(),
  }, ["outcome", "asked"]),
  WorkflowChildRunInput: obj({
    version: uuid(),
    with: jsonValue(),
  }, ["version", "with"]),
  WorkflowChildRunOutput: obj({
    handoff: obj({
      to: str({ maxLength: 64 }),
      summary: str({ maxLength: 1200 }),
    }, ["to", "summary"]),
    outputs: jsonValue(),
  }, ["handoff", "outputs"]),
  WorkflowStartInput: obj({
    workflow: uuid(),
    with: jsonValue(),
    wait: bool(),
  }, ["workflow"]),
  WorkflowStartOutput: obj({
    runId: uuid(),
    workflowId: uuid(),
    versionId: uuid(),
    status: enumOf("started", "completed"),
    outputs: jsonValue(),
  }, ["runId", "workflowId", "versionId", "status", "outputs"]),
  HumanAskInput: obj({
    prompt: nonEmpty({ maxLength: 2000 }),
    to: nonEmpty({ maxLength: 200 }),
    answers: jsonValue(),
    defaultAnswer: nonEmpty({ maxLength: 40 }),
    timeoutHours: int(),
  }, ["prompt", "to", "answers", "defaultAnswer"]),
  HumanAskOutput: obj({
    answer: nonEmpty({ maxLength: 40 }),
    answerLabel: nonEmpty({ maxLength: 100 }),
    timedOut: bool(),
    answeredBy: uuid(),
    answeredAt: str({ format: "date-time" }),
    questionId: uuid(),
  }, ["answer", "answerLabel", "timedOut", "questionId"]),
  HttpRequestInput: obj({
    method: enumOf("GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"),
    url: nonEmpty({ maxLength: 2048 }),
    headers: jsonValue(),
    body: str({ maxLength: 65536 }),
    timeoutMs: int({ minimum: 1000, maximum: 30000 }),
  }, ["url"]),
  HttpRequestOutput: obj({
    status: int({ minimum: 100, maximum: 599 }),
    ok: bool(),
    url: str({ maxLength: 2048 }),
    redirects: int({ minimum: 0, maximum: HTTP_MAX_REDIRECTS }),
    contentType: str({ maxLength: 200 }),
    body: str({ maxLength: 262144 }),
    truncated: bool(),
    json: jsonValue(),
  }, ["status", "ok", "url", "redirects", "body", "truncated"]),
  MessageSendInput: obj({
    connectionId: uuid(),
    resourceId: uuid(),
    channel: nonEmpty({ maxLength: 80 }),
    text: nonEmpty({ maxLength: 3000 }),
  }),
  MessageSendOutput: obj({
    channel: nonEmpty({ maxLength: 80 }),
    operation: nonEmpty({ maxLength: 200 }),
    externalEffectId: str({ maxLength: 200 }),
  }, ["channel", "operation"]),
  DocumentWriteInput: obj({
    title: nonEmpty({ maxLength: 200 }),
    content: nonEmpty({ maxLength: 262144 }),
    format: enumOf("markdown", "text"),
  }, ["title", "content"]),
  DocumentWriteOutput: obj({
    documentId: uuid(),
    title: nonEmpty({ maxLength: 200 }),
    format: enumOf("markdown", "text"),
    bytes: int({ minimum: 1, maximum: 262144 }),
    sha256: str({ pattern: "^[0-9a-f]{64}$" }),
  }),
  WorkflowDecisionInput: obj({
    step: nonEmpty({ maxLength: 64 }),
    matched: nonEmpty({ maxLength: 64 }),
    reason: nonEmpty({ maxLength: 500 }),
  }),
  WorkflowDecisionOutput: obj({
    step: nonEmpty({ maxLength: 64 }),
    matched: nonEmpty({ maxLength: 64 }),
    reason: nonEmpty({ maxLength: 500 }),
  }),
});

/** Check names of the design set (doc 06 specimen `checks` lists). */
export const designCheckNames: ReadonlySet<string> = new Set([
  "lint",
  "typecheck",
  "test",
  "build",
  "test:rails",
  "test:e2e",
]);

/** Every action accepts duration and spend limits; review also bounds findings. */
export function designLimitFields(): Record<
  WorkflowActionName,
  readonly WorkflowLimitField[]
> {
  const table = {} as Record<WorkflowActionName, readonly WorkflowLimitField[]>;
  for (const name of WORKFLOW_ACTION_NAMES) {
    table[name] = name === "review.independent"
      ? ["maxDuration", "maxCostUsd", "maxFindings"]
      : ["maxDuration", "maxCostUsd"];
  }
  return table;
}

export const designEvents = Object.freeze({
  "question.answered": {
    payloadFields: { questionId: "uuid", runId: "uuid|null" },
  },
  "task.status": {
    payloadFields: {
      taskId: "uuid",
      status: "enum(completed|failed|canceled)",
    },
  },
});

export const designTaskSchema: Schema = obj({
  id: uuid(),
  title: str(),
  status: enumOf(
    "draft",
    "queued",
    "active",
    "waiting_input",
    "blocked",
    "completed",
    "failed",
    "canceled",
  ),
});

/** Injected catalog over the design schemas, check set and limit table. */
export function createDesignCatalog(
  overrides: {
    readonly schemas?: Readonly<Record<string, unknown>>;
    readonly checkNames?: ReadonlySet<string> | null;
  } = {},
): WorkflowCompilerCatalog {
  return createWorkflowCompilerCatalog({
    schemas: { ...designSchemas, ...overrides.schemas },
    events: designEvents,
    taskSchema: designTaskSchema,
    checkNames: overrides.checkNames === undefined
      ? designCheckNames
      : overrides.checkNames,
    actionLimitFields: designLimitFields(),
  });
}
