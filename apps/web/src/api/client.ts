import { SKILL_FILE_STORAGE_UNCONFIGURED } from "@bakery/contracts/skill-storage-reasons";
import { createRetryingFetch } from "./retrying-fetch.ts";
import {
  REPOSITORY_CHECK_IN_PROGRESS,
  REPOSITORY_CHECK_REFUSAL_REASONS,
  SOURCE_UNAVAILABLE_REASONS,
} from "@bakery/contracts/source-reasons";
import {
  type ApiProblem,
  ApiProblemError,
  ApiTransportError,
  type BakeryClient,
  type ClientInputMap,
  type ClientOutputMap,
  createBakeryClient,
} from "@bakery/contracts/client";
import type { HealthResponse } from "@bakery/contracts";
import {
  type AccessAdminClient,
  createAccessAdminClient,
} from "./access-client.ts";
import {
  RepositoryProfileObservationPayloadSchema,
} from "@bakery/contracts/repository-inspection";
import {
  type AuthProviderClient,
  createAuthProviderClient,
} from "@bakery/contracts/auth-provider-client";

const MAX_PROBLEM_FIELD_LENGTH = 2_048;

export type SafeProblem = Readonly<{
  type: string;
  title: string;
  status: number;
  code: string;
  retryable: boolean;
  detail: string;
  requestId: string;
  traceId: string;
  resetRequired?: boolean;
  retainedFrom?: string;
  retryWithoutAfter?: boolean;
  /**
   * A STATE_CONFLICT or PRECONDITION_FAILED rule slug such as `app_mismatch` or
   * `source_policy_changed`; never free text.
   */
  reason?: string;
  existingResourceId?: string;
  retryAfterSeconds?: number;
  /** Stable issue codes of a 422, such as a storage probe outcome. */
  issueCodes?: readonly string[];
  /** A 422's field paths (JSON Pointers) and plain messages. */
  issues?: readonly { readonly path: string; readonly message: string }[];
}>;

export type ApiFailure =
  | { readonly kind: "problem"; readonly problem: SafeProblem }
  | { readonly kind: "network"; readonly digestMismatch?: true }
  | { readonly kind: "invalid-response"; readonly status: number };

export const ACCOUNT_NOT_YOURS_REASON = "account_not_yours";
export const TARGET_HIDDEN_REASON = "target_hidden";
export const TARGET_DELETED_REASON = "target_deleted";
const FORBIDDEN_REASONS: ReadonlySet<unknown> = new Set([
  ACCOUNT_NOT_YOURS_REASON,
  TARGET_HIDDEN_REASON,
  TARGET_DELETED_REASON,
]);

export function isAccountNotYours(failure: ApiFailure): boolean {
  return failure.kind === "problem" &&
    failure.problem.code === "AUTH_FORBIDDEN" &&
    failure.problem.reason === ACCOUNT_NOT_YOURS_REASON;
}

export type ApiResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: ApiFailure };

export type NotificationListResponse = ClientOutputMap["Page<Notification>"];
export type NotificationResponse = ClientOutputMap["Notification"];
export type NotificationCountResponse = ClientOutputMap["NotificationCount"];
export type NotificationTargetResponse = ClientOutputMap["NotificationTarget"];
export type NotificationUndoMarkAllReadResponse =
  ClientOutputMap["NotificationUndoMarkAllReadResult"];
export type NotificationMarkAllReadResponse =
  ClientOutputMap["NotificationMarkAllReadResult"];
export type NotificationReadManyResponse =
  ClientOutputMap["NotificationReadManyResult"];
export type NotificationCursorQuery = ClientInputMap["NotificationCursorQuery"];

export type WorkerMaintenanceResponse =
  ClientOutputMap["WorkerMaintenanceOperation"];
export type WorkerMaintenanceListResponse =
  ClientOutputMap["Page<WorkerMaintenanceOperation>"];
export type WorkerLinkRequestResponse = ClientOutputMap["WorkerLinkRequest"];
export type WorkerLinkRequestApprove =
  ClientInputMap["WorkerLinkRequestApprove"];
export type TaskListResponse = ClientOutputMap["Page<Task>"];
export type TaskCursorQuery = ClientInputMap["TaskCursorQuery"];
export type TaskCreate = ClientInputMap["TaskCreate"];
export type TaskUpdate = ClientInputMap["TaskUpdate"];
export type RunControl = ClientInputMap["RunControl"];
export type RunCreate = ClientInputMap["RunCreate"];
export type WorkflowPresetListResponse =
  ClientOutputMap["Page<WorkflowPreset>"];
export type WorkflowPresetResponse =
  WorkflowPresetListResponse["items"][number];
export type WorkflowPresetsListQuery =
  ClientInputMap["WorkflowPresetsListQuery"];
export type NamedDefinitionCreate = ClientInputMap["NamedDefinitionCreate"];
export type WorkflowListingCreate = ClientInputMap["WorkflowListingCreate"];
export type WorkflowVersionCreate = ClientInputMap["WorkflowVersionCreate"];
export type WorkflowValidationInput = ClientInputMap["WorkflowValidation"];
export type WorkflowDraftUpdate = ClientInputMap["WorkflowDraftUpdate"];
export type ValidationReportResponse = ClientOutputMap["ValidationReport"];
export type WorkflowTestRunInput = ClientInputMap["WorkflowTestRunCreate"];
export type WorkflowTestRunResponse = ClientOutputMap["WorkflowTestRun"];
export type TaskResponse = ClientOutputMap["Task"];
export type RunListResponse = ClientOutputMap["Page<Run>"];
export type RunRequestsResponse = ClientOutputMap["RunRequests"];
export type GroupsResponse = ClientOutputMap["Groups"];
export type RunRequestResponse = RunRequestsResponse["requests"][number];
export type RunResponse = ClientOutputMap["Run"];
export type RunControlCapabilities = ClientOutputMap["RunControlCapabilities"];
export type RouteContinuationOffersResponse =
  ClientOutputMap["RouteContinuationOffers"];
export type RouteContinuationAdmit = ClientInputMap["RouteContinuationAdmit"];
export type RouteContinuationResponse = ClientOutputMap["RouteContinuation"];
export type HandoffManifestResponse = ClientOutputMap["HandoffManifestRecord"];
export type StepGivenResponse = ClientOutputMap["StepGiven"];
export type RunMediaResponse = ClientOutputMap["RunMedia"];
export type HandoffContinueInput = ClientInputMap["HandoffContinue"];
export type HandoffContinuationResponse =
  ClientOutputMap["HandoffContinuation"];
export type RunStepListResponse = ClientOutputMap["Page<RunStep>"];
export type RunActivityListResponse = ClientOutputMap["Page<RunActivityEntry>"];
export type AgentSessionPageResponse = ClientOutputMap["AgentSessionPage"];
export type SessionFeedResponse = ClientOutputMap["SessionFeed"];
export type CheckRunListResponse = ClientOutputMap["Page<CheckRun>"];
export type ReviewCycleListResponse = ClientOutputMap["Page<ReviewCycle>"];
export type ReviewFindingListResponse = ClientOutputMap["Page<ReviewFinding>"];
export type RunDeliveryResponse = ClientOutputMap["RunDelivery"];
export type DeliveryDecisionListResponse =
  ClientOutputMap["Page<DeliveryDecision>"];
export type PullRequestListResponse = ClientOutputMap["Page<PullRequest>"];
export type MergeAttemptListResponse = ClientOutputMap["Page<MergeAttempt>"];
export type DeploymentListResponse = ClientOutputMap["Page<Deployment>"];
export type DeploymentResponse = ClientOutputMap["Deployment"];
export type MergeAttemptResponse = ClientOutputMap["MergeAttempt"];
export type MergeEntryListResponse = ClientOutputMap["Page<MergeEntry>"];
export type MergeEntryResponse = ClientOutputMap["MergeEntry"];
export type MergeEntryCreate = ClientInputMap["MergeEntryCreate"];
export type MergeReconciliationResponse =
  ClientOutputMap["MergeReconciliation"];
export type SyncQuery = ClientInputMap["SyncQuery"];
export type SyncResponse = ClientOutputMap["SyncSnapshot"];
export type PrincipalIdentity = ClientOutputMap["PrincipalIdentity"];
export type InstallationStatus = ClientOutputMap["InstallationStatus"];
export type InstallationPublicAddress =
  ClientOutputMap["InstallationPublicAddress"];
export type UserProfile = ClientOutputMap["UserProfile"];
export type UserProfileUpdate = ClientInputMap["UserProfileUpdate"];
export type UserPreferences = ClientOutputMap["UserPreferences"];
export type UserPreferencesUpdate = ClientInputMap["UserPreferencesUpdate"];
export type InstallationCapabilities =
  ClientOutputMap["InstallationCapabilities"];
export type InstallationSettings = ClientOutputMap["InstallationSettings"];
/** The restore that holds the installation, and how far its ordered re-enable has got (#64 E3). */
export type InstallationRestore = ClientOutputMap["InstallationRestore"];
export type BackupRun = ClientOutputMap["BackupRun"];
export type BackupRunPage = ClientOutputMap["Page<BackupRun>"];
export type BackupStatus = ClientOutputMap["BackupStatus"];
export type BackupDrill = ClientOutputMap["BackupDrill"];
export type BackupDrillPage = ClientOutputMap["Page<BackupDrill>"];
export type BackupSchedule = ClientOutputMap["BackupSchedule"];
export type BackupPointInTime = ClientOutputMap["BackupPointInTime"];
export type BackupOffsite = ClientOutputMap["BackupOffsite"];
export type BackupSchedulePut = ClientInputMap["BackupSchedulePut"];
export type BackupOffsitePut = ClientInputMap["BackupOffsitePut"];
export type BackupPointInTimePut = ClientInputMap["BackupPointInTimePut"];
export type BackupOffsiteVerification =
  ClientOutputMap["BackupOffsiteVerification"];
export type BackupRunnerCredentialIssued =
  ClientOutputMap["BackupRunnerCredentialIssued"];
/** Which release runs, the one kept to go back to, and the last update that did not go through (#59). */
export type InstallationUpdateStatus =
  ClientOutputMap["InstallationUpdateStatus"];
/** One event of the installation's update history (#59). */
export type InstallationUpdateEvent =
  ClientOutputMap["InstallationUpdateEvent"];
/** One keyset page of the update history, newest first. */
export type InstallationUpdateEventPage =
  ClientOutputMap["Page<InstallationUpdateEvent>"];
/** The outside actions whose outcome Bakery cannot tell, by kind. */
export type InstallationUncertainActions =
  ClientOutputMap["InstallationUncertainActions"];
/** One step of the ordered re-enable, in the order they are taken. */
export type InstallationRestoreStep =
  ClientInputMap["InstallationRestoreStep"]["step"];
/** What the installation-wide usage summary answers: figures and budgets. */
export type UsageSummary = ClientOutputMap["UsageSummary"];
/** Window and filters for that summary; all three are optional on the server. */
export type UsageQuery = ClientInputMap["UsageQuery"];
/** One delivery metric over a window: points, provenance and what is missing. */
export type MetricSeries = ClientOutputMap["MetricSeries"];
/** The metric, window and repository a series is asked for. */
export type MetricsQuery = ClientInputMap["MetricsQuery"];
/** The same question, listing the records behind the numbers, one page at a time. */
export type MetricSourcesQuery = ClientInputMap["MetricSourcesQuery"];
/** One page of the pull requests or tasks counted in a metric. */
export type MetricSourcePage = ClientOutputMap["Page<MetricSource>"];
/** One pull request or task counted in a metric. */
export type MetricSource = MetricSourcePage["items"][number];
export type IntegrationAppRegistration =
  ClientOutputMap["IntegrationAppRegistration"];
export type IntegrationAppManifestStart =
  ClientOutputMap["IntegrationAppManifestStart"];
export type IntegrationAppRegistrationBegin =
  ClientInputMap["IntegrationAppRegistrationBegin"];
export type IntegrationAppRegistrationPut =
  ClientInputMap["IntegrationAppRegistrationPut"];
export type IntegrationClientCredentials =
  ClientOutputMap["IntegrationClientCredentials"];
export type IntegrationClientCredentialsPut =
  ClientInputMap["IntegrationClientCredentialsPut"];
export type TelemetryDestinationList =
  ClientOutputMap["TelemetryDestinationList"];
export type TelemetryDestination = ClientOutputMap["TelemetryDestination"];
export type TelemetryDestinationListQuery =
  ClientInputMap["TelemetryDestinationListQuery"];
export type TelemetryDestinationDetail =
  ClientOutputMap["TelemetryDestinationDetail"];
export type TelemetryDestinationCreate =
  ClientInputMap["TelemetryDestinationCreate"];
export type TelemetryDestinationUpdate =
  ClientInputMap["TelemetryDestinationUpdate"];
export type TelemetryDestinationTest =
  ClientInputMap["TelemetryDestinationTest"];
export type TelemetryDestinationTestResult =
  ClientOutputMap["TelemetryDestinationTestResult"];
export type AlertRule = ClientOutputMap["AlertRule"];
export type AlertRuleList = ClientOutputMap["AlertRuleList"];
export type AlertRuleUpdate = ClientInputMap["AlertRuleUpdate"];
export type AlertChannel = ClientOutputMap["AlertChannel"];
export type AlertChannelList = ClientOutputMap["AlertChannelList"];
export type AlertChannelCreate = ClientInputMap["AlertChannelCreate"];
export type AlertChannelUpdate = ClientInputMap["AlertChannelUpdate"];
export type AlertChannelSecretIssued =
  ClientOutputMap["AlertChannelSecretIssued"];
export type AlertChannelTestResult = ClientOutputMap["AlertChannelTestResult"];
export type SandboxProvider = ClientOutputMap["SandboxProvider"];
export type SandboxProviderList = ClientOutputMap["SandboxProviderList"];
export type SandboxProviderCreate = ClientInputMap["SandboxProviderCreate"];
export type SandboxProviderUpdate = ClientInputMap["SandboxProviderUpdate"];
export type SandboxProviderTestResult =
  ClientOutputMap["SandboxProviderTestResult"];
export type AlertList = ClientOutputMap["AlertList"];
export type AlertListQuery = ClientInputMap["AlertListQuery"];
export type AgentDefaults = ClientOutputMap["AgentDefaults"];
export type AgentDefaultsPut = ClientInputMap["AgentDefaultsPut"];
export type AccountSwitchingRules = ClientOutputMap["AccountSwitchingRules"];
export type AccountSwitchingRulesPut =
  ClientInputMap["AccountSwitchingRulesPut"];
export type SpendSettings = ClientOutputMap["SpendSettings"];
export type AgentDefaultChoicePage =
  ClientOutputMap["Page<AgentDefaultChoice>"];
export type AgentDefaultChoice = AgentDefaultChoicePage["items"][number];
export type StorageSettings = ClientOutputMap["StorageSettings"];
export type StorageSettingsPut = ClientInputMap["StorageSettingsPut"];
export type SkillStorageSettings = ClientOutputMap["SkillStorageSettings"];
export type SkillStorageSettingsPut = ClientInputMap["SkillStorageSettingsPut"];
export type SkillStorageVerification =
  ClientOutputMap["SkillStorageVerification"];
export type IntegrationConnection = ClientOutputMap["IntegrationConnection"];
export type IntegrationConnectionPage =
  ClientOutputMap["Page<IntegrationConnection>"];
export type IntegrationResource = ClientOutputMap["IntegrationResource"];
export type IntegrationResourcePage =
  ClientOutputMap["Page<IntegrationResource>"];
export type IntegrationResourceQuery =
  ClientInputMap["IntegrationResourceQuery"];
export type IntegrationConnectionCreate =
  ClientInputMap["IntegrationConnectionCreate"];
export type IntegrationConnectionUpdate =
  ClientInputMap["IntegrationConnectionUpdate"];
export type IntegrationResourceUpdate =
  ClientInputMap["IntegrationResourceUpdate"];
export type ConnectionCheck = ClientOutputMap["ConnectionCheck"];
export type IntegrationAuthAttemptCreated =
  ClientOutputMap["IntegrationAuthAttemptCreated"];
export type MySlackLink = ClientOutputMap["MySlackLink"];
export type MySlackLinkAttemptCreated =
  ClientOutputMap["MySlackLinkAttemptCreated"];
export type AuditEventPage = ClientOutputMap["Page<AuditEvent>"];
export type AuditEventItem = AuditEventPage["items"][number];
export type AuditEventsQuery = ClientInputMap["AuditQuery"];
export type OrganizationRoleItem = ClientOutputMap["OrganizationRole"];
export type OrganizationRolePage = ClientOutputMap["Page<OrganizationRole>"];
export type OrganizationRoleCreate = ClientInputMap["OrganizationRoleCreate"];
export type OrganizationRoleUpdate = ClientInputMap["OrganizationRoleUpdate"];
export type PrincipalPage = ClientOutputMap["Page<Principal>"];
export type AuditExportQuery = ClientInputMap["AuditExportQuery"];
export type AuditExport = ClientOutputMap["AuditExport"];
export type AuditRetention = ClientOutputMap["AuditRetention"];
export type AuditRetentionUpdate = ClientInputMap["AuditRetentionUpdate"];
export type ScimConnection = ClientOutputMap["ScimConnection"];
export type ScimConnectionCreated = ClientOutputMap["ScimConnectionCreated"];
export type ScimConnectionCreate = ClientInputMap["ScimConnectionCreate"];
export type ScimConnectionRotate = ClientInputMap["ScimConnectionRotate"];
export type InstallationSettingsUpdate =
  ClientInputMap["InstallationSettingsUpdate"];
export type OrganizationRecord = ClientOutputMap["Organization"];
export type EffectiveAccess = ClientOutputMap["EffectiveAccess"];
export type OrganizationUpdate = ClientInputMap["OrganizationUpdate"];
export type WorkerListResponse = ClientOutputMap["Page<WorkerHost>"];
export type ExternalTicketResponse = ClientOutputMap["ExternalTicket"];
export type ExternalTicketListResponse =
  ClientOutputMap["Page<ExternalTicket>"];
export type TicketSourceResponse = ClientOutputMap["TicketSource"];
export type TicketSourcePersonResponse = ClientOutputMap["TicketSourcePerson"];
export type TicketSourceListResponse = ClientOutputMap["Page<TicketSource>"];
export type BatchResponse = ClientOutputMap["Batch"];
export type BatchListResponse = ClientOutputMap["Page<Batch>"];
export type BatchIssueResponse = BatchResponse["issues"][number];
export type BatchStartableResponse = ClientOutputMap["BatchStartable"];
export type BatchStartableIssue = BatchStartableResponse["items"][number];
export type BatchCreateInput = ClientInputMap["BatchCreate"];
export type PluginPackageListResponse = ClientOutputMap["Page<PluginPackage>"];
export type PluginVersionListResponse = ClientOutputMap["Page<PluginVersion>"];
export type PluginInstallListResponse = ClientOutputMap["Page<PluginInstall>"];
export type PluginInstallResponse = ClientOutputMap["PluginInstall"];
export type PluginAuthoringRunResponse = ClientOutputMap["PluginAuthoringRun"];
export type PluginAuthoringRunCreateInput =
  ClientInputMap["PluginAuthoringRunCreate"];
/** The permissions a move to another version may approve; the contract's own names. */
export type PluginApproval = NonNullable<
  ClientInputMap["PluginInstallUpdate"]["approveCapabilities"]
>;
export type PluginPageListResponse = ClientOutputMap["Page<PluginPageEntry>"];
export type PluginPageEntry = PluginPageListResponse["items"][number];
export type PluginPageAccessResponse = ClientOutputMap["PluginPageAccess"];
/**
 * One item a plugin has saved, as the page may know it: where it is kept, how
 * big it is and when it was last saved. The read it comes from carries no saved
 * value at all.
 */
export type SavedDataItem = Readonly<{
  id: string;
  namespace: string;
  key: string;
  sizeBytes: number;
  updatedAt: string;
}>;
export type SavedDataPage = Readonly<{
  items: readonly SavedDataItem[];
  nextCursor: string | null;
}>;
export type TicketSourceCreate = ClientInputMap["TicketSourceCreate"];
export type TicketSourceUpdate = ClientInputMap["TicketSourceUpdate"];
export type TicketOperationReceiptResponse =
  ClientOutputMap["TicketOperationReceipt"];
export type TicketPreviewResultResponse =
  ClientOutputMap["TicketPreviewResult"];
export type TicketRequestResponse = ClientOutputMap["TicketRequest"];
export type TicketRequestIntent = "start" | "plan";

/** The built-in workflows a start request can run (#61): the same two the source policy names. */
export type TicketPresetId =
  | "fixed-coding"
  | "fixed-coding-reviewed"
  | "content-factory";
export type TicketTaskLinkResponse = ClientOutputMap["TicketTaskLink"];
export type TicketTaskLinkListResponse =
  ClientOutputMap["Page<TicketTaskLink>"];
export type TicketRequestViewResponse = ClientOutputMap["TicketRequestView"];
export type TicketRequestViewListResponse =
  ClientOutputMap["Page<TicketRequestView>"];
export type TicketSourceLabelListResponse =
  ClientOutputMap["Page<TicketSourceLabel>"];
export type TicketRoutingRuleSetResponse =
  ClientOutputMap["TicketRoutingRuleSet"];
export type TicketRoutingRulesReplace =
  ClientInputMap["TicketRoutingRulesReplace"];
export type WorkerResponse = ClientOutputMap["WorkerHost"];
export type DispatchBlockersResponse = ClientOutputMap["DispatchBlockers"];
export type MachineModelListResponse = ClientOutputMap["Page<MachineModel>"];
export type WorkerEnrollmentListResponse =
  ClientOutputMap["Page<WorkerEnrollmentSummary>"];
export type WorkerEnrollmentResponse = ClientOutputMap["WorkerEnrollment"];
export type EnrollmentStatus = ClientOutputMap["EnrollmentStatus"];
export type WorkerComponentListResponse =
  ClientOutputMap["Page<WorkerComponent>"];
export type WorkerAgentListResponse = ClientOutputMap["Page<WorkerAgent>"];
export type WorkerAgentResponse = WorkerAgentListResponse["items"][number];
export type WorkerAttemptListResponse =
  ClientOutputMap["Page<WorkerAttemptRead>"];
export type WorkerAttemptResponse = WorkerAttemptListResponse["items"][number];
export type WorkerAttemptState =
  ClientInputMap["WorkerAttemptListQuery"]["state"];
export type WorkerProviderBindingListResponse =
  ClientOutputMap["Page<WorkerProviderBinding>"];
export type WorkerProviderAuthAttemptResponse =
  ClientOutputMap["WorkerProviderAuthAttempt"];
export type WorkerProviderAuthAttemptCreatedResponse =
  ClientOutputMap["WorkerProviderAuthAttemptCreated"];
export type WorkerProviderBindingResponse =
  ClientOutputMap["WorkerProviderBinding"];
export type WorkerProviderBindingCreate =
  ClientInputMap["WorkerProviderBindingCreate"];
export type ProviderSignInListResponse =
  ClientOutputMap["Page<ProviderSignIn>"];
export type ProviderSignIn = ProviderSignInListResponse["items"][number];
export type ProviderSignInStatus = ProviderSignIn["status"];
export type ModelProviderAccountListResponse =
  ClientOutputMap["Page<ModelProviderAccount>"];
export type SkillFileBytes = ClientOutputMap["BinarySkillFile"];
export type ProviderRouteListResponse = ClientOutputMap["Page<ProviderRoute>"];
export type ProviderRouteResponse = ClientOutputMap["ProviderRoute"];
export type RouteHealthResponse = ClientOutputMap["RouteHealth"];
export type ProviderRouteCreate = ClientInputMap["ProviderRouteCreate"];
export type ProviderRouteUpdate = ClientInputMap["ProviderRouteUpdate"];
export type WorkerEnrollmentCreate = ClientInputMap["WorkerEnrollmentCreate"];
export type WorkerUpdate = ClientInputMap["WorkerUpdate"];

/**
 * The strong `If-Match` value for a stored record version: the version
 * number in a quoted `v<n>` entity tag, which the server reads back as the
 * optimistic-concurrency precondition.
 */
export function versionEtag(version: number): string {
  return `"v${version}"`;
}
export type { AccessAdminClient } from "./access-client.ts";
export type MentionCandidatePage = ClientOutputMap["Page<MentionCandidate>"];
export type MentionCandidate = MentionCandidatePage["items"][number];
export type ConversationAccessPage =
  ClientOutputMap["Page<ConversationAccessGrant>"];
export type ConversationAccessGrant = ConversationAccessPage["items"][number];
/** Up to three people who may share one conversation, for a writer who may not. */
export type ConversationSharers = ClientOutputMap["ConversationSharers"];
export type ConversationSharer = ConversationSharers["items"][number];
export type ArtifactAccessPage = ClientOutputMap["Page<ArtifactAccessGrant>"];
export type ArtifactAccessGrant = ArtifactAccessPage["items"][number];
/** Up to three people who may share one document, for a writer who may not. */
export type ArtifactSharers = ClientOutputMap["ArtifactSharers"];
export type ArtifactSharer = ArtifactSharers["items"][number];
/**
 * Where a mention is being written: a task's conversation, or a document's
 * comment thread. A comment thread is read by version, but access is given to
 * the document, so a comment source names both.
 */
export type MentionSource =
  | { readonly kind: "conversation"; readonly id: string }
  | {
    readonly kind: "comment";
    /** The document version the comment is on (the picker reads by version). */
    readonly id: string;
    /** The document the access is given to. */
    readonly artifactId: string;
  };

export type EvaluationBatch = ClientOutputMap["EvaluationBatch"];
export type EvaluationBatchPage = ClientOutputMap["Page<EvaluationBatch>"];
export type EvaluationBatchResultPage =
  ClientOutputMap["Page<EvaluationBatchResult>"];
export type EvaluationBatchResult = EvaluationBatchResultPage["items"][number];
export type EvaluationComparison = ClientOutputMap["EvaluationComparison"];
export type EvaluationBatchCreate = ClientInputMap["EvaluationBatchCreate"];
export type EvaluationDatasetPage = ClientOutputMap["Page<EvaluationDataset>"];
export type EvaluationDataset = EvaluationDatasetPage["items"][number];
export type EvaluationDefinitionPage =
  ClientOutputMap["Page<EvaluationDefinition>"];
export type EvaluationDefinition = EvaluationDefinitionPage["items"][number];
export type EvaluationAttemptPage = ClientOutputMap["Page<EvaluationAttempt>"];
export type EvaluationAttempt = EvaluationAttemptPage["items"][number];
/** What one measured result can be: the seven states the server keeps. */
export type EvaluationResultState = EvaluationBatchResult["state"];

export type OrganizationAccessPage =
  ClientOutputMap["Page<OrganizationAccess>"];
export type OrganizationAccess = OrganizationAccessPage["items"][number];
export type OrganizationInvitationRecipient =
  ClientOutputMap["OrganizationInvitationRecipient"];
export type OrganizationInvitationRecipientResult =
  ClientOutputMap["OrganizationInvitationRecipientResult"];
export type OrganizationInvitationPreview =
  ClientOutputMap["OrganizationInvitationPreview"];
export type BrowserSessionList = ClientOutputMap["BrowserSessionList"];
export type BrowserSession = BrowserSessionList["items"][number];
export type ConnectedClientList = ClientOutputMap["ConnectedClientList"];
export type ConnectedClient = ConnectedClientList["items"][number];
export type ConnectedClientRevocation =
  ClientOutputMap["ConnectedClientRevocation"];
export type BrowserSessionRevocation =
  ClientOutputMap["BrowserSessionRevocation"];
export type BrowserSessionRevocationCount =
  ClientOutputMap["BrowserSessionRevocationCount"];
export type ApplicationListResponse = ClientOutputMap["Page<Application>"];
export type RepositoryListResponse = ClientOutputMap["Page<Repository>"];
export type RepositoryBranchListResponse =
  ClientOutputMap["Page<RepositoryBranch>"];
export type RepositoryProfileListResponse =
  ClientOutputMap["Page<RepositoryProfile>"];
export type ApplicationResponse = ClientOutputMap["Application"];
export type WorkflowDefinitionResponse = ClientOutputMap["Workflow"];
export type WorkflowDefinitionListResponse = ClientOutputMap["Page<Workflow>"];
export type WorkflowVersionResponse = ClientOutputMap["WorkflowVersion"];
export type WorkflowEditProposalResponse =
  ClientOutputMap["WorkflowEditProposal"];
export type WorkflowEditProposalDecision = "approve" | "reject";
/** Every skill the steps of one workflow version name, as the reader may see them. */
export type WorkflowVersionSkills = ClientOutputMap["WorkflowVersionSkills"];
export type SeatMemoryListResponse = ClientOutputMap["Page<SeatMemoryEntry>"];
export type SeatMemoryEntry = SeatMemoryListResponse["items"][number];
export type SeatMemoryRetiredResponse = ClientOutputMap["SeatMemoryRetired"];
export type WorkflowStepSkill = WorkflowVersionSkills["items"][number];
/** One skill as the picker lists it: its name and scope, and the active version people attach. */
export type SkillResponse = ClientOutputMap["Skill"];
export type SkillListResponse = ClientOutputMap["Page<Skill>"];
export type ReferenceSearchResponse = ClientOutputMap["ReferenceSearchResults"];
export type ReferenceSearchGroup = ReferenceSearchResponse["groups"][number];
export type ReferenceSearchItem = ReferenceSearchGroup["items"][number];
export type ReferenceResolution = ClientOutputMap["ReferenceResolution"];
export type ResolvedReference = ReferenceResolution["items"][number];

export type TaskReferenceListResponse = ClientOutputMap["TaskReferenceList"];
export type TaskReferenceItem = TaskReferenceListResponse["items"][number];
/** Who a skill belongs to: comes with Bakery, the organization's, or one person's own. */
export type SkillScope = SkillResponse["scope"];
/** One revision of a skill, draft, published or retired, with its file manifest. */
export type SkillVersionResponse = ClientOutputMap["SkillVersion"];
export type SkillCreate = ClientInputMap["SkillCreate"];
export type SkillSourceCreate = ClientInputMap["SkillSourceCreate"];
export type SkillImport = ClientInputMap["SkillImport"];
export type SkillImportResult = ClientOutputMap["SkillImportResult"];
export type SkillImportRun = ClientOutputMap["Run"];
export type SkillSourceCheck = ClientOutputMap["SkillSourceUpdateCheck"];
export type SkillDraftResponse = ClientOutputMap["SkillDraft"];
export type SkillDraftFileResponse = ClientOutputMap["SkillDraftFile"];
export type SkillDraftCheckResponse = ClientOutputMap["SkillDraftCheck"];
export type SkillDraftUpdate = Omit<ClientInputMap["SkillDraftUpdate"], "id">;
export type SkillDraftFileSave = Omit<
  ClientInputMap["SkillDraftFileSave"],
  "id"
>;
export type SkillVersionListResponse = ClientOutputMap["Page<SkillVersion>"];
/** One agent or workflow version that names a skill, and which of its versions. */
export type SkillUsageListResponse = ClientOutputMap["Page<SkillUsage>"];
export type SkillUsage = SkillUsageListResponse["items"][number];
/** One shared workflow step the owner of a private skill let use it. */
export type SkillUseGrantListResponse = ClientOutputMap["Page<SkillUseGrant>"];
export type SkillUseGrant = SkillUseGrantListResponse["items"][number];
/** Where a skill was added from: a git repository, a web address or an uploaded bundle. */
export type SkillSource = ClientOutputMap["SkillSource"];
export type WorkflowVersionListResponse =
  ClientOutputMap["Page<WorkflowVersion>"];
export type WorkflowStartAddressResponse =
  ClientOutputMap["WorkflowStartAddress"];
export type WorkflowDraftRevisionListResponse =
  ClientOutputMap["Page<WorkflowDraftRevision>"];
export type WorkflowDraftRevisionResponse =
  WorkflowDraftRevisionListResponse["items"][number];
export type DefinitionUpdate = ClientInputMap["DefinitionUpdate"];
export type AgentVersionResponse = ClientOutputMap["AgentVersion"];
export type AgentVersionListResponse = ClientOutputMap["Page<AgentVersion>"];
export type AgentVersionCreateInput = ClientInputMap["AgentVersionCreate"];
export type AgentDefinitionResponse = ClientOutputMap["AgentDefinition"];
export type MemoryEntryResponse = ClientOutputMap["MemoryEntry"];
export type MemoryEntryListResponse = ClientOutputMap["Page<MemoryEntry>"];
export type MemoryRevisionResponse = ClientOutputMap["MemoryRevision"];
export type MemoryRevisionCreateInput = ClientInputMap["MemoryRevisionCreate"];
export type MemoryRevisionListResponse =
  ClientOutputMap["Page<MemoryRevision>"];
export type AgentDefinitionListResponse =
  ClientOutputMap["Page<AgentDefinition>"];
export type RepositoryResponse = ClientOutputMap["Repository"];
export type RepositoryProfileResponse = ClientOutputMap["RepositoryProfile"];
export type RepositoryCheckHostsResponse =
  ClientOutputMap["RepositoryCheckHosts"];
export type RepositoryCheckHostEntry =
  RepositoryCheckHostsResponse["hosts"][number];
export type RepositoryPreviewCommandResponse =
  ClientOutputMap["RepositoryPreviewCommand"];
export type PreviewStartResponse = ClientOutputMap["PreviewStart"];
export type SimulatorOverviewResponse = ClientOutputMap["SimulatorOverview"];
export type SimulatorInput = ClientInputMap["SimulatorInput"];
export type SimulatorInputResponse = ClientOutputMap["SimulatorInputResult"];
/** The rules in force for one repository, each with where it came from, and what could check them. */
export type RepositoryEffectiveRulesResponse =
  ClientOutputMap["RepositoryEffectiveRules"];
/** The latest published organization rules baseline, or the empty one at revision 0. */
export type OrganizationRepositoryRulesResponse =
  ClientOutputMap["OrganizationRepositoryRulesRead"];
export type OrganizationRepositoryRuleVersionListResponse =
  ClientOutputMap["Page<OrganizationRepositoryRuleVersion>"];
/** What publishing a draft would do to the organization's repositories: counts, and one page of them. */
export type OrganizationRepositoryRulePreviewResponse =
  ClientOutputMap["RepositoryRulePreviewOrganization"];
/** A published revision of the organization's rules. */
export type OrganizationRepositoryRuleVersionResponse =
  ClientOutputMap["OrganizationRepositoryRuleVersion"];
/** The entries of a draft, as the preview and publication take them. */
export type OrganizationRepositoryRuleEntries =
  ClientInputMap["RepositoryRuleVersionCreate"]["entries"];
export type ApplicationCreate = ClientInputMap["ApplicationCreate"];
export type ApplicationUpdate = ClientInputMap["ApplicationUpdate"];
export type RepositoryCreate = ClientInputMap["RepositoryCreate"];
export type RepositoryUpdate = ClientInputMap["RepositoryUpdate"];
export type RepositoryProfileCreate = ClientInputMap["RepositoryProfileCreate"];
export type RepositoryOnboardingResponse =
  ClientOutputMap["RepositoryOnboarding"];
export type RepositoryProfileObservationResponse =
  ClientOutputMap["RepositoryProfileObservation"];
export type ArtifactQuery = ClientInputMap["ArtifactQuery"];
export type ArtifactVersionImport = ClientInputMap["ArtifactVersionImport"];
export type ArtifactExtractQuery = ClientInputMap["ArtifactExtractQuery"];
export type ArtifactContentQuery = ClientInputMap["ContentRangeQuery"];
export type ArtifactCursorQuery = ClientInputMap["CursorQuery"];
export type ArtifactListResponse = ClientOutputMap["Page<Artifact>"];
export type ArtifactResponse = ClientOutputMap["Artifact"];
export type ArtifactVersionListResponse =
  ClientOutputMap["Page<ArtifactVersionMetadata>"];
export type ArtifactVersionResponse =
  ClientOutputMap["ArtifactVersionMetadata"];
export type ArtifactExtractionResponse = ClientOutputMap["ArtifactExtraction"];
export type ArtifactCommentQuery = ClientInputMap["CommentQuery"];
export type ArtifactCommentCreate = ClientInputMap["ArtifactCommentCreate"];
export type ArtifactCommentUpdate = ClientInputMap["ArtifactCommentUpdate"];
export type ArtifactCommentResponse = ClientOutputMap["ArtifactComment"];
export type ArtifactCommentListResponse =
  ClientOutputMap["Page<ArtifactComment>"];
export type ArtifactUpdate = ClientInputMap["ArtifactUpdate"];
export type ArtifactPinResponse = ClientOutputMap["ArtifactPinResult"];
/** The active shared draft of an artifact (`POST /v1/artifacts/{id}/drafts`). */
export type DraftResponse = ClientOutputMap["Draft"];
/** One publication of a draft checkpoint as a new immutable version. */
export type DraftPublicationResponse = ClientOutputMap["DraftPublication"];
export type DraftPublicationCreate = ClientInputMap["DraftPublicationCreate"];
/** One agent suggestion on a draft, with the state it is in. */
export type DraftSuggestionResponse = ClientOutputMap["DraftSuggestion"];
/** A page of the agent suggestions made on a draft. */
export type DraftSuggestionPageResponse =
  ClientOutputMap["Page<DraftSuggestion>"];
export type ArtifactStorageResponse = ClientOutputMap["ArtifactStorage"];
export type ArtifactPreviewGrantResponse =
  ClientOutputMap["ArtifactPreviewGrant"];
export type ArtifactPreviewAvailabilityResponse =
  ClientOutputMap["ArtifactPreviewAvailability"];
/** The app a worker is running for a run, as the server reads it now (no route key or port). */
export type RunPreviewResponse = ClientOutputMap["Preview"];
/** A page of a run's previews, newest first. */
export type RunPreviewPageResponse = ClientOutputMap["Page<Preview>"];
/** A one-use grant (valid 30 seconds) to open one running preview, and how long the session lasts. */
export type PreviewAccessResponse = ClientOutputMap["PreviewAccessResult"];
export type PreviewAvailabilityResponse =
  ClientOutputMap["PreviewAvailability"];
export type MessageCreate = ClientInputMap["MessageCreate"];
export type ConversationCreate = ClientInputMap["ConversationCreate"];
export type ConversationResponse = ClientOutputMap["Conversation"];
export type MessageResponse = ClientOutputMap["Message"];
export type MessageListResponse = ClientOutputMap["Page<Message>"];
export type ConversationTurnResponse = ClientOutputMap["ConversationTurn"];
export type ConversationTurnListResponse =
  ClientOutputMap["Page<ConversationTurn>"];
export type WorkflowDefinitionProposalResponse =
  ClientOutputMap["WorkflowDefinitionProposal"];
export type WorkflowDefinitionProposalListResponse =
  ClientOutputMap["Page<WorkflowDefinitionProposal>"];
export type PlanRevisionResponse = ClientOutputMap["PlanRevision"];
export type PlanRevisionListResponse = ClientOutputMap["Page<PlanRevision>"];
export type ApprovalResponse = ClientOutputMap["Approval"];
export type ApprovalListResponse = ClientOutputMap["Page<Approval>"];
export type ApprovalDecision = ClientInputMap["ApprovalDecision"];
export type QuestionResponse = ClientOutputMap["Question"];
export type QuestionListResponse = ClientOutputMap["Page<Question>"];
export type QuestionAnswer = ClientInputMap["QuestionAnswer"];
export type ConversationParticipantListResponse =
  ClientOutputMap["Page<ConversationParticipant>"];
export type TaskModelListResponse = ClientOutputMap["TaskModelList"];
export type CoordinationPlanResponse = ClientOutputMap["CoordinationPlan"];
export type CoordinationPlanListResponse =
  ClientOutputMap["Page<CoordinationPlan>"];
export type TaskRepositoryListResponse =
  ClientOutputMap["Page<TaskRepository>"];
export type ApplicationRepositoryRoleListResponse =
  ClientOutputMap["Page<ApplicationRepositoryRole>"];
export type RoleBindingListResponse = ClientOutputMap["Page<RoleBinding>"];
export type RoleBindingResponse = ClientOutputMap["RoleBinding"];
export type RoleBindingCreate = ClientInputMap["RoleBindingCreate"];
export type RoleBindingUpdate = ClientInputMap["RoleBindingUpdate"];
export type RepositoryBindingSelector =
  ClientInputMap["RepositoryBindingSelector"];
export type RepositoryBindingResolution =
  ClientOutputMap["RepositoryBindingResolution"];

export type ListRepositoryRolesOptions = Readonly<{
  organizationId: string;
  applicationId: string;
  cursor?: string;
  limit?: number;
  signal?: AbortSignal;
}>;
export type CreateRepositoryRoleOptions = Readonly<{
  organizationId: string;
  input: RoleBindingCreate;
  idempotencyKey?: string;
  signal?: AbortSignal;
}>;
export type UpdateRepositoryRoleOptions = Readonly<{
  organizationId: string;
  applicationId: string;
  roleId: string;
  input: RoleBindingUpdate;
  idempotencyKey?: string;
  signal?: AbortSignal;
}>;
export type ResolveRepositoryRoleOptions = Readonly<{
  organizationId: string;
  applicationId: string;
  input: RepositoryBindingSelector;
  signal?: AbortSignal;
}>;

export type ListArtifactsOptions = Readonly<
  ArtifactQuery & {
    organizationId: string;
    signal?: AbortSignal;
  }
>;
export type GetArtifactStorageOptions = Readonly<{
  organizationId: string;
  signal?: AbortSignal;
}>;
export type GetArtifactPreviewAvailabilityOptions = Readonly<{
  organizationId: string;
  signal?: AbortSignal;
}>;
export type CreateArtifactPreviewOptions = Readonly<{
  organizationId: string;
  versionId: string;
  signal?: AbortSignal;
}>;
export type RevokeArtifactPreviewOptions = Readonly<{
  organizationId: string;
  grantId: string;
  idempotencyKey: string;
  signal?: AbortSignal;
}>;
export type GetArtifactOptions = Readonly<{
  organizationId: string;
  id: string;
  signal?: AbortSignal;
}>;
export type ListArtifactVersionsOptions = Readonly<
  ArtifactCursorQuery & {
    organizationId: string;
    artifactId: string;
    signal?: AbortSignal;
  }
>;
export type GetArtifactContentOptions = Readonly<
  ArtifactContentQuery & {
    organizationId: string;
    versionId: string;
    ifRange?: string;
    ifNoneMatch?: string;
    expectedSha256?: string;
    /**
     * Caller bound on the body. A larger advertised length, or a stream that
     * crosses it, is cancelled and reported as an invalid response with status
     * {@link ARTIFACT_CONTENT_OVER_LIMIT_STATUS}.
     */
    maxBytes?: number;
    signal?: AbortSignal;
  }
>;
export type ImportArtifactVersionOptions = Readonly<{
  organizationId: string;
  artifactId: string;
  input: ArtifactVersionImport;
  ifMatch: string;
  idempotencyKey?: string;
  signal?: AbortSignal;
}>;
export type ExtractArtifactVersionOptions = Readonly<
  ArtifactExtractQuery & {
    organizationId: string;
    versionId: string;
    signal?: AbortSignal;
  }
>;

export type ArtifactProbeResponse = ClientOutputMap["ArtifactProbeAnswer"];

export type ReadArtifactProbeOptions = Readonly<{
  organizationId: string;
  versionId: string;
  signal?: AbortSignal;
}>;

export type ListArtifactCommentsOptions = Readonly<
  ArtifactCommentQuery & {
    organizationId: string;
    versionId: string;
    signal?: AbortSignal;
  }
>;
export type ListArtifactCommentsAcrossVersionsOptions = Readonly<
  ArtifactCommentQuery & {
    organizationId: string;
    artifactId: string;
    signal?: AbortSignal;
  }
>;
export type CreateArtifactCommentOptions = Readonly<{
  organizationId: string;
  versionId: string;
  input: ArtifactCommentCreate;
  idempotencyKey: string;
  signal?: AbortSignal;
}>;
export type UpdateArtifactCommentOptions = Readonly<{
  organizationId: string;
  id: string;
  input: ArtifactCommentUpdate;
  ifMatch: string;
  idempotencyKey: string;
  signal?: AbortSignal;
}>;
export type UpdateArtifactOptions = Readonly<{
  organizationId: string;
  id: string;
  input: ArtifactUpdate;
  ifMatch: string;
  idempotencyKey: string;
  signal?: AbortSignal;
}>;
export type CreateConversationOptions = Readonly<{
  organizationId: string;
  input: ConversationCreate;
  idempotencyKey: string;
  signal?: AbortSignal;
}>;
export type CreateMessageOptions = Readonly<{
  organizationId: string;
  conversationId: string;
  input: MessageCreate;
  idempotencyKey: string;
  signal?: AbortSignal;
}>;

export type ArtifactContentResponse =
  | Readonly<{
    status: 200;
    contentType: string;
    contentLength: number;
    contentDigest: string;
    content: Uint8Array;
    contentRange?: undefined;
    contentDisposition: string | null;
  }>
  | Readonly<{
    status: 206;
    contentType: string;
    contentLength: number;
    contentDigest: string;
    content: Uint8Array;
    contentRange: string;
    contentDisposition: string | null;
  }>
  | Readonly<{
    status: 304;
    contentType: string;
    contentLength: 0;
    contentDigest: string;
    content: null;
    contentRange?: undefined;
    contentDisposition: string | null;
  }>
  | Readonly<{
    status: 416;
    contentType: string;
    contentLength: 0;
    contentDigest: string;
    content: Uint8Array;
    contentRange: string;
    contentDisposition: string | null;
  }>;
export type JobAttemptPage = ClientOutputMap["Page<JobAttemptRead>"];
export type JobAttemptRead = JobAttemptPage["items"][number];

export type OutputStreamPage = ClientOutputMap["OutputStreamPage"];
export type OutputStream = OutputStreamPage["items"][number];
export type OutputReadPage = ClientOutputMap["OutputReadPage"];

export type StorageFolderPage = ClientOutputMap["Page<StorageFolderItem>"];
export type StorageFolderItem = StorageFolderPage["items"][number];
export type FolderOrder = {
  readonly sort: "name" | "size" | "modified";
  readonly direction: "asc" | "desc";
};
export type StorageFileVersionPage =
  ClientOutputMap["Page<StorageFileVersion>"];
export type StorageFileVersion = StorageFileVersionPage["items"][number];
export type StorageFileUsePage = ClientOutputMap["Page<StorageFileUse>"];
export type StorageFileUse = StorageFileUsePage["items"][number];

export type StorageFileAtVersion = ClientOutputMap["StorageFileAtVersion"];
export type TaskTarget = ClientOutputMap["TaskTarget"];
export type TaskTargetSave = ClientInputMap["TaskTargetSave"];
export type BlobUploadLimits = ClientOutputMap["BlobUploadLimits"];
export type BlobUploadSession = ClientOutputMap["BlobUploadSession"];
export type UploadedBlob = ClientOutputMap["Blob"];
export type SavedFile = ClientOutputMap["StorageEntry"];
export type FileSave = ClientInputMap["StorageFilePut"];
export type FileSearchPage = ClientOutputMap["Page<FileSearchHit>"];
export type FileSearchHit = FileSearchPage["items"][number];
export type FileSearchInput = Pick<
  ClientInputMap["FileSearchQuery"],
  | "query"
  | "path"
  | "kind"
  | "mediaGroup"
  | "producerId"
  | "factKey"
  | "factValue"
  | "cursor"
>;
/** What the files of one kind record: each key with each value it holds and how many files hold it. */
export type FileFactPage = ClientOutputMap["Page<FileFact>"];
export type FileFact = FileFactPage["items"][number];
export type LibraryPage = ClientOutputMap["Page<LibraryEntry>"];
export type LibraryEntry = LibraryPage["items"][number];

export type BakeryApiClient = {
  readonly taskTargets: {
    readonly read: (
      organizationId: string,
      taskId: string,
      signal?: AbortSignal,
    ) => Promise<ApiResult<TaskTarget>>;
    readonly save: (
      organizationId: string,
      taskId: string,
      input: TaskTargetSave,
      idempotencyKey: string,
    ) => Promise<ApiResult<TaskTarget>>;
  };
  readonly files: {
    readonly createArtifact: (
      organizationId: string,
      input: ClientInputMap["ArtifactCreate"],
      options: { readonly idempotencyKey: string },
    ) => Promise<ApiResult<ArtifactResponse>>;
    readonly publishUpload: (
      organizationId: string,
      input: ClientInputMap["ArtifactVersionCreate"] & { readonly id: string },
      options: { readonly idempotencyKey: string; readonly version: number },
    ) => Promise<ApiResult<ArtifactVersionResponse>>;
    readonly uploadLimits: (
      organizationId: string,
      signal?: AbortSignal,
    ) => Promise<ApiResult<BlobUploadLimits>>;
    readonly startUpload: (
      organizationId: string,
      input: ClientInputMap["BlobUploadStart"],
      signal?: AbortSignal,
    ) => Promise<ApiResult<BlobUploadSession>>;
    readonly uploadPart: (
      organizationId: string,
      input: ClientInputMap["BlobUploadPart"] & {
        readonly id: string;
        readonly partNumber: string;
      },
      signal?: AbortSignal,
    ) => Promise<ApiResult<BlobUploadSession>>;
    readonly completeUpload: (
      organizationId: string,
      sessionId: string,
      signal?: AbortSignal,
    ) => Promise<ApiResult<UploadedBlob>>;
    readonly save: (
      organizationId: string,
      input: FileSave,
      options: {
        readonly idempotencyKey: string;
        readonly replacing?: number;
        readonly signal?: AbortSignal;
      },
    ) => Promise<ApiResult<SavedFile>>;
    readonly createFolder: (
      organizationId: string,
      path: string,
    ) => Promise<ApiResult<SavedFile>>;
    readonly move: (
      organizationId: string,
      entry: { readonly id: string; readonly version: number },
      destinationPath: string,
    ) => Promise<ApiResult<SavedFile>>;
    readonly trash: (
      organizationId: string,
      entry: { readonly id: string; readonly version: number },
    ) => Promise<ApiResult<SavedFile>>;
    readonly restore: (
      organizationId: string,
      entry: { readonly id: string; readonly version: number },
    ) => Promise<ApiResult<SavedFile>>;
    readonly purge: (
      organizationId: string,
      entryId: string,
    ) => Promise<ApiResult<ClientOutputMap["StoragePurgeResult"]>>;
    /** The caller's top-level folders, in display order, on one page. */
    readonly roots: (
      organizationId: string,
      signal?: AbortSignal,
    ) => Promise<ApiResult<StorageFolderPage>>;
    readonly entries: (
      organizationId: string,
      folderId: string,
      cursor?: string,
      signal?: AbortSignal,
      order?: FolderOrder,
    ) => Promise<ApiResult<StorageFolderPage>>;
    readonly versions: (
      organizationId: string,
      fileId: string,
      cursor?: string,
      signal?: AbortSignal,
    ) => Promise<ApiResult<StorageFileVersionPage>>;
    readonly uses: (
      organizationId: string,
      fileId: string,
      cursor?: string,
      signal?: AbortSignal,
    ) => Promise<ApiResult<StorageFileUsePage>>;
    /** The file a saved version belongs to, from the version id alone. */
    readonly atVersion: (
      organizationId: string,
      versionId: string,
      signal?: AbortSignal,
    ) => Promise<ApiResult<StorageFileAtVersion>>;
    /** Files and library items by name, with the filters of the files page. */
    readonly search: (
      organizationId: string,
      input: FileSearchInput,
      signal?: AbortSignal,
    ) => Promise<ApiResult<FileSearchPage>>;
    /**
     * The address a video or audio element plays a file from. A media element
     * cannot send the organization header, so the organization is in the query,
     * which the server checks against the caller's membership.
     */
    readonly mediaUrl: (
      organizationId: string,
      fileId: string,
      revision?: number,
    ) => string;
    readonly thumbnailUrl: (
      organizationId: string,
      fileId: string,
      revision?: number,
    ) => string;
    /** The facts the files of one kind record, for the Fact filter. */
    readonly facts: (
      organizationId: string,
      kind: string,
      signal?: AbortSignal,
    ) => Promise<ApiResult<FileFactPage>>;
    /** One folder of the read-only library mirror (`/library`, `/library/kinds`). */
    readonly library: (
      organizationId: string,
      path: string,
      cursor?: string,
      signal?: AbortSignal,
    ) => Promise<ApiResult<LibraryPage>>;
    /**
     * A file's bytes: its current version, or the one at `revision`. A `range`
     * asks for part of them, as `bytes=0-0` does to check a digest without
     * reading a whole video into the page.
     */
    readonly content: (
      organizationId: string,
      fileId: string,
      revision: number | undefined,
      signal?: AbortSignal,
      range?: string,
    ) => Promise<ApiResult<ClientOutputMap["BinaryArtifact"]>>;
    /**
     * What the probe measured about this version's bytes, or nulls. A file
     * stored inline has no blob and so no answer yet, which is not a refusal.
     */
    readonly probe: (
      organizationId: string,
      fileId: string,
      revision: number | undefined,
      signal?: AbortSignal,
    ) => Promise<ApiResult<ClientOutputMap["ArtifactProbeAnswer"]>>;
  };
  readonly output: {
    readonly attempts: (
      organizationId: string,
      taskId: string,
      jobId: string,
      cursor?: string,
      signal?: AbortSignal,
    ) => Promise<ApiResult<JobAttemptPage>>;
    readonly list: (
      organizationId: string,
      input: ClientInputMap["OutputStreamListQuery"],
      signal?: AbortSignal,
    ) => Promise<ApiResult<OutputStreamPage>>;
    readonly read: (
      organizationId: string,
      streamId: string,
      signal?: AbortSignal,
    ) => Promise<ApiResult<OutputReadPage>>;
    readonly socketUrl: (organizationId: string) => string;
  };
  /** An agent session's own reads: who ran a step, and what the session did. */
  readonly sessions: {
    readonly list: (
      organizationId: string,
      runStepId: string,
      signal?: AbortSignal,
    ) => Promise<ApiResult<AgentSessionPageResponse>>;
    readonly feed: (
      organizationId: string,
      sessionId: string,
      cursor?: string,
      signal?: AbortSignal,
    ) => Promise<ApiResult<SessionFeedResponse>>;
    /**
     * Opens the session's server-sent event stream. It resumes after the last
     * event id when one is given, and ends when the signal aborts or the
     * connection drops; a refusal comes back as the read route's own problem.
     */
    readonly stream: (
      organizationId: string,
      sessionId: string,
      lastEventId: string | undefined,
      signal: AbortSignal,
    ) => Promise<ApiResult<ReadableStream<Uint8Array>>>;
  };
  readonly readiness: (
    signal?: AbortSignal,
  ) => Promise<ApiResult<HealthResponse>>;
  readonly identity: (
    signal?: AbortSignal,
  ) => Promise<ApiResult<PrincipalIdentity>>;
  readonly installationStatus: (
    signal?: AbortSignal,
  ) => Promise<ApiResult<InstallationStatus>>;
  readonly installationPublicAddress: (
    signal?: AbortSignal,
  ) => Promise<ApiResult<InstallationPublicAddress>>;
  readonly listOrganizations: (
    cursor?: string,
    signal?: AbortSignal,
  ) => Promise<ApiResult<OrganizationAccessPage>>;
  readonly invitations: {
    /** Public: no session, no organization scope. */
    readonly preview: (
      invitationId: string,
      signal?: AbortSignal,
    ) => Promise<ApiResult<OrganizationInvitationPreview>>;
    readonly recipientGet: (
      id: string,
      signal?: AbortSignal,
    ) => Promise<ApiResult<OrganizationInvitationRecipient>>;
    readonly recipientAccept: (
      invitationId: string,
      signal?: AbortSignal,
    ) => Promise<ApiResult<OrganizationInvitationRecipientResult>>;
    readonly recipientReject: (
      invitationId: string,
      signal?: AbortSignal,
    ) => Promise<ApiResult<OrganizationInvitationRecipientResult>>;
  };
  /** `GET`/`PATCH /v1/me/profile`: the signed-in person's own profile. */
  readonly profile: {
    readonly get: (signal?: AbortSignal) => Promise<ApiResult<UserProfile>>;
    /** `version` is the profile version the edit was made against. */
    readonly update: (options: {
      readonly input: UserProfileUpdate;
      readonly version: number;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<UserProfile>>;
  };
  /** Per-organization private presentation state (theme, language, zone). */
  readonly userPreferences: {
    readonly get: (options: {
      readonly organizationId: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<UserPreferences>>;
    /** `input.expectedCasVersion` is the `casVersion` the edit started from. */
    readonly update: (options: {
      readonly organizationId: string;
      readonly input: UserPreferencesUpdate;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<UserPreferences>>;
  };
  readonly organizations: {
    readonly get: (options: {
      readonly organizationId: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<OrganizationRecord>>;
    /** `GET /v1/organizations/{id}/effective-access`: the caller's live role and capabilities. */
    readonly effectiveAccess: (options: {
      readonly organizationId: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<EffectiveAccess>>;
    /** `version` is the organization version the edit was made against. */
    readonly update: (options: {
      readonly organizationId: string;
      readonly input: OrganizationUpdate;
      readonly version: number;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<OrganizationRecord>>;
  };
  readonly auditEvents: {
    /** `GET /v1/audit-events`: the selected organization's audit trail, newest first. */
    readonly list: (options: {
      readonly organizationId: string;
      readonly query: AuditEventsQuery;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<AuditEventPage>>;
    /** `GET /v1/audit-events/export` (paid `audit.export`): a bounded JSON Lines document. */
    readonly export: (options: {
      readonly organizationId: string;
      readonly query: AuditExportQuery;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<AuditExport>>;
  };
  readonly auditRetention: {
    /** `GET /v1/audit-retention`: the organization's retention window. */
    readonly get: (options: {
      readonly organizationId: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<AuditRetention>>;
    /** `PATCH /v1/audit-retention` (paid `audit.retention`). */
    readonly update: (options: {
      readonly organizationId: string;
      readonly input: AuditRetentionUpdate;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<AuditRetention>>;
  };
  readonly organizationRoles: {
    /** `GET /v1/organization-roles`: the organization's custom roles. */
    readonly list: (options: {
      readonly organizationId: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<OrganizationRolePage>>;
    /** `POST /v1/organization-roles` (paid `roles.custom`). */
    readonly create: (options: {
      readonly organizationId: string;
      readonly input: OrganizationRoleCreate;
      readonly idempotencyKey?: string;
    }) => Promise<ApiResult<OrganizationRoleItem>>;
    /** `PATCH /v1/organization-roles/{id}` (paid `roles.custom`). */
    readonly update: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly version: number;
      readonly input: OrganizationRoleUpdate;
      readonly idempotencyKey?: string;
    }) => Promise<ApiResult<OrganizationRoleItem>>;
    /** `DELETE /v1/organization-roles/{id}`; refused while the role has holders. */
    readonly delete: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly version: number;
      readonly idempotencyKey?: string;
    }) => Promise<ApiResult<void>>;
    /** `POST /v1/organization-roles/{id}/members` (paid `roles.custom`). */
    readonly assign: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly principalId: string;
      readonly idempotencyKey?: string;
    }) => Promise<ApiResult<OrganizationRoleItem>>;
    /** `DELETE /v1/organization-roles/{id}/members/{principalId}`. */
    readonly unassign: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly principalId: string;
      readonly idempotencyKey?: string;
    }) => Promise<ApiResult<void>>;
  };
  /** Private plugins published to the organization, and who has them installed. */
  readonly plugins: {
    /** `GET /v1/plugin-packages`: the plugins published in this organization. */
    readonly packages: (options: {
      readonly organizationId: string;
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<PluginPackageListResponse>>;
    /** `GET /v1/plugin-packages/{id}/versions`: the published versions of one plugin. */
    readonly versions: (options: {
      readonly organizationId: string;
      readonly packageId: string;
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<PluginVersionListResponse>>;
    /** `GET /v1/plugin-installs`: the installs this person may see. */
    readonly installs: (options: {
      readonly organizationId: string;
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<PluginInstallListResponse>>;
    /** `GET /v1/plugin-pages`: every page of every plugin that is on and that this person has, for the sidebar. */
    readonly pages: (options: {
      readonly organizationId: string;
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<PluginPageListResponse>>;
    /** `GET /v1/plugin-installs/{id}/pages/{pageId}`: whether one page may be shown, and why not when it may not. */
    readonly page: (options: {
      readonly organizationId: string;
      readonly installId: string;
      readonly pageId: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<PluginPageAccessResponse>>;
    /** `POST /v1/plugin-installs`: installs one published version, for everyone or for one person. */
    readonly install: (options: {
      readonly organizationId: string;
      readonly packageId: string;
      readonly versionId: string;
      readonly scope: "organization" | "personal";
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<PluginInstallResponse>>;
    readonly author: (options: {
      readonly organizationId: string;
      readonly input: PluginAuthoringRunCreateInput;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<PluginAuthoringRunResponse>>;
    readonly authoringRun: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<PluginAuthoringRunResponse>>;
    /** `GET /v1/plugin-installs/{id}/state-items`: what the plugin has saved, with no values in the response. */
    readonly savedData: (options: {
      readonly organizationId: string;
      readonly installId: string;
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<SavedDataPage>>;
    /** `PATCH /v1/plugin-installs/{id}`: turns an install on or off, moves it to another version, or removes it. */
    readonly update: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly version: number;
      readonly change: {
        readonly versionId?: string;
        readonly status?: "enabled" | "disabled" | "uninstalled";
        readonly dismissUpdateFailure?: boolean;
        /** The permissions the new version adds, exactly those shown and no others. */
        readonly approveCapabilities?: PluginApproval;
        /** Bring back the copy of the saved data kept from the version being moved to. */
        readonly restoreState?: boolean;
      };
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<PluginInstallResponse>>;
  };
  /** The apps workers run for a run, shown on their own origin. */
  readonly previews: {
    /** `GET /v1/preview-availability`: whether this deployment can serve previews. */
    readonly availability: (options: {
      readonly organizationId: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<PreviewAvailabilityResponse>>;
    /** `GET /v1/previews?runId=`: the previews of one run, newest first. */
    readonly list: (options: {
      readonly organizationId: string;
      readonly runId: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<RunPreviewPageResponse>>;
    /** `POST /v1/previews/{id}/access`: issues a one-use grant; never cached, retried or stored. */
    readonly access: (options: {
      readonly organizationId: string;
      readonly previewId: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<PreviewAccessResponse>>;
    /** `POST /v1/previews/{id}/stop`: ends the preview for everyone and answers with its new state. */
    readonly stop: (options: {
      readonly organizationId: string;
      readonly previewId: string;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<RunPreviewResponse>>;
  };
  /** Bounded runs of issues: start one, watch it, pause, resume or stop it. */
  readonly batches: {
    /** `GET /v1/batches`: batches newest first, optionally for one repository. */
    readonly list: (options: {
      readonly organizationId: string;
      readonly repositoryId?: string;
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<BatchListResponse>>;
    /** `GET /v1/batches/startable`: the issues a batch in one repository would take now, and the smallest spend that can start one. */
    readonly startable: (options: {
      readonly organizationId: string;
      readonly repositoryId: string;
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<BatchStartableResponse>>;
    /** `GET /v1/batches/{id}`: one batch with the issues it considered. */
    readonly get: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<BatchResponse>>;
    /** `POST /v1/batches`: starts a batch in one repository. */
    readonly create: (options: {
      readonly organizationId: string;
      readonly input: BatchCreateInput;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<BatchResponse>>;
    /** `POST /v1/batches/{id}/pause`, `resume`, `start-next` and `finish`: nothing to send but the batch. */
    readonly control: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly action: "pause" | "resume" | "startNext" | "finish";
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<BatchResponse>>;
    /** `POST /v1/batches/{id}/stop`: stops a batch; `cancelCurrent` also cancels the issue being worked on. */
    readonly stop: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly cancelCurrent: boolean;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<BatchResponse>>;
  };
  /** GitHub issues Bakery has read, and the repositories it takes them from. */
  readonly tickets: {
    /** `GET /v1/external-tickets`: the saved copy of the issues, newest first. */
    readonly list: (options: {
      readonly organizationId: string;
      readonly sourceId?: string;
      readonly state?: string;
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<ExternalTicketListResponse>>;
    /** `GET /v1/external-tickets/{id}`: one issue with its latest check and running request. */
    readonly get: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<ExternalTicketResponse>>;
    /** `POST /v1/external-tickets/{id}/readiness-checks`: asks Bakery to check the issue again. */
    readonly check: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly expectedSourcePolicyRevision: number;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<TicketOperationReceiptResponse>>;
    /** `POST /v1/external-tickets/{id}/requests`: starts work on the issue (or plans it first). */
    readonly request: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly intent: TicketRequestIntent;
      readonly expectedSourcePolicyRevision: number;
      readonly requirementsDigest: string;
      /** The built-in workflow for this issue only; omitted, the repository's own runs. */
      readonly preset?: TicketPresetId;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<TicketRequestResponse>>;
    /**
     * `POST /v1/ticket-requests/{id}/cancellations`: stops a start request that
     * has no run yet. A request with a run is stopped with `controlRun`.
     */
    readonly cancelRequest: (options: {
      readonly organizationId: string;
      readonly requestId: string;
      /** The request's version, sent as the precondition. */
      readonly version: number;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<TicketRequestViewResponse>>;
    /** `GET /v1/ticket-sources`: the repositories Bakery takes issues from. */
    readonly sources: (options: {
      readonly organizationId: string;
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<TicketSourceListResponse>>;
    /** `POST /v1/ticket-sources`: starts taking issues from a repository. Admin only. */
    readonly createSource: (options: {
      readonly organizationId: string;
      readonly input: TicketSourceCreate;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<TicketSourceResponse>>;
    /** `PATCH /v1/ticket-sources/{id}`: turn a repository on or off, or change its labels. Admin only. */
    readonly updateSource: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly input: TicketSourceUpdate;
      readonly version: number;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<TicketSourceResponse>>;
    /** `GET /v1/ticket-sources/{id}`: one repository's issue settings. */
    readonly source: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<TicketSourceResponse>>;
    /** `POST /v1/ticket-sources/{id}/previews`: reads GitHub again and answers how each issue would be judged under the saved settings; stores nothing. */
    readonly preview: (options: {
      readonly organizationId: string;
      readonly sourceId: string;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<TicketPreviewResultResponse>>;
    /** `GET /v1/ticket-sources/{id}/people/{login}`: turns a GitHub username into the id the settings store. */
    readonly lookupPerson: (options: {
      readonly organizationId: string;
      readonly sourceId: string;
      readonly login: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<TicketSourcePersonResponse>>;
    /** `POST /v1/ticket-sources/{id}/syncs`: asks Bakery to read GitHub again. Admin only. */
    readonly sync: (options: {
      readonly organizationId: string;
      readonly sourceId: string;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<TicketOperationReceiptResponse>>;
    /** `GET /v1/ticket-task-links`: the tasks linked to one issue, or the issues one task is linked to. Name exactly one of the two. */
    readonly links: (options: {
      readonly organizationId: string;
      readonly externalTicketId?: string;
      readonly taskId?: string;
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<TicketTaskLinkListResponse>>;
    /** `GET /v1/ticket-requests`: the work started from one issue, newest first, with its progress. */
    readonly requests: (options: {
      readonly organizationId: string;
      readonly externalTicketId: string;
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<TicketRequestViewListResponse>>;
    /** `GET /v1/ticket-sources/{id}/labels`: the labels GitHub lists for the repository, read live. */
    readonly labels: (options: {
      readonly organizationId: string;
      readonly sourceId: string;
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<TicketSourceLabelListResponse>>;
    /** `POST /v1/ticket-task-links/{id}/note-syncs`: asks Bakery to update its note on the GitHub issue again. */
    readonly resyncNote: (options: {
      readonly organizationId: string;
      readonly linkId: string;
      readonly version: number;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<TicketTaskLinkResponse>>;
    /** `GET /v1/ticket-sources/{id}/routing-rules`: which labels send an issue to which repository. */
    readonly routingRules: (options: {
      readonly organizationId: string;
      readonly sourceId: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<TicketRoutingRuleSetResponse>>;
    /** `PUT /v1/ticket-sources/{id}/routing-rules`: replaces the whole list of rules. Admin only. */
    readonly replaceRoutingRules: (options: {
      readonly organizationId: string;
      readonly sourceId: string;
      readonly input: TicketRoutingRulesReplace;
      readonly version: number;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<TicketRoutingRuleSetResponse>>;
  };
  readonly workers: {
    readonly list: (options: {
      readonly organizationId: string;
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerListResponse>>;
    readonly get: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerResponse>>;
    readonly enroll: (options: {
      readonly organizationId: string;
      readonly input: WorkerEnrollmentCreate;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerEnrollmentResponse>>;
    readonly repairEnrollment: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerEnrollmentResponse>>;
    /** `PATCH /v1/workers/{id}`: the mode an administrator asks of a machine (`status`: online, offline, draining). */
    readonly update: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly input: WorkerUpdate;
      readonly version?: number;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerResponse>>;
    /** `POST /v1/workers/{id}/revocations`: retire a machine; its sign-in to Bakery ends for good. */
    readonly revoke: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly version?: number;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerResponse>>;
  };
  readonly modelProviderAccounts: {
    readonly list: (options: {
      readonly organizationId: string;
      readonly cursor?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<ModelProviderAccountListResponse>>;
  };
  /** The models work may be sent to (`/v1/provider-routes`). The server lists them for the whole organization. */
  readonly providerRoutes: {
    readonly list: (options: {
      readonly organizationId: string;
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<ProviderRouteListResponse>>;
    /** Why a model is in trouble, and since when. */
    readonly health: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<RouteHealthResponse>>;
    /** Administrators only. A new model starts turned on and not yet tried. */
    readonly create: (options: {
      readonly organizationId: string;
      readonly input: ProviderRouteCreate;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<ProviderRouteResponse>>;
    /** Administrators only: turn a model on or off. `version` is the one last read (`If-Match`). */
    readonly update: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly input: ProviderRouteUpdate;
      readonly version?: number;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<ProviderRouteResponse>>;
  };
  readonly machines: {
    readonly dispatchBlockers: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<DispatchBlockersResponse>>;
    readonly models: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<MachineModelListResponse>>;
  };
  readonly workerLinkRequests: {
    readonly find: (options: {
      readonly organizationId: string;
      readonly userCode: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerLinkRequestResponse>>;
    readonly approve: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly input: WorkerLinkRequestApprove;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerLinkRequestResponse>>;
    readonly decline: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerLinkRequestResponse>>;
  };
  readonly workerEnrollments: {
    readonly list: (options: {
      readonly organizationId: string;
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerEnrollmentListResponse>>;
    readonly get: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<EnrollmentStatus>>;
    readonly cancel: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly version?: number;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<EnrollmentStatus>>;
    readonly replace: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly version?: number;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerEnrollmentResponse>>;
  };
  readonly workerAgents: {
    readonly list: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerAgentListResponse>>;
    readonly setEnabled: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly agentKey: string;
      readonly enabled: boolean;
      readonly version: number;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerAgentResponse>>;
    readonly setAutoUpdate: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly agentKey: string;
      readonly autoUpdate: boolean;
      readonly version: number;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerAgentResponse>>;
  };
  readonly workerComponents: {
    readonly list: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerComponentListResponse>>;
  };
  readonly workerMaintenance: {
    readonly refreshInventory: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerMaintenanceResponse>>;
    readonly get: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly operationId: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerMaintenanceResponse>>;
    readonly changeSoftware: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly verb: "install_component" | "update_component";
      readonly componentKey: string;
      readonly targetVersion: string;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerMaintenanceResponse>>;
    readonly list: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerMaintenanceListResponse>>;
    readonly cancel: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly operationId: string;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerMaintenanceResponse>>;
  };
  readonly workerAttempts: {
    readonly list: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly state: WorkerAttemptState;
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerAttemptListResponse>>;
  };
  readonly workerProviderBindings: {
    readonly list: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerProviderBindingListResponse>>;
    /** `POST /v1/workers/:id/provider-bindings`: one binding for a component the machine reported. */
    readonly create: (options: {
      readonly organizationId: string;
      readonly workerId: string;
      readonly input: WorkerProviderBindingCreate;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerProviderBindingResponse>>;
    readonly listAll: (options: {
      readonly organizationId: string;
      readonly q?: string;
      readonly status?: ProviderSignInStatus;
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<ProviderSignInListResponse>>;
    readonly listSignIns: (options: {
      readonly organizationId: string;
      readonly workerId: string;
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<ProviderSignInListResponse>>;
    readonly disable: (options: {
      readonly organizationId: string;
      readonly workerId: string;
      readonly bindingId: string;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerProviderBindingResponse>>;
    readonly enable: (options: {
      readonly organizationId: string;
      readonly workerId: string;
      readonly bindingId: string;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerProviderBindingResponse>>;
    readonly check: (options: {
      readonly organizationId: string;
      readonly workerId: string;
      readonly bindingId: string;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerProviderBindingResponse>>;
    readonly signOut: (options: {
      readonly organizationId: string;
      readonly workerId: string;
      readonly bindingId: string;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerProviderBindingResponse>>;
    readonly chooseAccount: (options: {
      readonly organizationId: string;
      readonly workerId: string;
      readonly bindingId: string;
      readonly modelProviderAccountId: string;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerProviderBindingResponse>>;
  };
  readonly workerProviderAuth: {
    readonly create: (options: {
      readonly organizationId: string;
      readonly workerId: string;
      readonly bindingId: string;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerProviderAuthAttemptCreatedResponse>>;
    readonly get: (options: {
      readonly organizationId: string;
      readonly workerId: string;
      readonly bindingId: string;
      readonly authAttemptId: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerProviderAuthAttemptResponse>>;
    readonly cancel: (options: {
      readonly organizationId: string;
      readonly workerId: string;
      readonly bindingId: string;
      readonly authAttemptId: string;
      readonly idempotencyKey?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<WorkerProviderAuthAttemptResponse>>;
  };
  readonly principals: {
    /** `GET /v1/principals`: the organization's members, service accounts and workers. */
    readonly list: (options: {
      readonly organizationId: string;
      /** The page after this cursor; omitted for the first. */
      readonly cursor?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<PrincipalPage>>;
  };
  readonly installationAuditEvents: {
    /** `GET /v1/installation/audit-events`: installation-level audit rows, newest first. */
    readonly list: (options: {
      readonly query: AuditEventsQuery;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<AuditEventPage>>;
  };
  readonly scimConnection: {
    /** `GET /v1/scim-connection`: the selected organization's SCIM connection, without secrets. */
    readonly get: (options: {
      readonly organizationId: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<ScimConnection>>;
    /** `POST /v1/scim-connection`: creates the connection; the secret is returned once. */
    readonly create: (options: {
      readonly organizationId: string;
      readonly input: ScimConnectionCreate;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<ScimConnectionCreated>>;
    /** `POST /v1/scim-connection/rotate`: issues a replacement secret, returned once. */
    readonly rotate: (options: {
      readonly organizationId: string;
      readonly input: ScimConnectionRotate;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<ScimConnectionCreated>>;
    /** `POST /v1/scim-connection/revoke`: ends provisioning access. */
    readonly revoke: (options: {
      readonly organizationId: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<ScimConnection>>;
  };
  readonly installationCapabilities: {
    readonly get: (
      signal?: AbortSignal,
    ) => Promise<ApiResult<InstallationCapabilities>>;
  };
  /**
   * Where Bakery sends its measurements (#739); installation administrators
   * with a browser session only. A result never carries a secret.
   */
  readonly telemetryDestinations: {
    /** `GET /v1/installation/telemetry-destinations`: the kinds, the measurements, the providers and one page of the destinations that match the search and filters. */
    readonly list: (
      query?: TelemetryDestinationListQuery,
      signal?: AbortSignal,
    ) => Promise<ApiResult<TelemetryDestinationList>>;
    /** `GET /v1/installation/telemetry-destinations/{id}`: one destination with its kind, provider and the measurements. */
    readonly get: (
      id: string,
      signal?: AbortSignal,
    ) => Promise<ApiResult<TelemetryDestinationDetail>>;
    /** `POST /v1/installation/telemetry-destinations`: adds one. */
    readonly create: (options: {
      readonly input: TelemetryDestinationCreate;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<TelemetryDestination>>;
    /** `PATCH /v1/installation/telemetry-destinations/{id}`: changes one, with its version as If-Match. */
    readonly update: (options: {
      readonly id: string;
      readonly input: Omit<TelemetryDestinationUpdate, "id">;
      readonly version: number;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<TelemetryDestination>>;
    /** `DELETE /v1/installation/telemetry-destinations/{id}`: removes one, with its version as If-Match. */
    readonly remove: (options: {
      readonly id: string;
      readonly version: number;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<undefined>>;
    /** `POST /v1/installation/telemetry-destination-tests`: sends one harmless message and reports the answer. */
    readonly test: (options: {
      readonly input: TelemetryDestinationTest;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<TelemetryDestinationTestResult>>;
  };
  readonly alertRules: {
    readonly list: (signal?: AbortSignal) => Promise<ApiResult<AlertRuleList>>;
    readonly update: (options: {
      readonly input: AlertRuleUpdate;
      readonly version: number;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<AlertRule>>;
  };
  readonly alertChannels: {
    readonly list: (
      signal?: AbortSignal,
    ) => Promise<ApiResult<AlertChannelList>>;
    readonly create: (options: {
      readonly input: AlertChannelCreate;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<AlertChannelSecretIssued>>;
    readonly update: (options: {
      readonly id: string;
      readonly input: Omit<AlertChannelUpdate, "id">;
      readonly version: number;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<AlertChannel>>;
    readonly remove: (options: {
      readonly id: string;
      readonly version: number;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<undefined>>;
    readonly test: (options: {
      readonly id: string;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<AlertChannelTestResult>>;
    readonly rotateSecret: (options: {
      readonly id: string;
      readonly version: number;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<AlertChannelSecretIssued>>;
  };
  readonly sandboxProviders: {
    readonly list: (
      organizationId: string,
      signal?: AbortSignal,
    ) => Promise<ApiResult<SandboxProviderList>>;
    readonly create: (options: {
      readonly input: SandboxProviderCreate;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<SandboxProvider>>;
    readonly update: (options: {
      readonly id: string;
      readonly input: Omit<SandboxProviderUpdate, "id">;
      readonly version: number;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<SandboxProvider>>;
    readonly test: (options: {
      readonly id: string;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<SandboxProviderTestResult>>;
  };
  readonly alerts: {
    readonly list: (
      query?: AlertListQuery,
      signal?: AbortSignal,
    ) => Promise<ApiResult<AlertList>>;
  };
  readonly agentDefaults: {
    readonly get: (options: {
      readonly organizationId: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<AgentDefaults>>;
    readonly listOptions: (options: {
      readonly organizationId: string;
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<AgentDefaultChoicePage>>;
    readonly put: (options: {
      readonly organizationId: string;
      readonly input: AgentDefaultsPut;
      readonly version: number;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<AgentDefaults>>;
  };
  readonly spendSettings: {
    readonly get: (options: {
      readonly organizationId: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<SpendSettings>>;
  };
  readonly accountSwitchingRules: {
    readonly get: (options: {
      readonly organizationId: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<AccountSwitchingRules>>;
    readonly put: (options: {
      readonly organizationId: string;
      readonly input: AccountSwitchingRulesPut;
      readonly version: number;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<AccountSwitchingRules>>;
  };
  readonly storageSettings: {
    /** `GET /v1/storage/settings`: the organization's storage limits and how much of the quota is used. */
    readonly get: (options: {
      readonly organizationId: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<StorageSettings>>;
    /** `PUT /v1/storage/settings`: replace every limit; `version` 0 is the first save and sends no If-Match. */
    readonly put: (options: {
      readonly organizationId: string;
      readonly input: StorageSettingsPut;
      readonly version: number;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<StorageSettings>>;
  };
  readonly usage: {
    /** `GET /v1/usage`: the installation's usage summary (administrators only). */
    readonly list: (options: {
      readonly query: UsageQuery;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<UsageSummary>>;
  };
  readonly metrics: {
    /** `GET /v1/metrics`: one delivery metric over a window. */
    readonly get: (options: {
      readonly organizationId: string;
      readonly query: MetricsQuery;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<MetricSeries>>;
    /** `GET /v1/metrics/sources`: the records behind it, keyset paged. */
    readonly sources: (options: {
      readonly organizationId: string;
      readonly query: MetricSourcesQuery;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<MetricSourcePage>>;
  };
  readonly installationRestore: {
    readonly get: (
      signal?: AbortSignal,
    ) => Promise<ApiResult<InstallationRestore | null>>;
    /** `POST /v1/installation/restore/steps`: takes the next step with the typed backup name. Idempotency-Key is required; a browser session only. */
    readonly step: (options: {
      readonly step: InstallationRestoreStep;
      readonly confirmation: string;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<InstallationRestore>>;
  };
  readonly backups: {
    readonly status: (
      signal?: AbortSignal,
    ) => Promise<ApiResult<BackupStatus>>;
    readonly list: (options: {
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<BackupRunPage>>;
    readonly drills: (options: {
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<BackupDrillPage>>;
    readonly start: (options: {
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<BackupRun>>;
    readonly schedule: (
      signal?: AbortSignal,
    ) => Promise<ApiResult<BackupSchedule>>;
    readonly pointInTime: (
      signal?: AbortSignal,
    ) => Promise<ApiResult<BackupPointInTime>>;
    readonly offsite: (
      signal?: AbortSignal,
    ) => Promise<ApiResult<BackupOffsite>>;
    readonly issueRunnerCredential: (
      signal?: AbortSignal,
    ) => Promise<ApiResult<BackupRunnerCredentialIssued>>;
    readonly putSchedule: (options: {
      readonly input: BackupSchedulePut;
      readonly version?: number;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<BackupSchedule>>;
    readonly putOffsite: (options: {
      readonly input: BackupOffsitePut;
      readonly version?: number;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<BackupOffsite>>;
    readonly putPointInTime: (options: {
      readonly input: BackupPointInTimePut;
      readonly version?: number;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<BackupPointInTime>>;
    readonly verifyOffsite: (options: {
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<BackupOffsiteVerification>>;
  };
  readonly installationUpdates: {
    /** `GET /v1/installation/updates/status`: the running release, the kept one and the last failure; administrators only. */
    readonly status: (
      signal?: AbortSignal,
    ) => Promise<ApiResult<InstallationUpdateStatus>>;
    /** `GET /v1/installation/updates`: the update history, newest first, keyset paged. */
    readonly list: (options: {
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<InstallationUpdateEventPage>>;
    /** `POST /v1/installation/updates/{id}/dismiss`: hides the notice for every administrator; the event stays in the history. */
    readonly dismiss: (options: {
      readonly id: string;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<InstallationUpdateEvent>>;
  };
  readonly installationUncertainActions: {
    /** `GET /v1/installation/uncertain-actions`: the held outside actions, by kind. */
    readonly get: (
      signal?: AbortSignal,
    ) => Promise<ApiResult<InstallationUncertainActions>>;
  };
  readonly installationSettings: {
    readonly get: (
      signal?: AbortSignal,
    ) => Promise<ApiResult<InstallationSettings>>;
    readonly update: (options: {
      readonly input: InstallationSettingsUpdate;
      readonly version: number;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<InstallationSettings>>;
  };
  readonly integrationAppRegistrations: {
    /** `GET /v1/integration-app-registrations/github`: the installation GitHub App, never a secret. */
    readonly get: (
      signal?: AbortSignal,
    ) => Promise<ApiResult<IntegrationAppRegistration>>;
    /** `POST /v1/integration-app-registrations/github/manifest`: a single-use manifest and state. */
    readonly begin: (options: {
      readonly input: IntegrationAppRegistrationBegin;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<IntegrationAppManifestStart>>;
    /**
     * `PUT /v1/integration-app-registrations/github`: registers an existing
     * App, or replaces the registered App's credentials when `version` is set.
     * The input carries write-only secrets; the result never does.
     */
    readonly put: (options: {
      readonly input: IntegrationAppRegistrationPut;
      readonly version?: number;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<IntegrationAppRegistration>>;
  };
  /**
   * Provider OAuth client credentials, per provider (#410); installation
   * administrators only. A result never carries the secret.
   */
  readonly integrationClientCredentials: {
    /** `GET /v1/integration-client-credentials/{provider}`: configured or not, the client ID, when the secret was saved. */
    readonly get: (options: {
      readonly provider: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<IntegrationClientCredentials>>;
    /**
     * `PUT /v1/integration-client-credentials/{provider}`: registers the pair, or
     * replaces it when `version` is set. The input carries a write-only secret.
     */
    readonly put: (options: {
      readonly provider: string;
      readonly input: IntegrationClientCredentialsPut;
      readonly version?: number;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<IntegrationClientCredentials>>;
  };
  /** Installation skill object storage; administrators only, never a secret in a result. */
  readonly skillStorage: {
    /** `GET /v1/installation/skill-storage`: the saved account, bucket and credential flags. */
    readonly get: (
      signal?: AbortSignal,
    ) => Promise<ApiResult<SkillStorageSettings>>;
    /**
     * `PUT /v1/installation/skill-storage`: saves the settings, with the
     * current `version` once settings exist. The input carries write-only
     * credentials; the result never does.
     */
    readonly put: (options: {
      readonly input: SkillStorageSettingsPut;
      readonly version?: number;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<SkillStorageSettings>>;
    /** `POST /v1/installation/skill-storage/verification`: one bounded probe; a failed probe is still a result. */
    readonly verify: (options: {
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<SkillStorageVerification>>;
  };
  /** Organization GitHub connections; every call names its organization. */
  readonly integrationConnections: {
    /** `GET /v1/integration-connections/:id`: one connection. */
    readonly get: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<IntegrationConnection>>;
    /** `GET /v1/integration-connections`: one page, newest first. */
    readonly list: (options: {
      readonly organizationId: string;
      readonly cursor?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<IntegrationConnectionPage>>;
    readonly create: (options: {
      readonly organizationId: string;
      readonly input: IntegrationConnectionCreate;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<IntegrationConnection>>;
    readonly update: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly input: IntegrationConnectionUpdate;
      readonly version: number;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<IntegrationConnection>>;
    readonly remove: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly version: number;
      readonly idempotencyKey: string;
    }) => Promise<ApiResult<IntegrationConnection>>;
    /** `POST /v1/integration-connections/:id/checks`: the provider health probe. */
    readonly check: (options: {
      readonly organizationId: string;
      readonly id: string;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<ConnectionCheck>>;
  };
  readonly integrationResources: {
    /** `GET /v1/integration-connections/:id/resources`: one page of discovered resources. */
    readonly list: (options: {
      readonly organizationId: string;
      readonly connectionId: string;
      readonly query: IntegrationResourceQuery;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<IntegrationResourcePage>>;
    /** `PATCH /v1/integration-connections/:id/resources/:resourceId`: select or deselect. */
    readonly update: (options: {
      readonly organizationId: string;
      readonly connectionId: string;
      readonly resourceId: string;
      readonly input: IntegrationResourceUpdate;
      readonly version: number;
      readonly idempotencyKey: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<IntegrationResource>>;
  };
  readonly integrationAuthAttempts: {
    /**
     * `POST /v1/integration-auth-attempts`: a session-bound GitHub connect
     * attempt. Its URLs carry the single-use state; keep them in memory or
     * session storage only.
     */
    readonly create: (options: {
      readonly provider?: "github" | "slack";
      readonly organizationId: string;
      readonly idempotencyKey: string;
      /** Refresh this connection's access instead of adding a new one. */
      readonly reconnectConnectionId?: string;
      /** Where the setup callback returns to; an in-app path starting with "/". */
      readonly returnPath?: string;
      readonly signal?: AbortSignal;
    }) => Promise<ApiResult<IntegrationAuthAttemptCreated>>;
  };
  readonly mySlackLink: {
    readonly get: (
      organizationId: string,
      signal?: AbortSignal,
    ) => Promise<ApiResult<MySlackLink>>;
    readonly start: (
      organizationId: string,
    ) => Promise<ApiResult<MySlackLinkAttemptCreated>>;
    readonly unlink: (
      organizationId: string,
    ) => Promise<ApiResult<MySlackLink>>;
  };
  readonly browserSessions: {
    readonly list: (
      signal?: AbortSignal,
    ) => Promise<ApiResult<BrowserSessionList>>;
    readonly revoke: (
      id: string,
      signal?: AbortSignal,
    ) => Promise<ApiResult<BrowserSessionRevocation>>;
    readonly revokeOthers: (
      signal?: AbortSignal,
    ) => Promise<ApiResult<BrowserSessionRevocationCount>>;
  };
  /** Organization access administration: members, invitations, tokens, bindings. */
  readonly access: AccessAdminClient;
  /** The OAuth client grants the signed-in person holds, and their revocation. */
  readonly connectedClients: {
    readonly list: (
      signal?: AbortSignal,
    ) => Promise<ApiResult<ConnectedClientList>>;
    readonly revoke: (
      id: string,
      signal?: AbortSignal,
    ) => Promise<ApiResult<ConnectedClientRevocation>>;
  };
  readonly auth: AuthProviderClient;
  readonly getTask: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<TaskResponse>>;
  readonly listTasks: (
    options: TaskCursorQuery & {
      readonly organizationId: string;
      readonly cursor?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    },
  ) => Promise<ApiResult<TaskListResponse>>;
  readonly listNotifications: (
    options: NotificationCursorQuery & {
      readonly organizationId: string;
      readonly signal?: AbortSignal;
    },
  ) => Promise<ApiResult<NotificationListResponse>>;
  readonly notificationCount: (options: {
    readonly organizationId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<NotificationCountResponse>>;
  readonly getNotification: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<NotificationResponse>>;
  readonly resolveNotificationTarget: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<NotificationTargetResponse>>;
  readonly setNotificationRead: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly read: boolean;
    readonly expectedCasVersion: number;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<NotificationResponse>>;
  readonly markAllNotificationsRead: (options: {
    readonly organizationId: string;
    readonly readBefore: string;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<NotificationMarkAllReadResponse>>;
  readonly setNotificationsReadMany: (options: {
    readonly organizationId: string;
    readonly ids: readonly string[];
    readonly read: boolean;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<NotificationReadManyResponse>>;
  readonly undoMarkAllNotificationsRead: (options: {
    readonly organizationId: string;
    readonly batchId: string;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<NotificationUndoMarkAllReadResponse>>;
  readonly createTask: (options: {
    readonly organizationId: string;
    readonly input: TaskCreate;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<TaskResponse>>;
  readonly updateTask: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly input: TaskUpdate;
    /** Task version the update is bound to (`If-Match`). */
    readonly version: number;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<TaskResponse>>;
  readonly listWorkflowPresets: (
    options: WorkflowPresetsListQuery & {
      readonly organizationId: string;
      readonly signal?: AbortSignal;
    },
  ) => Promise<ApiResult<WorkflowPresetListResponse>>;
  readonly createRun: (options: {
    readonly organizationId: string;
    readonly taskId: string;
    readonly input: RunCreate;
    /** Reuse the same key and immutable input when an outcome is unknown. */
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RunResponse>>;
  readonly listRuns: (options: {
    readonly organizationId: string;
    readonly taskId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RunListResponse>>;
  readonly listGroups: (options: {
    readonly organizationId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<GroupsResponse>>;
  readonly listRunRequests: (options: {
    readonly organizationId: string;
    readonly runId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RunRequestsResponse>>;
  readonly listMyRunRequests: (options: {
    readonly organizationId: string;
    readonly runId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RunRequestsResponse>>;
  readonly readRunMedia: (options: {
    readonly organizationId: string;
    readonly runId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RunMediaResponse>>;
  readonly readStepGiven: (options: {
    readonly organizationId: string;
    readonly runId: string;
    readonly stepKey: string;
    readonly runStepId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<StepGivenResponse>>;
  readonly restartRunStep: (options: {
    readonly organizationId: string;
    readonly runId: string;
    readonly stepKey: string;
    readonly note?: string;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<unknown>>;
  readonly retryRunStep: (options: {
    readonly organizationId: string;
    readonly runId: string;
    readonly stepId: string;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RunResponse>>;
  readonly controlRun: (options: {
    readonly organizationId: string;
    readonly runId: string;
    readonly input: RunControl;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RunResponse>>;
  readonly getRun: (options: {
    readonly organizationId: string;
    readonly runId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RunResponse>>;
  /**
   * The choices a run is waiting on: each step whose model has an open incident,
   * what it waits on and the other routes it could continue on. A read of
   * current state; nothing is switched by reading it. Developers and Admins only.
   */
  readonly listRouteContinuations: (options: {
    readonly organizationId: string;
    readonly runId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RouteContinuationOffersResponse>>;
  /**
   * A person's choice to continue one waiting step on another route, against the
   * exact offer they saw. A stale or refused choice commits nothing and names why
   * (`ApiFailure.problem.reason`). Reuse the key and input when the outcome is
   * unknown.
   */
  readonly admitRouteContinuation: (options: {
    readonly organizationId: string;
    readonly runId: string;
    readonly input: RouteContinuationAdmit;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RouteContinuationResponse>>;
  readonly getHandoffManifest: (options: {
    readonly organizationId: string;
    readonly manifestId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<HandoffManifestResponse>>;
  readonly continueHandoff: (options: {
    readonly organizationId: string;
    readonly manifestId: string;
    readonly input: HandoffContinueInput;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<HandoffContinuationResponse>>;
  readonly getRunControlCapabilities: (options: {
    readonly organizationId: string;
    readonly runId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RunControlCapabilities>>;
  readonly listRunActivity: (options: {
    readonly organizationId: string;
    readonly runId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RunActivityListResponse>>;
  readonly listRunSteps: (options: {
    readonly organizationId: string;
    readonly runId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RunStepListResponse>>;
  readonly listRunChecks: (options: {
    readonly organizationId: string;
    readonly runId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<CheckRunListResponse>>;
  readonly listRunReviews: (options: {
    readonly organizationId: string;
    readonly runId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<ReviewCycleListResponse>>;
  readonly listReviewFindings: (options: {
    readonly organizationId: string;
    readonly reviewCycleId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<ReviewFindingListResponse>>;
  readonly getRunDelivery: (options: {
    readonly organizationId: string;
    readonly runId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RunDeliveryResponse>>;
  readonly listRunDeliveryDecisions: (options: {
    readonly organizationId: string;
    readonly runId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<DeliveryDecisionListResponse>>;
  /**
   * The task's pull requests. `runId` narrows them to the ones a run opened;
   * a pull request registered without a run never matches it.
   */
  readonly listPullRequests: (options: {
    readonly organizationId: string;
    readonly taskId: string;
    readonly runId?: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<PullRequestListResponse>>;
  /**
   * One pull request's merge attempts, newest first. An attempt whose outcome
   * Bakery does not know reads as `unknown`, so the answer survives a reload.
   */
  readonly listMergeAttempts: (options: {
    readonly organizationId: string;
    readonly pullRequestId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<MergeAttemptListResponse>>;
  /**
   * Asks Bakery to merge a pull request at the exact head the person saw. The
   * server re-reads GitHub, checks the results and records the attempt; the
   * page never chooses the method (it sends the one the pull request served).
   */
  readonly mergePullRequest: (options: {
    readonly organizationId: string;
    readonly pullRequestId: string;
    readonly expectedHeadSha: string;
    readonly expectedBaseSha: string;
    readonly runId: string;
    readonly policyDigest: string;
    readonly reviewCycleId: string;
    readonly checkRunIds: readonly string[];
    readonly mergeMethod: "merge" | "squash" | "rebase";
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<MergeAttemptResponse>>;
  /**
   * One pull request's merge queue entries, newest first. An entry still
   * queued, being checked or merging reads the same after a reload.
   */
  readonly listMergeEntries: (options: {
    readonly organizationId: string;
    readonly pullRequestId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<MergeEntryListResponse>>;
  /**
   * Asks Bakery to queue a merge of the candidate the person saw: the exact
   * head and base, with the run, review and checks that vouch for it. Bakery
   * checks that nothing changed, then merges; a repeat with the same key
   * answers with the same entry.
   */
  readonly createMergeEntry: (options: {
    readonly organizationId: string;
    readonly input: MergeEntryCreate;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<MergeEntryResponse>>;
  readonly listDeployments: (options: {
    readonly organizationId: string;
    readonly runId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<DeploymentListResponse>>;
  readonly rollbackDeployment: (options: {
    readonly organizationId: string;
    readonly deploymentId: string;
    readonly reason: string;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<DeploymentResponse>>;
  readonly allowMoreRepairTries: (options: {
    readonly organizationId: string;
    readonly runId: string;
    readonly tries: number;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<{ readonly addedTries: number }>>;
  /** Settles an unknown attempt by reading GitHub; it never sends a second merge. */
  readonly reconcileMergeAttempts: (options: {
    readonly organizationId: string;
    readonly pullRequestId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<MergeReconciliationResponse>>;
  readonly sync: (
    options: SyncQuery & {
      readonly organizationId: string;
      readonly signal?: AbortSignal;
    },
  ) => Promise<ApiResult<SyncResponse>>;
  readonly listApplications: (options: {
    readonly organizationId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<ApplicationListResponse>>;
  readonly getApplication: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<ApplicationResponse>>;
  readonly getWorkflow: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<WorkflowDefinitionResponse>>;
  /** The organization's workflow definitions, one page of a cursor list. */
  readonly listWorkflows: (options: {
    readonly organizationId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<WorkflowDefinitionListResponse>>;
  /** The skills the caller can see (global, organization, and their own personal ones), one page of a cursor list. */
  readonly listSkills: (options: {
    readonly organizationId: string;
    /** Only the skills of one scope; left out, every skill the caller can see. */
    readonly scope?: SkillScope;
    /** Text to find in skill names; the cursor is bound to it. */
    readonly q?: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SkillListResponse>>;
  readonly searchReferences: (options: {
    readonly organizationId: string;
    readonly query?: string;
    readonly kind?: ReferenceSearchItem["kind"];
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<ReferenceSearchResponse>>;
  readonly resolveReferences: (options: {
    readonly organizationId: string;
    readonly urls: readonly string[];
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<ReferenceResolution>>;
  readonly listTaskReferences: (options: {
    readonly organizationId: string;
    readonly taskId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<TaskReferenceListResponse>>;
  /** One skill the caller can see. */
  readonly getSkill: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SkillResponse>>;
  /** The versions of one skill, one page of a cursor list. */
  readonly listSkillVersions: (options: {
    readonly organizationId: string;
    readonly skillId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SkillVersionListResponse>>;
  readonly readSkillFile: (options: {
    readonly organizationId: string;
    readonly versionId: string;
    readonly path: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SkillFileBytes>>;
  /** The agent and workflow versions that use one skill, one page of a cursor list. */
  readonly listSkillUsedBy: (options: {
    readonly organizationId: string;
    readonly skillId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SkillUsageListResponse>>;
  /** The shared workflow steps a private skill's owner let use it; only its owner may read them. */
  readonly listSkillUseGrants: (options: {
    readonly organizationId: string;
    readonly skillId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SkillUseGrantListResponse>>;
  /** One skill source: its kind, address, publisher, licence and when it was last checked. */
  readonly getSkillSource: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SkillSource>>;
  /** The versions of one workflow, one page of a cursor list. */
  readonly listWorkflowVersions: (options: {
    readonly organizationId: string;
    readonly workflowId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<WorkflowVersionListResponse>>;
  readonly listWorkflowDraftRevisions: (options: {
    readonly organizationId: string;
    readonly workflowId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<WorkflowDraftRevisionListResponse>>;
  readonly getWorkflowStartAddress: (options: {
    readonly organizationId: string;
    readonly workflowId: string;
    readonly startId: string;
    readonly key: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<WorkflowStartAddressResponse>>;
  readonly undoWorkflowDraft: (options: {
    readonly organizationId: string;
    readonly workflowId: string;
    readonly versionId: string;
    readonly version: number;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<WorkflowVersionResponse>>;
  /** The skills the steps of one workflow version name, with whether each can be used now; a draft or a published version. */
  readonly listWorkflowVersionSkills: (options: {
    readonly organizationId: string;
    readonly workflowId: string;
    readonly versionId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<WorkflowVersionSkills>>;
  readonly listSeatMemory: (options: {
    readonly organizationId: string;
    readonly workflowId: string;
    readonly seat: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SeatMemoryListResponse>>;
  readonly retireSeatMemory: (options: {
    readonly organizationId: string;
    readonly workflowId: string;
    readonly seat: string;
    readonly entryId: string;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SeatMemoryRetiredResponse>>;
  /** Makes a published version the one new tasks use; `version` is the workflow's, sent as If-Match. */
  readonly activateWorkflowVersion: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly versionId: string;
    readonly version: number;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<WorkflowDefinitionResponse>>;
  /** Renames, describes, turns on or off a workflow; `version` is the workflow's, sent as If-Match. */
  readonly updateWorkflow: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly input: DefinitionUpdate;
    readonly version: number;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<WorkflowDefinitionResponse>>;
  readonly updateSkill: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly input: DefinitionUpdate;
    readonly version: number;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SkillResponse>>;
  readonly listSkillSources: (options: {
    readonly organizationId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<ClientOutputMap["Page<SkillSource>"]>>;
  readonly createSkillSource: (options: {
    readonly organizationId: string;
    readonly input: SkillSourceCreate;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SkillSource>>;
  readonly importSkill: (options: {
    readonly organizationId: string;
    readonly input: SkillImport;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SkillImportRun>>;
  readonly getSkillImport: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SkillImportResult>>;
  readonly checkSkillSource: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SkillSourceCheck>>;
  readonly takeSkillSourceUpdate: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly revision: string;
    readonly version: number;
    readonly idempotencyKey: string;
  }) => Promise<ApiResult<SkillImportRun>>;
  readonly setSkillActiveVersion: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly versionId: string;
    readonly version: number;
    readonly idempotencyKey: string;
  }) => Promise<ApiResult<SkillResponse>>;
  readonly createSkill: (options: {
    readonly organizationId: string;
    readonly input: SkillCreate;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SkillResponse>>;
  readonly openSkillDraft: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SkillDraftResponse>>;
  readonly getSkillDraft: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SkillDraftResponse>>;
  readonly getSkillDraftFile: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly fileId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SkillDraftFileResponse>>;
  readonly updateSkillDraft: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly input: SkillDraftUpdate;
    readonly version: number;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SkillDraftResponse>>;
  readonly saveSkillDraftFile: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly input: SkillDraftFileSave;
    readonly version: number;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SkillDraftResponse>>;
  readonly renameSkillDraftFile: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly path: string;
    readonly newPath: string;
    readonly version: number;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SkillDraftResponse>>;
  readonly deleteSkillDraftFile: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly fileId: string;
    readonly version: number;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SkillDraftResponse>>;
  readonly discardSkillDraft: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly version: number;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<void>>;
  readonly checkSkillDraft: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SkillDraftCheckResponse>>;
  readonly publishSkillDraft: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly version: number;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SkillVersionResponse>>;
  readonly copySkill: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly name: string;
    readonly scope: "organization" | "personal";
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SkillResponse>>;
  readonly deleteSkillUseGrant: (options: {
    readonly organizationId: string;
    readonly skillId: string;
    readonly id: string;
    readonly version: number;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<undefined>>;
  /** One agent definition of the organization. */
  readonly getAgent: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<AgentDefinitionResponse>>;
  readonly createAgentVersion: (options: {
    readonly organizationId: string;
    readonly agentId: string;
    readonly input: AgentVersionCreateInput;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<AgentVersionResponse>>;
  readonly getSkillVersion: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SkillVersionResponse>>;
  /** Makes a version the one new tasks use; `version` is the agent's, sent as If-Match. */
  readonly activateAgentVersion: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly versionId: string;
    readonly version: number;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<AgentDefinitionResponse>>;
  /** Renames, describes, turns on or off an agent; `version` is the agent's, sent as If-Match. */
  readonly updateAgent: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly input: DefinitionUpdate;
    readonly version: number;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<AgentDefinitionResponse>>;
  /** Creates a workflow of the organization (a name; its versions come next). */
  readonly createWorkflow: (options: {
    readonly organizationId: string;
    readonly input: NamedDefinitionCreate;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<WorkflowDefinitionResponse>>;
  readonly createWorkflowListing: (options: {
    readonly organizationId: string;
    readonly workflowId: string;
    readonly version: number;
    readonly input: WorkflowListingCreate;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<WorkflowDefinitionResponse>>;
  /** Adds a draft version to a workflow from a definition. */
  readonly createWorkflowVersion: (options: {
    readonly organizationId: string;
    readonly workflowId: string;
    readonly input: WorkflowVersionCreate;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<WorkflowVersionResponse>>;
  readonly publishWorkflowVersion: (options: {
    readonly organizationId: string;
    readonly workflowId: string;
    readonly versionId: string;
    readonly version: number;
    readonly expectedDigest: string;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<WorkflowVersionResponse>>;
  /** Saves this workflow's draft version (PATCH, with the version's own If-Match). */
  readonly updateWorkflowVersion: (options: {
    readonly organizationId: string;
    readonly workflowId: string;
    readonly versionId: string;
    readonly input: WorkflowDraftUpdate;
    readonly version: number;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<WorkflowVersionResponse>>;
  readonly listWorkflowEditProposals: (options: {
    readonly organizationId: string;
    readonly workflowId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<
    ApiResult<{
      items: WorkflowEditProposalResponse[];
      nextCursor: string | null;
    }>
  >;
  readonly getWorkflowEditProposal: (options: {
    readonly organizationId: string;
    readonly proposalId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<WorkflowEditProposalResponse>>;
  readonly decideWorkflowEditProposal: (options: {
    readonly organizationId: string;
    readonly proposalId: string;
    readonly decision: WorkflowEditProposalDecision;
    readonly version: number;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<WorkflowEditProposalResponse>>;
  /** Checks a definition without saving it; the report lists errors and warnings. */
  readonly validateWorkflow: (options: {
    readonly organizationId: string;
    readonly input: WorkflowValidationInput;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<ValidationReportResponse>>;
  readonly testRunWorkflow: (options: {
    readonly organizationId: string;
    readonly input: WorkflowTestRunInput;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<WorkflowTestRunResponse>>;
  /** The versions of one agent, one page of a cursor list. */
  readonly listAgentVersions: (options: {
    readonly organizationId: string;
    readonly agentId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<AgentVersionListResponse>>;
  /** The organization's remembered facts, one page of a cursor list; each entry carries its current revision. */
  readonly listMemories: (options: {
    readonly organizationId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<MemoryEntryListResponse>>;
  /** One remembered fact with its current revision. */
  readonly getMemory: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<MemoryEntryResponse>>;
  /** A fact's wordings, newest first: the history shown under it. */
  readonly listMemoryRevisions: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<MemoryRevisionListResponse>>;
  /** The runs of the organization, newest first: one page of the Evaluations tab. */
  readonly listEvaluationBatches: (options: {
    readonly organizationId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<EvaluationBatchPage>>;
  /** One run with its counts and its quality gate. */
  readonly getEvaluationBatch: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<EvaluationBatch>>;
  /** Stops a run that is waiting or running. `version` is the run's own, sent as If-Match. */
  readonly cancelEvaluationBatch: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly version: number;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<EvaluationBatch>>;
  readonly listEvaluationDatasets: (options: {
    readonly organizationId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<EvaluationDatasetPage>>;
  readonly listEvaluationDefinitions: (options: {
    readonly organizationId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<EvaluationDefinitionPage>>;
  readonly createEvaluationBatch: (options: {
    readonly organizationId: string;
    readonly input: EvaluationBatchCreate;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<EvaluationBatch>>;
  readonly runEvaluationBatch: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<EvaluationBatch>>;
  readonly compareEvaluationBatches: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly other: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<EvaluationComparison>>;
  /** The results of one run, optionally only those in one state. */
  readonly listEvaluationResults: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly state?: EvaluationResultState;
    /** true: only the results that count toward the gate; false: only the sampled ones; omitted: both. */
    readonly required?: boolean;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<EvaluationBatchResultPage>>;
  /** The attempts behind one result, newest first. */
  readonly listEvaluationAttempts: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<EvaluationAttemptPage>>;
  /**
   * Puts a fact in use (approving a suggestion, or using it again) or stops
   * using it. `version` is the fact's own, sent as If-Match; the server may
   * refuse with a reason (a source it cannot hold, a conflicting fact).
   */
  readonly updateMemory: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly status: "active" | "retired";
    readonly version: number;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<MemoryEntryResponse>>;
  /** Corrects a fact: a new wording with the reason and the source version that says so. */
  readonly createMemoryRevision: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly input: MemoryRevisionCreateInput;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<MemoryRevisionResponse>>;
  /** The organization's agent definitions, one page of a cursor list. */
  readonly listAgents: (options: {
    readonly organizationId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<AgentDefinitionListResponse>>;
  readonly createApplication: (options: {
    readonly organizationId: string;
    readonly input: ApplicationCreate;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<ApplicationResponse>>;
  readonly updateApplication: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly input: ApplicationUpdate;
    readonly ifMatch: string;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<ApplicationResponse>>;
  readonly listRepositories: (options: {
    readonly organizationId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RepositoryListResponse>>;
  readonly listRepositoryBranches: (options: {
    readonly organizationId: string;
    readonly repositoryId: string;
    readonly query?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RepositoryBranchListResponse>>;
  readonly getRepository: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RepositoryResponse>>;
  readonly createRepository: (options: {
    readonly organizationId: string;
    readonly input: RepositoryCreate;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RepositoryResponse>>;
  readonly updateRepository: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly input: RepositoryUpdate;
    readonly ifMatch: string;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RepositoryResponse>>;
  readonly listRepositoryProfiles: (options: {
    readonly organizationId: string;
    readonly repositoryId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RepositoryProfileListResponse>>;
  readonly getRepositoryCheckHosts: (options: {
    readonly organizationId: string;
    readonly repositoryId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RepositoryCheckHostsResponse>>;
  readonly putRepositoryCheckHosts: (options: {
    readonly organizationId: string;
    readonly repositoryId: string;
    readonly hosts: readonly string[];
    readonly version: number;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RepositoryCheckHostsResponse>>;
  readonly getRepositoryPreviewCommand: (options: {
    readonly organizationId: string;
    readonly repositoryId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RepositoryPreviewCommandResponse>>;
  readonly putRepositoryPreviewCommand: (options: {
    readonly organizationId: string;
    readonly repositoryId: string;
    readonly command: string | null;
    readonly port: number | null;
    readonly version: number;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RepositoryPreviewCommandResponse>>;
  readonly getTaskPreview: (options: {
    readonly organizationId: string;
    readonly taskId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<PreviewStartResponse>>;
  readonly startTaskPreview: (options: {
    readonly organizationId: string;
    readonly taskId: string;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<PreviewStartResponse>>;
  readonly stopTaskPreview: (options: {
    readonly organizationId: string;
    readonly taskId: string;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<PreviewStartResponse>>;
  readonly getTaskSimulator: (options: {
    readonly organizationId: string;
    readonly taskId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SimulatorOverviewResponse>>;
  readonly startTaskSimulator: (options: {
    readonly organizationId: string;
    readonly taskId: string;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SimulatorOverviewResponse>>;
  readonly stopTaskSimulator: (options: {
    readonly organizationId: string;
    readonly taskId: string;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SimulatorOverviewResponse>>;
  readonly sendTaskSimulatorInput: (options: {
    readonly organizationId: string;
    readonly taskId: string;
    readonly input: SimulatorInput;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<SimulatorInputResponse>>;
  readonly createRepositoryProfile: (options: {
    readonly organizationId: string;
    readonly repositoryId: string;
    readonly input: RepositoryProfileCreate;
    /** The repository's version, for a save that puts its version in use itself (one that keeps the version in use's rules). */
    readonly ifMatch?: string;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RepositoryProfileResponse>>;
  /** `GET /v1/organizations/:id/repository-rules`: the current baseline (revision 0 when none). */
  readonly getOrganizationRepositoryRules: (options: {
    readonly organizationId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<OrganizationRepositoryRulesResponse>>;
  /** `GET /v1/organizations/:id/repository-rule-versions`: published revisions, newest first. */
  readonly listOrganizationRepositoryRuleVersions: (options: {
    readonly organizationId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<OrganizationRepositoryRuleVersionListResponse>>;
  /** `POST /v1/organizations/:id/repository-rule-previews`: what a draft would do, one page of repositories. Writes nothing. */
  readonly previewOrganizationRepositoryRules: (options: {
    readonly organizationId: string;
    readonly expectedRevision: number;
    readonly entries: OrganizationRepositoryRuleEntries;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<OrganizationRepositoryRulePreviewResponse>>;
  /** `GET /v1/repositories/:id/rules`: the rules in force for one repository (Developer access). */
  readonly getRepositoryEffectiveRules: (options: {
    readonly organizationId: string;
    readonly repositoryId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RepositoryEffectiveRulesResponse>>;
  /** `POST /v1/organizations/:id/repository-rule-versions`: publishes a draft as the next revision. */
  readonly publishOrganizationRepositoryRules: (options: {
    readonly organizationId: string;
    readonly expectedRevision: number;
    readonly entries: OrganizationRepositoryRuleEntries;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<OrganizationRepositoryRuleVersionResponse>>;
  readonly startRepositoryOnboarding: (options: {
    readonly organizationId: string;
    readonly repositoryId: string;
    readonly branch?: string;
    readonly idempotencyKey?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RepositoryOnboardingResponse>>;
  readonly getRepositoryOnboarding: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RepositoryOnboardingResponse>>;
  readonly getRepositoryProfileObservation: (options: {
    readonly organizationId: string;
    readonly id: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<RepositoryProfileObservationResponse>>;
  readonly listRepositoryRoles: (
    options: ListRepositoryRolesOptions,
  ) => Promise<ApiResult<RoleBindingListResponse>>;
  readonly createRepositoryRole: (
    options: CreateRepositoryRoleOptions,
  ) => Promise<ApiResult<RoleBindingResponse>>;
  readonly updateRepositoryRole: (
    options: UpdateRepositoryRoleOptions,
  ) => Promise<ApiResult<RoleBindingResponse>>;
  readonly resolveRepositoryRole: (
    options: ResolveRepositoryRoleOptions,
  ) => Promise<ApiResult<RepositoryBindingResolution>>;
  readonly listArtifacts: (
    options: ListArtifactsOptions,
  ) => Promise<ApiResult<ArtifactListResponse>>;
  readonly getArtifactStorage: (
    options: GetArtifactStorageOptions,
  ) => Promise<ApiResult<ArtifactStorageResponse>>;
  readonly getArtifactPreviewAvailability: (
    options: GetArtifactPreviewAvailabilityOptions,
  ) => Promise<ApiResult<ArtifactPreviewAvailabilityResponse>>;
  /** Issues a one-use 30 second grant; never cached, retried or stored. */
  readonly createArtifactPreview: (
    options: CreateArtifactPreviewOptions,
  ) => Promise<ApiResult<ArtifactPreviewGrantResponse>>;
  readonly revokeArtifactPreview: (
    options: RevokeArtifactPreviewOptions,
  ) => Promise<ApiResult<unknown>>;
  readonly getArtifact: (
    options: GetArtifactOptions,
  ) => Promise<ApiResult<ArtifactResponse>>;
  readonly listArtifactVersions: (
    options: ListArtifactVersionsOptions,
  ) => Promise<ApiResult<ArtifactVersionListResponse>>;
  readonly getArtifactContent: (
    options: GetArtifactContentOptions,
  ) => Promise<ApiResult<ArtifactContentResponse>>;
  readonly importArtifactVersion: (
    options: ImportArtifactVersionOptions,
  ) => Promise<ApiResult<ArtifactVersionResponse>>;
  readonly extractArtifactVersion: (
    options: ExtractArtifactVersionOptions,
  ) => Promise<ApiResult<ArtifactExtractionResponse>>;
  readonly readArtifactProbe: (
    options: ReadArtifactProbeOptions,
  ) => Promise<ApiResult<ArtifactProbeResponse>>;
  readonly listArtifactComments: (
    options: ListArtifactCommentsOptions,
  ) => Promise<ApiResult<ArtifactCommentListResponse>>;
  readonly listArtifactCommentsAcrossVersions: (
    options: ListArtifactCommentsAcrossVersionsOptions,
  ) => Promise<ApiResult<ArtifactCommentListResponse>>;
  readonly createArtifactComment: (
    options: CreateArtifactCommentOptions,
  ) => Promise<ApiResult<ArtifactCommentResponse>>;
  readonly updateArtifactComment: (
    options: UpdateArtifactCommentOptions,
  ) => Promise<ApiResult<ArtifactCommentResponse>>;
  readonly updateArtifact: (
    options: UpdateArtifactOptions,
  ) => Promise<ApiResult<ArtifactPinResponse>>;
  /** Opens (or returns) the artifact's shared draft; the same call from two people gives the same draft. */
  readonly openArtifactDraft: (options: {
    readonly organizationId: string;
    readonly artifactId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<DraftResponse>>;
  /** Reads a draft as it stands: its current checkpoint, text digest and whether this person may publish. */
  readonly getDraft: (options: {
    readonly organizationId: string;
    readonly draftId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<DraftResponse>>;
  /**
   * Publishes one draft checkpoint as the next version. Natural idempotency:
   * the same checkpoint gives the same version, never a second one.
   */
  readonly publishDraft: (options: {
    readonly organizationId: string;
    readonly draftId: string;
    readonly input: DraftPublicationCreate;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<DraftPublicationResponse>>;
  /** The publication of one checkpoint, if it happened (404 when it did not). */
  readonly getDraftPublication: (options: {
    readonly organizationId: string;
    readonly draftId: string;
    readonly checkpointId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<DraftPublicationResponse>>;
  /** One page of a draft's suggestions, optionally only those in one state. */
  readonly listDraftSuggestions: (options: {
    readonly organizationId: string;
    readonly draftId: string;
    readonly state?: "waiting" | "accepted" | "rejected" | "no_longer_fits";
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<DraftSuggestionPageResponse>>;
  /** Accepts one suggestion: the server applies it to the draft as this person's edit. */
  readonly acceptDraftSuggestion: (options: {
    readonly organizationId: string;
    readonly draftId: string;
    readonly suggestionId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<DraftSuggestionResponse>>;
  /** Rejects one suggestion: it leaves the list and the draft does not change. */
  readonly rejectDraftSuggestion: (options: {
    readonly organizationId: string;
    readonly draftId: string;
    readonly suggestionId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<DraftSuggestionResponse>>;
  /** The collaboration socket for one organization (`/v1/collaboration`). */
  readonly collaborationSocketUrl: (organizationId: string) => string;
  readonly createConversation: (
    options: CreateConversationOptions,
  ) => Promise<ApiResult<ConversationResponse>>;
  readonly getConversation: (options: {
    readonly organizationId: string;
    readonly conversationId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<ConversationResponse>>;
  readonly createMessage: (
    options: CreateMessageOptions,
  ) => Promise<ApiResult<MessageResponse>>;
  /** The people a writer may mention here, by name or email, ten at a time. */
  readonly listMentionCandidates: (options: {
    readonly organizationId: string;
    readonly source: MentionSource;
    readonly query?: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<MentionCandidatePage>>;
  /** The people a conversation was opened to by a mention. */
  readonly listConversationAccess: (options: {
    readonly organizationId: string;
    readonly conversationId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<ConversationAccessPage>>;
  /** Who can give access to a conversation: up to three people, the author first. It grants nothing. */
  readonly listConversationSharers: (options: {
    readonly organizationId: string;
    readonly conversationId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<ConversationSharers>>;
  /** The people a document was opened to by a mention (and by hand), live grants. */
  readonly listArtifactAccess: (options: {
    readonly organizationId: string;
    readonly artifactId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<ArtifactAccessPage>>;
  /** Who can give access to a document: up to three people, the author first. It grants nothing. */
  readonly listArtifactSharers: (options: {
    readonly organizationId: string;
    readonly artifactId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<ArtifactSharers>>;
  /** Gives one person direct access to a document at a level; for someone who has it, a different level changes it. */
  readonly grantArtifactAccess: (options: {
    readonly organizationId: string;
    readonly artifactId: string;
    readonly principalId: string;
    readonly level: "read_comment" | "edit";
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<ArtifactAccessGrant>>;
  /** Takes one person's direct access to a document back. `version` is the grant's own, sent as If-Match. */
  readonly revokeArtifactAccess: (options: {
    readonly organizationId: string;
    readonly artifactId: string;
    readonly principalId: string;
    readonly version: number;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<ArtifactAccessGrant>>;
  /** Takes one person's mention access back. `version` is the grant's own, sent as If-Match. */
  readonly revokeConversationAccess: (options: {
    readonly organizationId: string;
    readonly conversationId: string;
    readonly principalId: string;
    readonly version: number;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<ConversationAccessGrant>>;
  readonly listMessages: (options: {
    readonly organizationId: string;
    readonly conversationId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<MessageListResponse>>;
  readonly listConversationTurns: (options: {
    readonly organizationId: string;
    readonly conversationId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<ConversationTurnListResponse>>;
  readonly cancelConversationTurn: (options: {
    readonly organizationId: string;
    readonly turnId: string;
    /** Turn version the cancel is bound to (`If-Match`). */
    readonly version: number;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<ConversationTurnResponse>>;
  readonly retryConversationTurn: (options: {
    readonly organizationId: string;
    readonly turnId: string;
    readonly version: number;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<ConversationTurnResponse>>;
  readonly listPlanRevisions: (options: {
    readonly organizationId: string;
    readonly taskId: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<PlanRevisionListResponse>>;
  readonly listApprovals: (options: {
    readonly organizationId: string;
    readonly taskId: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<ApprovalListResponse>>;
  readonly decideApproval: (options: {
    readonly organizationId: string;
    readonly approvalId: string;
    readonly input: ApprovalDecision;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<ApprovalResponse>>;
  readonly listConversationParticipants: (options: {
    readonly organizationId: string;
    readonly conversationId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<ConversationParticipantListResponse>>;
  readonly listTaskModels: (options: {
    readonly organizationId: string;
    readonly taskId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<TaskModelListResponse>>;
  readonly listCoordinationPlans: (options: {
    readonly organizationId: string;
    readonly parentTaskId: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<CoordinationPlanListResponse>>;
  readonly cancelCoordinationPlan: (options: {
    readonly organizationId: string;
    readonly planId: string;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<CoordinationPlanResponse>>;
  readonly listTaskRepositories: (options: {
    readonly organizationId: string;
    readonly taskId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<TaskRepositoryListResponse>>;
  readonly listApplicationRepositoryRoles: (options: {
    readonly organizationId: string;
    readonly applicationId: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<ApplicationRepositoryRoleListResponse>>;
  readonly listQuestions: (options: {
    readonly organizationId: string;
    readonly taskId: string;
    readonly status?:
      | "open"
      | "answered"
      | "expired"
      | "withdrawn"
      | "superseded";
    readonly limit?: number;
    readonly cursor?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<QuestionListResponse>>;
  readonly answerQuestion: (options: {
    readonly organizationId: string;
    readonly questionId: string;
    readonly input: QuestionAnswer;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<QuestionResponse>>;
  readonly listWorkflowDefinitionProposals: (options: {
    readonly organizationId: string;
    readonly conversationId: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<WorkflowDefinitionProposalListResponse>>;
  readonly decideWorkflowDefinitionProposal: (options: {
    readonly organizationId: string;
    readonly proposalId: string;
    readonly decision: "accept" | "reject";
    readonly version: number;
    readonly idempotencyKey: string;
    readonly signal?: AbortSignal;
  }) => Promise<ApiResult<WorkflowDefinitionProposalResponse>>;
};

function boundedString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 &&
    value.length <= MAX_PROBLEM_FIELD_LENGTH;
}

/**
 * Projects a validated Problem onto the display-safe field set. Any missing or
 * oversized field fails closed so a partial response can never render as
 * trusted problem copy.
 */
function safeProblem(problem: ApiProblem): SafeProblem | null {
  if (
    !boundedString(problem.type) || !boundedString(problem.title) ||
    !boundedString(problem.code) || !boundedString(problem.detail) ||
    !boundedString(problem.requestId) || !boundedString(problem.traceId) ||
    typeof problem.retryable !== "boolean" ||
    !Number.isInteger(problem.status) ||
    problem.status < 400 || problem.status > 599
  ) return null;
  return {
    type: problem.type,
    title: problem.title,
    status: problem.status,
    code: problem.code,
    retryable: problem.retryable,
    detail: problem.detail,
    requestId: problem.requestId,
    traceId: problem.traceId,
    ...(problem.resetRequired === true &&
        problem.retryWithoutAfter === true &&
        typeof problem.retainedFrom === "string"
      ? {
        resetRequired: true,
        retainedFrom: problem.retainedFrom,
        retryWithoutAfter: true,
      }
      : {}),
    ...((problem.code === "STATE_CONFLICT" ||
            problem.code === "PRECONDITION_FAILED" ||
            problem.code === "STORAGE_QUOTA_EXCEEDED") &&
          typeof problem.reason === "string" &&
          /^[a-z][a-z0-9_]{0,63}$/.test(problem.reason) ||
        problem.code === "DEPENDENCY_UNAVAILABLE" &&
          typeof problem.reason === "string" &&
          (SOURCE_UNAVAILABLE_REASONS.has(problem.reason) ||
            problem.reason === REPOSITORY_CHECK_IN_PROGRESS ||
            REPOSITORY_CHECK_REFUSAL_REASONS.has(problem.reason) ||
            problem.reason === SKILL_FILE_STORAGE_UNCONFIGURED) ||
        problem.code === "AUTH_FORBIDDEN" &&
          FORBIDDEN_REASONS.has(problem.reason)
      ? { reason: String(problem.reason) }
      : {}),
    ...(problem.code === "DEPENDENCY_UNAVAILABLE" &&
        typeof problem.retryAfterSeconds === "number" &&
        Number.isInteger(problem.retryAfterSeconds) &&
        problem.retryAfterSeconds >= 1 && problem.retryAfterSeconds <= 3600
      ? { retryAfterSeconds: problem.retryAfterSeconds }
      : {}),
    ...(problem.code === "STATE_CONFLICT" &&
        typeof problem.existingResourceId === "string"
      ? { existingResourceId: problem.existingResourceId }
      : {}),
    ...(problem.issueCodes ? { issueCodes: problem.issueCodes } : {}),
    ...(problem.issues ? { issues: problem.issues } : {}),
  };
}

/**
 * Projects a thrown client error onto the display-safe failure surface. Kept
 * public so fixtures and route boundaries cannot invent a second projection.
 */
export function toApiFailure(error: unknown): ApiFailure {
  if (error instanceof ApiProblemError) {
    const problem = safeProblem(error.problem);
    if (problem) return { kind: "problem", problem };
    return { kind: "invalid-response", status: error.problem.status };
  }
  if (error instanceof ApiTransportError) {
    if (error.kind === "protocol") {
      return { kind: "invalid-response", status: error.status ?? 0 };
    }
    return error.kind === "digest-mismatch"
      ? { kind: "network", digestMismatch: true }
      : { kind: "network" };
  }
  return { kind: "network" };
}

export function isUnverifiedAnswer(failure: ApiFailure): boolean {
  if (failure.kind === "network") return failure.digestMismatch === true;
  return failure.kind === "invalid-response" && failure.status >= 200 &&
    failure.status < 300;
}

export type AuthProblemCode =
  | "AUTH_REQUIRED"
  | "AUTH_INVALID"
  | "AUTH_EXPIRED"
  | "AUTH_FACTOR_REQUIRED"
  | "AUTH_FORBIDDEN";

const AUTH_PROBLEM_CODE_LOOKUP: Readonly<Record<AuthProblemCode, true>> = {
  AUTH_REQUIRED: true,
  AUTH_INVALID: true,
  AUTH_EXPIRED: true,
  AUTH_FACTOR_REQUIRED: true,
  AUTH_FORBIDDEN: true,
};

/**
 * Signals a session-derived `AUTH_*` Problem detected by a route guard before
 * any request was made (for example a cached session snapshot going stale).
 * `authProblemCode` recognises it exactly like a thrown `ApiProblemError` or a
 * projected `ApiFailure`, so every consumer needs only one mapping.
 */
export class RouteAuthProblem extends Error {
  override readonly name = "RouteAuthProblem";
  readonly code: AuthProblemCode;

  constructor(code: AuthProblemCode) {
    super(`Route requires session: ${code}`);
    this.code = code;
  }
}

function problemCodeOf(failure: unknown): string | null {
  if (failure instanceof ApiProblemError) return failure.problem.code;
  if (!failure || typeof failure !== "object") return null;
  if (!("kind" in failure) || failure.kind !== "problem") return null;
  if (!("problem" in failure)) return null;
  const problem: unknown = failure.problem;
  if (!problem || typeof problem !== "object" || !("code" in problem)) {
    return null;
  }
  const { code } = problem as { code: unknown };
  return typeof code === "string" ? code : null;
}

/**
 * Recognises a typed `AUTH_*` Problem across client boundaries: a thrown
 * `ApiProblemError`, a `RouteAuthProblem` synthesised by a route guard, or an
 * already-projected `ApiFailure`. Returns `null` for every other failure so a
 * transport or validation error never masquerades as a session state.
 */
export function authProblemCode(failure: unknown): AuthProblemCode | null {
  if (failure instanceof RouteAuthProblem) return failure.code;
  const code = problemCodeOf(failure);
  return code !== null && Object.hasOwn(AUTH_PROBLEM_CODE_LOOKUP, code)
    ? (code as AuthProblemCode)
    : null;
}

const SHA256_HEX = /^[0-9a-f]{64}$/;

/** `invalid-response` status meaning the body crossed the caller's `maxBytes`. */
export const ARTIFACT_CONTENT_OVER_LIMIT_STATUS = 413;

/**
 * Reads a body without ever holding more than `maxBytes` plus one chunk: the
 * stream is cancelled as soon as the running total crosses the bound.
 */
async function readBoundedBody(
  response: Response,
  maxBytes: number | undefined,
): Promise<ArrayBuffer> {
  if (maxBytes === undefined || response.body === null) {
    return await response.arrayBuffer();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    total += next.value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new ApiTransportError(
        "protocol",
        ARTIFACT_CONTENT_OVER_LIMIT_STATUS,
      );
    }
    chunks.push(next.value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body.buffer;
}

function contentDigestOf(response: Response): string {
  const digest = /^"([0-9a-f]{64})"$/.exec(
    response.headers.get("etag") ?? "",
  )?.[1];
  if (!digest) {
    throw new ApiTransportError("protocol", response.status);
  }
  return digest;
}

function contentLengthOf(response: Response): number {
  const header = response.headers.get("content-length");
  if (
    header === null || !/^(?:0|[1-9]\d*)$/.test(header)
  ) {
    throw new ApiTransportError("protocol", response.status);
  }
  const length = Number(header);
  if (!Number.isSafeInteger(length)) {
    throw new ApiTransportError("protocol", response.status);
  }
  return length;
}

function assertExpectedDigest(
  expectedSha256: string | undefined,
  contentDigest: string,
  status: number,
): void {
  if (
    expectedSha256 !== undefined &&
    (!SHA256_HEX.test(expectedSha256.toLowerCase()) ||
      expectedSha256.toLowerCase() !== contentDigest)
  ) {
    throw new ApiTransportError("protocol", status);
  }
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", bytes as unknown as BufferSource),
  );
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

async function throwArtifactResponseError(response: Response): Promise<never> {
  let value: unknown;
  try {
    value = await response.json();
  } catch {
    throw new ApiTransportError("protocol", response.status);
  }
  if (
    value === null || typeof value !== "object" || Array.isArray(value)
  ) {
    throw new ApiTransportError("protocol", response.status);
  }
  throw new ApiProblemError(value as ApiProblem);
}

/** The problem a refused response carries, as the error a caller can classify. */
async function problemOf(response: Response): Promise<unknown> {
  try {
    await throwArtifactResponseError(response);
  } catch (error) {
    return error;
  }
  return new ApiTransportError("protocol", response.status);
}

async function getArtifactContentResponse(
  fetchImpl: typeof fetch,
  baseUrl: string,
  options: GetArtifactContentOptions,
): Promise<ArtifactContentResponse> {
  const headers = new Headers({
    Accept: "application/octet-stream",
    "Bakery-Organization-Id": options.organizationId,
  });
  if (options.range !== undefined) headers.set("Range", options.range);
  if (options.ifRange !== undefined) headers.set("If-Range", options.ifRange);
  if (options.ifNoneMatch !== undefined) {
    headers.set("If-None-Match", options.ifNoneMatch);
  }

  const response = await fetchImpl(
    `${baseUrl.replace(/\/$/, "")}/v1/artifact-versions/${
      encodeURIComponent(options.versionId)
    }/content`,
    {
      method: "GET",
      credentials: "include",
      headers,
      signal: options.signal,
    },
  );
  const status = response.status;
  if (status !== 200 && status !== 206 && status !== 304 && status !== 416) {
    return await throwArtifactResponseError(response);
  }

  const contentType = response.headers.get("content-type")?.trim();
  if (!contentType) {
    throw new ApiTransportError("protocol", status);
  }
  const contentDigest = contentDigestOf(response);
  assertExpectedDigest(options.expectedSha256, contentDigest, status);
  const contentDisposition =
    response.headers.get("content-disposition")?.trim() || null;
  const contentRange = response.headers.get("content-range")?.trim() ?? null;

  if (status === 304) {
    const contentLengthHeader = response.headers.get("content-length");
    if (
      contentLengthHeader !== null &&
      (!/^(?:0|[1-9]\d*)$/.test(contentLengthHeader) ||
        !Number.isSafeInteger(Number(contentLengthHeader)))
    ) {
      throw new ApiTransportError("protocol", status);
    }
    if (contentRange !== null) {
      throw new ApiTransportError("protocol", status);
    }
    let body: ArrayBuffer;
    try {
      body = await response.arrayBuffer();
    } catch {
      throw new ApiTransportError("protocol", status);
    }
    if (body.byteLength !== 0) {
      throw new ApiTransportError("protocol", status);
    }
    return {
      status: 304,
      contentType,
      contentLength: 0,
      contentDigest,
      content: null,
      contentDisposition,
    };
  }

  const contentLength = contentLengthOf(response);
  if (options.maxBytes !== undefined && contentLength > options.maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new ApiTransportError(
      "protocol",
      ARTIFACT_CONTENT_OVER_LIMIT_STATUS,
    );
  }
  if (status === 200 && contentRange !== null) {
    throw new ApiTransportError("protocol", status);
  }
  if (status === 206) {
    const range = /^bytes ([0-9]+)-([0-9]+)\/([0-9]+)$/.exec(
      contentRange ?? "",
    );
    if (!range) throw new ApiTransportError("protocol", status);
    const start = Number(range[1]);
    const end = Number(range[2]);
    const total = Number(range[3]);
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      !Number.isSafeInteger(total) ||
      start > end ||
      end >= total ||
      end - start + 1 !== contentLength
    ) {
      throw new ApiTransportError("protocol", status);
    }
  }
  if (status === 416) {
    if (
      !/^bytes \*\/(?:0|[1-9]\d*)$/.test(contentRange ?? "") ||
      contentLength !== 0
    ) {
      throw new ApiTransportError("protocol", status);
    }
  }

  let body: ArrayBuffer;
  try {
    body = await readBoundedBody(response, options.maxBytes);
  } catch (error) {
    if (
      error instanceof ApiTransportError &&
      error.status === ARTIFACT_CONTENT_OVER_LIMIT_STATUS
    ) throw error;
    throw new ApiTransportError("protocol", status);
  }
  const content = new Uint8Array(body);
  if (content.byteLength !== contentLength) {
    throw new ApiTransportError("protocol", status);
  }
  if (status === 200 && await sha256Hex(content) !== contentDigest) {
    // Named, not generic: the file is not the file the record describes, and the
    // screen has a state for exactly that (#437).
    throw new ApiTransportError("digest-mismatch", status);
  }

  if (status === 206) {
    return {
      status: 206,
      contentType,
      contentLength,
      contentDigest,
      content,
      contentRange: contentRange as string,
      contentDisposition,
    };
  }
  if (status === 416) {
    return {
      status: 416,
      contentType,
      contentLength: 0,
      contentDigest,
      content,
      contentRange: contentRange as string,
      contentDisposition,
    };
  }
  return {
    status: 200,
    contentType,
    contentLength,
    contentDigest,
    content,
    contentDisposition,
  };
}

export function createBakeryApiClient({
  baseUrl = "",
  fetchImpl: baseFetchImpl = globalThis.fetch,
}: {
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
} = {}): BakeryApiClient {
  const fetchImpl = createRetryingFetch(baseFetchImpl);
  let organizationId: string | undefined;
  const client = createBakeryClient({
    baseUrl,
    fetch: fetchImpl,
    getContext: () => ({ organizationId }),
  });

  /** A client bound to one organization, so concurrent calls cannot mix context. */
  const scoped = (org: string) =>
    createBakeryClient({
      baseUrl,
      fetch: fetchImpl,
      getContext: () => ({ organizationId: org }),
    });

  const failed = (error: unknown): ApiResult<never> => ({
    ok: false,
    error: toApiFailure(error),
  });

  const filesCall = async <T>(
    org: string,
    request: (scoped: BakeryClient) => Promise<T>,
  ): Promise<ApiResult<T>> => {
    const scoped = createBakeryClient({
      baseUrl,
      fetch: fetchImpl,
      getContext: () => ({ organizationId: org }),
    });
    try {
      return { ok: true, data: await request(scoped) };
    } catch (error) {
      return failed(error);
    }
  };

  const workerResult = async <T>(
    org: string,
    request: (scoped: BakeryClient) => Promise<T>,
  ): Promise<ApiResult<T>> => {
    organizationId = org;
    try {
      return { ok: true, data: await request(client) };
    } catch (error) {
      return failed(error);
    } finally {
      organizationId = undefined;
    }
  };

  return {
    plugins: {
      packages(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["pluginPackages.list"]({
              cursor: options.cursor,
              limit: options.limit,
            }, { signal: options.signal }),
        );
      },
      versions(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["pluginVersions.list"]({
              id: options.packageId,
              cursor: options.cursor,
              limit: options.limit,
            }, { signal: options.signal }),
        );
      },
      installs(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["pluginInstalls.list"]({
              cursor: options.cursor,
              limit: options.limit,
            }, { signal: options.signal }),
        );
      },
      pages(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["pluginPages.list"]({
              cursor: options.cursor,
              limit: options.limit,
            }, { signal: options.signal }),
        );
      },
      page(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["pluginPages.get"]({
              id: options.installId,
              pageId: options.pageId,
            }, { signal: options.signal }),
        );
      },
      install(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["pluginInstalls.create"]({
              packageId: options.packageId,
              versionId: options.versionId,
              scope: options.scope,
            }, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
      author(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["pluginAuthoringRuns.create"](options.input, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
      authoringRun(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["pluginAuthoringRuns.get"]({ id: options.id }, {
              signal: options.signal,
            }),
        );
      },
      savedData(options) {
        return workerResult(
          options.organizationId,
          async (scoped): Promise<SavedDataPage> => {
            const page = await scoped.actions["pluginStateItems.list"]({
              id: options.installId,
              cursor: options.cursor,
              limit: options.limit,
            }, { signal: options.signal });
            return {
              items: page.items.map((item) => ({
                id: item.id,
                namespace: item.namespace,
                key: item.key,
                sizeBytes: item.sizeBytes,
                updatedAt: item.updatedAt,
              })),
              nextCursor: page.nextCursor,
            };
          },
        );
      },
      update(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["pluginInstalls.update"]({
              id: options.id,
              ...options.change,
            }, {
              ifMatch: versionEtag(options.version),
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
    },
    previews: {
      availability(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["previews.availability"]({}, {
              signal: options.signal,
            }),
        );
      },
      list(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["previews.list"]({
              runId: options.runId,
              limit: options.limit,
            }, { signal: options.signal }),
        );
      },
      access(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["previews.access"]({ id: options.previewId }, {
              signal: options.signal,
            }),
        );
      },
      stop(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["previews.stop"]({ id: options.previewId }, {
              idempotencyKey: options.idempotencyKey ?? crypto.randomUUID(),
              signal: options.signal,
            }),
        );
      },
    },
    batches: {
      list(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["batches.list"]({
              repositoryId: options.repositoryId,
              cursor: options.cursor,
              limit: options.limit,
            }, { signal: options.signal }),
        );
      },
      startable(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["batches.startable"]({
              repositoryId: options.repositoryId,
              cursor: options.cursor,
              limit: options.limit,
            }, { signal: options.signal }),
        );
      },
      get(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["batches.get"]({ id: options.id }, {
              signal: options.signal,
            }),
        );
      },
      create(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["batches.create"](options.input, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
      control(options) {
        const name = {
          pause: "batches.pause",
          resume: "batches.resume",
          startNext: "batches.startNext",
          finish: "batches.finish",
        }[options.action] as "batches.pause";
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions[name]({ id: options.id }, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
      stop(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["batches.stop"]({
              id: options.id,
              cancelCurrent: options.cancelCurrent,
            }, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
    },
    tickets: {
      list(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["externalTickets.list"]({
              sourceId: options.sourceId,
              state: options.state,
              cursor: options.cursor,
              limit: options.limit,
            }, { signal: options.signal }),
        );
      },
      get(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["externalTickets.get"]({ id: options.id }, {
              signal: options.signal,
            }),
        );
      },
      check(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["ticketReadiness.create"]({
              id: options.id,
              expectedSourcePolicyRevision:
                options.expectedSourcePolicyRevision,
            }, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
      request(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["ticketRequests.create"]({
              id: options.id,
              intent: options.intent,
              expectedSourcePolicyRevision:
                options.expectedSourcePolicyRevision,
              requirementsDigest: options.requirementsDigest,
              ...(options.preset === undefined
                ? {}
                : { preset: options.preset }),
            }, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
      cancelRequest(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["ticketRequests.cancel"]({ id: options.requestId }, {
              ifMatch: versionEtag(options.version),
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
      sources(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["ticketSources.list"]({
              cursor: options.cursor,
              limit: options.limit,
            }, { signal: options.signal }),
        );
      },
      createSource(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["ticketSources.create"](options.input, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
      source(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["ticketSources.get"]({ id: options.id }, {
              signal: options.signal,
            }),
        );
      },
      preview(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["ticketSources.preview"]({ id: options.sourceId }, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
      lookupPerson(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["ticketSources.lookupPerson"]({
              id: options.sourceId,
              login: options.login,
            }, { signal: options.signal }),
        );
      },
      updateSource(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["ticketSources.update"]({
              id: options.id,
              ...options.input,
            }, {
              ifMatch: versionEtag(options.version),
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
      sync(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["ticketSources.sync"]({ id: options.sourceId }, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
      links(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["ticketTaskLinks.list"]({
              ...(options.externalTicketId === undefined
                ? {}
                : { externalTicketId: options.externalTicketId }),
              ...(options.taskId === undefined
                ? {}
                : { taskId: options.taskId }),
              ...(options.cursor === undefined
                ? {}
                : { cursor: options.cursor }),
              ...(options.limit === undefined ? {} : { limit: options.limit }),
            }, { signal: options.signal }),
        );
      },
      requests(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["ticketRequests.list"]({
              externalTicketId: options.externalTicketId,
              ...(options.cursor === undefined
                ? {}
                : { cursor: options.cursor }),
              ...(options.limit === undefined ? {} : { limit: options.limit }),
            }, { signal: options.signal }),
        );
      },
      labels(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["ticketSources.labels"]({
              id: options.sourceId,
              ...(options.cursor === undefined
                ? {}
                : { cursor: options.cursor }),
              ...(options.limit === undefined ? {} : { limit: options.limit }),
            }, { signal: options.signal }),
        );
      },
      resyncNote(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["ticketTaskLinks.resyncNote"](
              { id: options.linkId },
              {
                ifMatch: versionEtag(options.version),
                idempotencyKey: options.idempotencyKey,
                signal: options.signal,
              },
            ),
        );
      },
      routingRules(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["ticketRoutingRules.get"]({ id: options.sourceId }, {
              signal: options.signal,
            }),
        );
      },
      replaceRoutingRules(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["ticketRoutingRules.replace"]({
              id: options.sourceId,
              ...options.input,
            }, {
              ifMatch: versionEtag(options.version),
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
    },
    workers: {
      list(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workers.list"]({
              cursor: options.cursor,
              limit: options.limit,
            }, { signal: options.signal }),
        );
      },
      get(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workers.get"]({ id: options.id }, {
              signal: options.signal,
            }),
        );
      },
      enroll(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workers.enroll"](options.input, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
      repairEnrollment(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workers.repairEnrollment"]({ id: options.id }, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
      update(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workers.update"](
              { id: options.id, ...options.input },
              {
                ifMatch: options.version === undefined
                  ? undefined
                  : versionEtag(options.version),
                idempotencyKey: options.idempotencyKey,
                signal: options.signal,
              },
            ),
        );
      },
      revoke(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workers.revoke"]({ id: options.id }, {
              ifMatch: options.version === undefined
                ? undefined
                : versionEtag(options.version),
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
    },
    modelProviderAccounts: {
      list(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["modelProviderAccounts.list"]({
              cursor: options.cursor,
            }, { signal: options.signal }),
        );
      },
    },
    providerRoutes: {
      list(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["providerRoutes.list"]({
              cursor: options.cursor,
              limit: options.limit,
            }, { signal: options.signal }),
        );
      },
      health(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["providerRoutes.health"]({ id: options.id }, {
              signal: options.signal,
            }),
        );
      },
      create(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["providerRoutes.create"](options.input, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
      update(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["providerRoutes.update"](
              { id: options.id, ...options.input },
              {
                ifMatch: options.version === undefined
                  ? undefined
                  : versionEtag(options.version),
                idempotencyKey: options.idempotencyKey,
                signal: options.signal,
              },
            ),
        );
      },
    },
    machines: {
      dispatchBlockers(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["machines.dispatchBlockers"]({ id: options.id }, {
              signal: options.signal,
            }),
        );
      },
      models(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["machines.models"]({
              id: options.id,
              cursor: options.cursor,
              limit: options.limit,
            }, { signal: options.signal }),
        );
      },
    },
    workerLinkRequests: {
      find(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerLinkRequests.find"](
              { userCode: options.userCode },
              { signal: options.signal },
            ),
        );
      },
      approve(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerLinkRequests.approve"](
              { id: options.id, ...options.input },
              {
                idempotencyKey: options.idempotencyKey,
                signal: options.signal,
              },
            ),
        );
      },
      decline(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerLinkRequests.decline"]({ id: options.id }, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
    },
    workerEnrollments: {
      list(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerEnrollments.list"]({
              cursor: options.cursor,
              limit: options.limit,
            }, { signal: options.signal }),
        );
      },
      get(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerEnrollments.get"]({ id: options.id }, {
              signal: options.signal,
            }),
        );
      },
      cancel(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerEnrollments.cancel"]({ id: options.id }, {
              ifMatch: options.version === undefined
                ? undefined
                : versionEtag(options.version),
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
      replace(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerEnrollments.replace"]({ id: options.id }, {
              ifMatch: options.version === undefined
                ? undefined
                : versionEtag(options.version),
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
    },
    workerAgents: {
      list(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerAgents.list"]({
              id: options.id,
              cursor: options.cursor,
              limit: options.limit,
            }, { signal: options.signal }),
        );
      },
      setEnabled(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerAgents.update"]({
              id: options.id,
              agentKey: options.agentKey,
              enabled: options.enabled,
            }, {
              ifMatch: versionEtag(options.version),
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
      setAutoUpdate(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerAgents.update"]({
              id: options.id,
              agentKey: options.agentKey,
              autoUpdate: options.autoUpdate,
            }, {
              ifMatch: versionEtag(options.version),
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
    },
    workerComponents: {
      list(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerComponents.list"]({
              id: options.id,
              cursor: options.cursor,
              limit: options.limit,
            }, { signal: options.signal }),
        );
      },
    },
    workerMaintenance: {
      refreshInventory(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerMaintenance.create"]({
              id: options.id,
              verb: "refresh_inventory",
            }, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
      get(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerMaintenance.get"]({
              id: options.id,
              operationId: options.operationId,
            }, { signal: options.signal }),
        );
      },
      changeSoftware(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerMaintenance.create"]({
              id: options.id,
              verb: options.verb,
              componentKey: options.componentKey,
              targetVersion: options.targetVersion,
            }, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
      list(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerMaintenance.list"]({
              id: options.id,
              cursor: options.cursor,
              limit: options.limit,
            }, { signal: options.signal }),
        );
      },
      cancel(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerMaintenance.cancel"]({
              id: options.id,
              operationId: options.operationId,
            }, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
    },
    workerAttempts: {
      list(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerAttempts.list"]({
              id: options.id,
              state: options.state,
              cursor: options.cursor,
              limit: options.limit,
            }, { signal: options.signal }),
        );
      },
    },
    workerProviderBindings: {
      list(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerProviderBindings.list"]({
              id: options.id,
              cursor: options.cursor,
              limit: options.limit,
            }, { signal: options.signal }),
        );
      },
      create(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerProviderBindings.create"]({
              id: options.workerId,
              ...options.input,
            }, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
      listAll(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerProviderBindings.listAll"]({
              q: options.q,
              status: options.status,
              cursor: options.cursor,
              limit: options.limit,
            }, { signal: options.signal }),
        );
      },
      listSignIns(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerProviderBindings.listSignIns"]({
              id: options.workerId,
              cursor: options.cursor,
              limit: options.limit,
            }, { signal: options.signal }),
        );
      },
      disable(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerProviderBindings.disable"]({
              id: options.workerId,
              bindingId: options.bindingId,
            }, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
      enable(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerProviderBindings.enable"]({
              id: options.workerId,
              bindingId: options.bindingId,
            }, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
      check(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerProviderBindings.check"]({
              id: options.workerId,
              bindingId: options.bindingId,
            }, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
      signOut(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerProviderBindings.signOut"]({
              id: options.workerId,
              bindingId: options.bindingId,
            }, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
      chooseAccount(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerProviderBindings.chooseAccount"]({
              id: options.workerId,
              bindingId: options.bindingId,
              modelProviderAccountId: options.modelProviderAccountId,
            }, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
    },
    workerProviderAuth: {
      create(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerProviderAuth.create"]({
              id: options.workerId,
              bindingId: options.bindingId,
            }, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
      get(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerProviderAuth.get"]({
              id: options.workerId,
              bindingId: options.bindingId,
              authAttemptId: options.authAttemptId,
            }, { signal: options.signal }),
        );
      },
      cancel(options) {
        return workerResult(
          options.organizationId,
          (scoped) =>
            scoped.actions["workerProviderAuth.cancel"]({
              id: options.workerId,
              bindingId: options.bindingId,
              authAttemptId: options.authAttemptId,
            }, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
        );
      },
    },
    output: {
      async attempts(org, taskId, jobId, cursor, signal) {
        const scoped = createBakeryClient({
          baseUrl,
          fetch: fetchImpl,
          getContext: () => ({ organizationId: org }),
        });
        try {
          return {
            ok: true,
            data: await scoped.actions["jobAttempts.list"]({
              id: jobId,
              taskId,
              cursor,
              limit: 25,
            }, { signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async list(org, input, signal) {
        const scoped = createBakeryClient({
          baseUrl,
          fetch: fetchImpl,
          getContext: () => ({ organizationId: org }),
        });
        try {
          return {
            ok: true,
            data: await scoped.actions["output.streams.list"](input, {
              signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async read(org, streamId, signal) {
        const scoped = createBakeryClient({
          baseUrl,
          fetch: fetchImpl,
          getContext: () => ({ organizationId: org }),
        });
        try {
          return {
            ok: true,
            data: await scoped.actions["output.streams.read"]({ streamId }, {
              signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      socketUrl(org) {
        const url = new URL(
          `${baseUrl.replace(/\/$/, "")}/v1/events`,
          globalThis.location.origin,
        );
        url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
        url.searchParams.set("organizationId", org);
        return url.href;
      },
    },
    taskTargets: {
      async read(org, taskId, signal) {
        const scoped = createBakeryClient({
          baseUrl,
          fetch: fetchImpl,
          getContext: () => ({ organizationId: org }),
        });
        try {
          return {
            ok: true,
            data: await scoped.actions["taskTargets.get"]({ id: taskId }, {
              signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async save(org, taskId, input, idempotencyKey) {
        const scoped = createBakeryClient({
          baseUrl,
          fetch: fetchImpl,
          getContext: () => ({ organizationId: org }),
        });
        try {
          return {
            ok: true,
            data: await scoped.actions["taskTargets.save"](
              { id: taskId, ...input },
              { idempotencyKey },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },
    files: {
      createArtifact(org, input, options) {
        return filesCall(
          org,
          (scoped) => scoped.actions["artifacts.create"](input, options),
        );
      },
      publishUpload(org, input, options) {
        return filesCall(
          org,
          (scoped) =>
            scoped.actions["artifactVersions.create"](input, {
              idempotencyKey: options.idempotencyKey,
              ifMatch: versionEtag(options.version),
            }),
        );
      },
      uploadLimits(org, signal) {
        return filesCall(
          org,
          (scoped) => scoped.actions["blobUploads.limits"]({}, { signal }),
        );
      },
      startUpload(org, input, signal) {
        return filesCall(
          org,
          (scoped) => scoped.actions["blobUploads.start"](input, { signal }),
        );
      },
      uploadPart(org, input, signal) {
        return filesCall(
          org,
          (scoped) => scoped.actions["blobUploads.part"](input, { signal }),
        );
      },
      completeUpload(org, sessionId, signal) {
        return filesCall(
          org,
          (scoped) =>
            scoped.actions["blobUploads.complete"]({ id: sessionId }, {
              signal,
            }),
        );
      },
      save(org, input, options) {
        return filesCall(
          org,
          (scoped) =>
            scoped.actions["storageFiles.put"](input, {
              idempotencyKey: options.idempotencyKey,
              ...(options.replacing === undefined
                ? {}
                : { ifMatch: versionEtag(options.replacing) }),
              signal: options.signal,
            }),
        );
      },
      createFolder(org, path) {
        return filesCall(
          org,
          (scoped) =>
            scoped.actions["storageFolders.create"]({ path }, {
              idempotencyKey: crypto.randomUUID(),
            }),
        );
      },
      move(org, entry, destinationPath) {
        return filesCall(
          org,
          (scoped) =>
            scoped.actions["storageEntries.move"]({
              id: entry.id,
              destinationPath,
            }, {
              idempotencyKey: crypto.randomUUID(),
              ifMatch: versionEtag(entry.version),
            }),
        );
      },
      trash(org, entry) {
        return filesCall(
          org,
          (scoped) =>
            scoped.actions["storageEntries.trash"]({ id: entry.id }, {
              idempotencyKey: crypto.randomUUID(),
              ifMatch: versionEtag(entry.version),
            }),
        );
      },
      restore(org, entry) {
        return filesCall(
          org,
          (scoped) =>
            scoped.actions["storageEntries.restore"]({ id: entry.id }, {
              idempotencyKey: crypto.randomUUID(),
              ifMatch: versionEtag(entry.version),
            }),
        );
      },
      purge(org, entryId) {
        return filesCall(
          org,
          (scoped) =>
            scoped.actions["storageEntries.purge"]({ id: entryId }, {
              idempotencyKey: crypto.randomUUID(),
            }),
        );
      },
      async roots(org, signal) {
        const scoped = createBakeryClient({
          baseUrl,
          fetch: fetchImpl,
          getContext: () => ({ organizationId: org }),
        });
        try {
          return {
            ok: true,
            data: await scoped.actions["storageRoots.list"]({}, { signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async entries(org, folderId, cursor, signal, order) {
        const scoped = createBakeryClient({
          baseUrl,
          fetch: fetchImpl,
          getContext: () => ({ organizationId: org }),
        });
        try {
          return {
            ok: true,
            data: await scoped.actions["storageFolderEntries.list"]({
              id: folderId,
              cursor,
              limit: 50,
              ...(order === undefined ? {} : {
                sort: order.sort,
                direction: order.direction,
              }),
            }, { signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async versions(org, fileId, cursor, signal) {
        const scoped = createBakeryClient({
          baseUrl,
          fetch: fetchImpl,
          getContext: () => ({ organizationId: org }),
        });
        try {
          return {
            ok: true,
            data: await scoped.actions["storageFileVersions.list"]({
              id: fileId,
              cursor,
              limit: 50,
            }, { signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async atVersion(org, versionId, signal) {
        const scoped = createBakeryClient({
          baseUrl,
          fetch: fetchImpl,
          getContext: () => ({ organizationId: org }),
        });
        try {
          return {
            ok: true,
            data: await scoped.actions["storageFiles.byVersion"]({
              id: versionId,
            }, { signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async search(org, input, signal) {
        const scoped = createBakeryClient({
          baseUrl,
          fetch: fetchImpl,
          getContext: () => ({ organizationId: org }),
        });
        try {
          return {
            ok: true,
            data: await scoped.actions["files.search"]({
              ...input,
              limit: 25,
            }, { signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      mediaUrl(org, fileId, revision) {
        const query = new URLSearchParams({ organizationId: org });
        if (revision !== undefined) query.set("revision", String(revision));
        return `${baseUrl.replace(/\/$/, "")}/v1/storage/files/${
          encodeURIComponent(fileId)
        }/content?${query.toString()}`;
      },
      thumbnailUrl(org, fileId, revision) {
        const query = new URLSearchParams({ organizationId: org });
        if (revision !== undefined) query.set("revision", String(revision));
        return `${baseUrl.replace(/\/$/, "")}/v1/storage/files/${
          encodeURIComponent(fileId)
        }/thumbnail?${query.toString()}`;
      },
      async facts(org, kind, signal) {
        const scoped = createBakeryClient({
          baseUrl,
          fetch: fetchImpl,
          getContext: () => ({ organizationId: org }),
        });
        try {
          return {
            ok: true,
            data: await scoped.actions["files.facts"]({ kind }, { signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async library(org, path, cursor, signal) {
        const scoped = createBakeryClient({
          baseUrl,
          fetch: fetchImpl,
          getContext: () => ({ organizationId: org }),
        });
        try {
          return {
            ok: true,
            data: await scoped.actions["files.library"]({
              path,
              cursor,
              limit: 100,
            }, { signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async content(org, fileId, revision, signal, range) {
        const scoped = createBakeryClient({
          baseUrl,
          fetch: fetchImpl,
          getContext: () => ({ organizationId: org }),
        });
        try {
          return {
            ok: true,
            data: await scoped.actions["storageFiles.content"]({
              id: fileId,
              revision,
              ...(range === undefined ? {} : { range }),
            }, { signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async probe(org, fileId, revision, signal) {
        const scoped = createBakeryClient({
          baseUrl,
          fetch: fetchImpl,
          getContext: () => ({ organizationId: org }),
        });
        try {
          return {
            ok: true,
            data: await scoped.actions["storageFiles.probe"]({
              id: fileId,
              organizationId: org,
              ...(revision === undefined ? {} : { revision }),
            }, { signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async uses(org, fileId, cursor, signal) {
        const scoped = createBakeryClient({
          baseUrl,
          fetch: fetchImpl,
          getContext: () => ({ organizationId: org }),
        });
        try {
          return {
            ok: true,
            data: await scoped.actions["storageFileUses.list"]({
              id: fileId,
              cursor,
              limit: 50,
            }, { signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },
    sessions: {
      async list(org, runStepId, signal) {
        const scoped = createBakeryClient({
          baseUrl,
          fetch: fetchImpl,
          getContext: () => ({ organizationId: org }),
        });
        try {
          return {
            ok: true,
            data: await scoped.actions["sessions.list"]({ runStepId }, {
              signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async feed(org, sessionId, cursor, signal) {
        const scoped = createBakeryClient({
          baseUrl,
          fetch: fetchImpl,
          getContext: () => ({ organizationId: org }),
        });
        try {
          return {
            ok: true,
            data: await scoped.actions["sessions.feed"](
              { id: sessionId, ...(cursor === undefined ? {} : { cursor }) },
              { signal },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async stream(org, sessionId, lastEventId, signal) {
        try {
          const headers = new Headers({
            Accept: "text/event-stream",
            "Bakery-Organization-Id": org,
          });
          if (lastEventId !== undefined) {
            headers.set("Last-Event-ID", lastEventId);
          }
          const response = await fetchImpl(
            baseUrl.replace(/\/$/, "") + "/v1/sessions/" +
              encodeURIComponent(sessionId) + "/feed/stream",
            { method: "GET", credentials: "include", headers, signal },
          );
          if (!response.ok) return failed(await problemOf(response));
          if (!response.body) {
            return failed(new ApiTransportError("protocol", response.status));
          }
          return { ok: true, data: response.body };
        } catch (error) {
          return failed(error);
        }
      },
    },
    async readiness(signal) {
      try {
        return { ok: true, data: await client.health.ready({ signal }) };
      } catch (error) {
        return failed(error);
      }
    },

    async identity(signal) {
      try {
        return {
          ok: true,
          data: await client.actions["identity.get"]({}, { signal }),
        };
      } catch (error) {
        return failed(error);
      }
    },

    async installationStatus(signal) {
      try {
        return {
          ok: true,
          data: await client.actions["installation.status"]({}, { signal }),
        };
      } catch (error) {
        return failed(error);
      }
    },

    async installationPublicAddress(signal) {
      try {
        return {
          ok: true,
          data: await client.actions["installation.publicAddress"]({}, {
            signal,
          }),
        };
      } catch (error) {
        return failed(error);
      }
    },

    async listOrganizations(cursor, signal) {
      try {
        return {
          ok: true,
          data: await client.actions["organizations.list"](
            cursor === undefined ? {} : { cursor },
            { signal },
          ),
        };
      } catch (error) {
        return failed(error);
      }
    },

    invitations: {
      async preview(invitationId, signal) {
        try {
          return {
            ok: true,
            data: await client.actions[
              "organizationInvitations.preview"
            ]({ invitationId }, { signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },

      async recipientGet(id, signal) {
        try {
          return {
            ok: true,
            data: await client.actions[
              "organizationInvitations.recipientGet"
            ]({ id }, { signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },

      async recipientAccept(invitationId, signal) {
        try {
          return {
            ok: true,
            data: await client.actions[
              "organizationInvitations.recipientAccept"
            ]({ invitationId }, { signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },

      async recipientReject(invitationId, signal) {
        try {
          return {
            ok: true,
            data: await client.actions[
              "organizationInvitations.recipientReject"
            ]({ invitationId }, { signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    profile: {
      async get(signal) {
        try {
          return {
            ok: true,
            data: await client.actions["profile.get"]({}, { signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },

      async update(options) {
        try {
          return {
            ok: true,
            data: await client.actions["profile.update"](options.input, {
              ifMatch: versionEtag(options.version),
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    auditEvents: {
      async list(options) {
        organizationId = options.organizationId;
        try {
          return {
            ok: true,
            data: await client.actions["auditEvents.list"](options.query, {
              signal: options.signal,
            }),
          };
        } catch (error) {
          return failed(error);
        } finally {
          organizationId = undefined;
        }
      },
      async export(options) {
        organizationId = options.organizationId;
        try {
          return {
            ok: true,
            data: await client.actions["auditEvents.export"](options.query, {
              signal: options.signal,
            }),
          };
        } catch (error) {
          return failed(error);
        } finally {
          organizationId = undefined;
        }
      },
    },

    auditRetention: {
      async get(options) {
        organizationId = options.organizationId;
        try {
          return {
            ok: true,
            data: await client.actions["auditRetention.get"]({}, {
              signal: options.signal,
            }),
          };
        } catch (error) {
          return failed(error);
        } finally {
          organizationId = undefined;
        }
      },
      async update(options) {
        organizationId = options.organizationId;
        try {
          return {
            ok: true,
            data: await client.actions["auditRetention.update"](
              options.input,
              {
                idempotencyKey: options.idempotencyKey,
                signal: options.signal,
              },
            ),
          };
        } catch (error) {
          return failed(error);
        } finally {
          organizationId = undefined;
        }
      },
    },

    organizationRoles: {
      async list(options) {
        organizationId = options.organizationId;
        try {
          return {
            ok: true,
            data: await client.actions["organizationRoles.list"](
              { limit: 100 },
              { signal: options.signal },
            ),
          };
        } catch (error) {
          return failed(error);
        } finally {
          organizationId = undefined;
        }
      },
      async create(options) {
        organizationId = options.organizationId;
        try {
          return {
            ok: true,
            data: await client.actions["organizationRoles.create"](
              options.input,
              { idempotencyKey: options.idempotencyKey },
            ),
          };
        } catch (error) {
          return failed(error);
        } finally {
          organizationId = undefined;
        }
      },
      async update(options) {
        organizationId = options.organizationId;
        try {
          return {
            ok: true,
            data: await client.actions["organizationRoles.update"]({
              id: options.id,
              ...options.input,
            }, {
              ifMatch: versionEtag(options.version),
              idempotencyKey: options.idempotencyKey,
            }),
          };
        } catch (error) {
          return failed(error);
        } finally {
          organizationId = undefined;
        }
      },
      async delete(options) {
        organizationId = options.organizationId;
        try {
          return {
            ok: true,
            data: await client.actions["organizationRoles.delete"]({
              id: options.id,
            }, {
              ifMatch: versionEtag(options.version),
              idempotencyKey: options.idempotencyKey,
            }),
          };
        } catch (error) {
          return failed(error);
        } finally {
          organizationId = undefined;
        }
      },
      async assign(options) {
        organizationId = options.organizationId;
        try {
          return {
            ok: true,
            data: await client.actions["organizationRoles.assign"]({
              id: options.id,
              principalId: options.principalId,
            }, { idempotencyKey: options.idempotencyKey }),
          };
        } catch (error) {
          return failed(error);
        } finally {
          organizationId = undefined;
        }
      },
      async unassign(options) {
        organizationId = options.organizationId;
        try {
          return {
            ok: true,
            data: await client.actions["organizationRoles.unassign"]({
              id: options.id,
              principalId: options.principalId,
            }, { idempotencyKey: options.idempotencyKey }),
          };
        } catch (error) {
          return failed(error);
        } finally {
          organizationId = undefined;
        }
      },
    },

    principals: {
      async list(options) {
        organizationId = options.organizationId;
        try {
          return {
            ok: true,
            data: await client.actions["principals.list"](
              {
                limit: 100,
                ...(options.cursor === undefined
                  ? {}
                  : { cursor: options.cursor }),
              },
              { signal: options.signal },
            ),
          };
        } catch (error) {
          return failed(error);
        } finally {
          organizationId = undefined;
        }
      },
    },

    scimConnection: {
      async get(options) {
        organizationId = options.organizationId;
        try {
          return {
            ok: true,
            data: await client.actions["scimConnection.get"]({}, {
              signal: options.signal,
            }),
          };
        } catch (error) {
          return failed(error);
        } finally {
          organizationId = undefined;
        }
      },
      async create(options) {
        organizationId = options.organizationId;
        try {
          return {
            ok: true,
            data: await client.actions["scimConnection.create"](
              options.input,
              { signal: options.signal },
            ),
          };
        } catch (error) {
          return failed(error);
        } finally {
          organizationId = undefined;
        }
      },
      async rotate(options) {
        organizationId = options.organizationId;
        try {
          return {
            ok: true,
            data: await client.actions["scimConnection.rotate"](
              options.input,
              { signal: options.signal },
            ),
          };
        } catch (error) {
          return failed(error);
        } finally {
          organizationId = undefined;
        }
      },
      async revoke(options) {
        organizationId = options.organizationId;
        try {
          return {
            ok: true,
            data: await client.actions["scimConnection.revoke"]({}, {
              signal: options.signal,
            }),
          };
        } catch (error) {
          return failed(error);
        } finally {
          organizationId = undefined;
        }
      },
    },

    installationAuditEvents: {
      async list(options) {
        try {
          return {
            ok: true,
            data: await client.actions["installationAuditEvents.list"](
              options.query,
              { signal: options.signal },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    userPreferences: {
      async get(options) {
        organizationId = options.organizationId;
        try {
          return {
            ok: true,
            data: await client.actions["userPreferences.get"]({}, {
              signal: options.signal,
            }),
          };
        } catch (error) {
          return failed(error);
        } finally {
          organizationId = undefined;
        }
      },

      async update(options) {
        organizationId = options.organizationId;
        try {
          return {
            ok: true,
            data: await client.actions["userPreferences.update"](
              options.input,
              {
                idempotencyKey: options.idempotencyKey,
                signal: options.signal,
              },
            ),
          };
        } catch (error) {
          return failed(error);
        } finally {
          organizationId = undefined;
        }
      },
    },

    organizations: {
      async get(options) {
        organizationId = options.organizationId;
        try {
          const data = await client.actions["organizations.get"](
            { id: options.organizationId },
            { signal: options.signal },
          );
          if (data.id !== options.organizationId) {
            throw new ApiTransportError("protocol", 200);
          }
          return { ok: true, data };
        } catch (error) {
          return failed(error);
        } finally {
          organizationId = undefined;
        }
      },

      async effectiveAccess(options) {
        organizationId = options.organizationId;
        try {
          const data = await client.actions["organizations.effectiveAccess"](
            { id: options.organizationId },
            { signal: options.signal },
          );
          if (data.organizationId !== options.organizationId) {
            throw new ApiTransportError("protocol", 200);
          }
          return { ok: true, data };
        } catch (error) {
          return failed(error);
        } finally {
          organizationId = undefined;
        }
      },

      async update(options) {
        organizationId = options.organizationId;
        try {
          const data = await client.actions["organizations.update"](
            { id: options.organizationId, ...options.input },
            {
              ifMatch: versionEtag(options.version),
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            },
          );
          if (data.id !== options.organizationId) {
            throw new ApiTransportError("protocol", 200);
          }
          return { ok: true, data };
        } catch (error) {
          return failed(error);
        } finally {
          organizationId = undefined;
        }
      },
    },

    installationCapabilities: {
      async get(signal) {
        try {
          return {
            ok: true,
            data: await client.actions["installation.capabilities"]({}, {
              signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    telemetryDestinations: {
      async list(query, signal) {
        try {
          return {
            ok: true,
            data: await client.actions["telemetryDestinations.list"](
              query ?? {},
              { signal },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async get(id, signal) {
        try {
          return {
            ok: true,
            data: await client.actions["telemetryDestinations.get"](
              { id },
              { signal },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async create(options) {
        try {
          return {
            ok: true,
            data: await client.actions["telemetryDestinations.create"](
              options.input,
              {
                idempotencyKey: options.idempotencyKey,
                signal: options.signal,
              },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async update(options) {
        try {
          return {
            ok: true,
            data: await client.actions["telemetryDestinations.update"](
              { id: options.id, ...options.input },
              {
                ifMatch: versionEtag(options.version),
                idempotencyKey: options.idempotencyKey,
                signal: options.signal,
              },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async remove(options) {
        try {
          await client.actions["telemetryDestinations.delete"](
            { id: options.id },
            {
              ifMatch: versionEtag(options.version),
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            },
          );
          return { ok: true, data: undefined };
        } catch (error) {
          return failed(error);
        }
      },
      async test(options) {
        try {
          return {
            ok: true,
            data: await client.actions["telemetryDestinations.test"](
              options.input,
              {
                idempotencyKey: options.idempotencyKey,
                signal: options.signal,
              },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    alertRules: {
      async list(signal) {
        try {
          return {
            ok: true,
            data: await client.actions["alertRules.list"]({}, { signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async update(options) {
        try {
          return {
            ok: true,
            data: await client.actions["alertRules.update"](options.input, {
              ifMatch: versionEtag(options.version),
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    alertChannels: {
      async list(signal) {
        try {
          return {
            ok: true,
            data: await client.actions["alertChannels.list"]({}, { signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async create(options) {
        try {
          return {
            ok: true,
            data: await client.actions["alertChannels.create"](options.input, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async update(options) {
        try {
          return {
            ok: true,
            data: await client.actions["alertChannels.update"](
              { id: options.id, ...options.input },
              {
                ifMatch: versionEtag(options.version),
                idempotencyKey: options.idempotencyKey,
                signal: options.signal,
              },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async remove(options) {
        try {
          await client.actions["alertChannels.delete"](
            { id: options.id },
            {
              ifMatch: versionEtag(options.version),
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            },
          );
          return { ok: true, data: undefined };
        } catch (error) {
          return failed(error);
        }
      },
      async test(options) {
        try {
          return {
            ok: true,
            data: await client.actions["alertChannels.test"](
              { id: options.id },
              {
                idempotencyKey: options.idempotencyKey,
                signal: options.signal,
              },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async rotateSecret(options) {
        try {
          return {
            ok: true,
            data: await client.actions["alertChannels.rotateSecret"](
              { id: options.id },
              {
                ifMatch: versionEtag(options.version),
                idempotencyKey: options.idempotencyKey,
                signal: options.signal,
              },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    sandboxProviders: {
      async list(organizationId, signal) {
        try {
          return {
            ok: true,
            data: await client.actions["sandboxProviders.list"](
              { organizationId, limit: 100 },
              { signal },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async create(options) {
        try {
          return {
            ok: true,
            data: await client.actions["sandboxProviders.create"](
              options.input,
              {
                idempotencyKey: options.idempotencyKey,
                signal: options.signal,
              },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async update(options) {
        try {
          return {
            ok: true,
            data: await client.actions["sandboxProviders.update"](
              { id: options.id, ...options.input },
              {
                ifMatch: versionEtag(options.version),
                idempotencyKey: options.idempotencyKey,
                signal: options.signal,
              },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async test(options) {
        try {
          return {
            ok: true,
            data: await client.actions["sandboxProviders.test"](
              { id: options.id },
              {
                idempotencyKey: options.idempotencyKey,
                signal: options.signal,
              },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    alerts: {
      async list(query, signal) {
        try {
          return {
            ok: true,
            data: await client.actions["alerts.list"](query ?? {}, { signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    spendSettings: {
      async get(options) {
        try {
          return {
            ok: true,
            data: await scoped(options.organizationId).actions[
              "spendSettings.get"
            ]({}, { signal: options.signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    accountSwitchingRules: {
      async get(options) {
        try {
          return {
            ok: true,
            data: await scoped(options.organizationId).actions[
              "accountSwitchingRules.get"
            ]({}, { signal: options.signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async put(options) {
        try {
          return {
            ok: true,
            data: await scoped(options.organizationId).actions[
              "accountSwitchingRules.put"
            ](options.input, {
              ...(options.version === 0
                ? {}
                : { ifMatch: versionEtag(options.version) }),
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    agentDefaults: {
      async get(options) {
        try {
          return {
            ok: true,
            data: await scoped(options.organizationId).actions[
              "agentDefaults.get"
            ]({}, { signal: options.signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async listOptions(options) {
        try {
          return {
            ok: true,
            data: await scoped(options.organizationId).actions[
              "agentDefaults.listOptions"
            ]({
              ...(options.cursor === undefined
                ? {}
                : { cursor: options.cursor }),
              ...(options.limit === undefined ? {} : { limit: options.limit }),
            }, { signal: options.signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async put(options) {
        try {
          return {
            ok: true,
            data: await scoped(options.organizationId).actions[
              "agentDefaults.put"
            ](options.input, {
              ...(options.version === 0
                ? {}
                : { ifMatch: versionEtag(options.version) }),
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    storageSettings: {
      async get(options) {
        try {
          return {
            ok: true,
            data: await scoped(options.organizationId).actions[
              "storageSettings.get"
            ]({}, { signal: options.signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async put(options) {
        try {
          return {
            ok: true,
            data: await scoped(options.organizationId).actions[
              "storageSettings.put"
            ](options.input, {
              // The first save has no version yet and refuses an If-Match.
              ...(options.version === 0
                ? {}
                : { ifMatch: versionEtag(options.version) }),
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    usage: {
      async list(options) {
        try {
          return {
            ok: true,
            data: await client.actions["usage.list"](options.query, {
              signal: options.signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    metrics: {
      async get(options) {
        try {
          return {
            ok: true,
            // Bound to the caller's organization: the shared client's context
            // is set and cleared by other calls and may be empty here.
            data: await scoped(options.organizationId).actions["metrics.get"](
              options.query,
              { signal: options.signal },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async sources(options) {
        try {
          return {
            ok: true,
            data: await scoped(options.organizationId).actions[
              "metrics.sources"
            ](options.query, { signal: options.signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    installationRestore: {
      async get(signal) {
        try {
          return {
            ok: true,
            data: (await client.actions["installationRestore.get"]({}, {
              signal,
            })).restore,
          };
        } catch (error) {
          return failed(error);
        }
      },
      async step(options) {
        try {
          return {
            ok: true,
            data: await client.actions["installationRestore.step"](
              { step: options.step, confirmation: options.confirmation },
              {
                idempotencyKey: options.idempotencyKey,
                signal: options.signal,
              },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    backups: {
      async status(signal) {
        try {
          return {
            ok: true,
            data: await client.actions["backups.status"]({}, { signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async list(options) {
        try {
          return {
            ok: true,
            data: await client.actions["backups.list"]({
              ...(options.cursor === undefined
                ? {}
                : { cursor: options.cursor }),
              ...(options.limit === undefined ? {} : { limit: options.limit }),
            }, { signal: options.signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async drills(options) {
        try {
          return {
            ok: true,
            data: await client.actions["backups.drills.list"]({
              ...(options.cursor === undefined
                ? {}
                : { cursor: options.cursor }),
              ...(options.limit === undefined ? {} : { limit: options.limit }),
            }, { signal: options.signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async start(options) {
        try {
          return {
            ok: true,
            data: await client.actions["backups.start"]({}, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async schedule(signal) {
        try {
          return {
            ok: true,
            data: await client.actions["backupSchedule.get"]({}, { signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async pointInTime(signal) {
        try {
          return {
            ok: true,
            data: await client.actions["backupPointInTime.get"]({}, { signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async offsite(signal) {
        try {
          return {
            ok: true,
            data: await client.actions["backupOffsite.get"]({}, { signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async issueRunnerCredential(signal) {
        try {
          return {
            ok: true,
            data: await client.actions["backupRunnerCredential.issue"]({}, {
              signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async putSchedule(options) {
        try {
          return {
            ok: true,
            data: await client.actions["backupSchedule.put"](options.input, {
              ...(options.version === undefined
                ? {}
                : { ifMatch: versionEtag(options.version) }),
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async putOffsite(options) {
        try {
          return {
            ok: true,
            data: await client.actions["backupOffsite.put"](options.input, {
              ...(options.version === undefined
                ? {}
                : { ifMatch: versionEtag(options.version) }),
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async putPointInTime(options) {
        try {
          return {
            ok: true,
            data: await client.actions["backupPointInTime.put"](options.input, {
              ...(options.version === undefined
                ? {}
                : { ifMatch: versionEtag(options.version) }),
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async verifyOffsite(options) {
        try {
          return {
            ok: true,
            data: await client.actions["backupOffsite.verify"]({}, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    installationUpdates: {
      async status(signal) {
        try {
          return {
            ok: true,
            data: await client.actions["installationUpdates.status"]({}, {
              signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async list(options) {
        try {
          return {
            ok: true,
            data: await client.actions["installationUpdates.list"]({
              ...(options.cursor === undefined
                ? {}
                : { cursor: options.cursor }),
              ...(options.limit === undefined ? {} : { limit: options.limit }),
            }, { signal: options.signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async dismiss(options) {
        try {
          return {
            ok: true,
            data: await client.actions["installationUpdates.dismiss"](
              { id: options.id },
              {
                idempotencyKey: options.idempotencyKey,
                signal: options.signal,
              },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    installationUncertainActions: {
      async get(signal) {
        try {
          return {
            ok: true,
            data: await client.actions["installationUncertainActions.get"](
              {},
              { signal },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    installationSettings: {
      async get(signal) {
        try {
          return {
            ok: true,
            data: await client.actions["installationSettings.get"]({}, {
              signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async update(options) {
        try {
          return {
            ok: true,
            data: await client.actions["installationSettings.update"](
              options.input,
              {
                ifMatch: versionEtag(options.version),
                idempotencyKey: options.idempotencyKey,
                signal: options.signal,
              },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    integrationAppRegistrations: {
      async get(signal) {
        try {
          return {
            ok: true,
            data: await client.actions["integrationAppRegistrations.get"]({}, {
              signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async begin(options) {
        try {
          return {
            ok: true,
            data: await client.actions["integrationAppRegistrations.begin"](
              options.input,
              { signal: options.signal },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async put(options) {
        try {
          return {
            ok: true,
            data: await client.actions["integrationAppRegistrations.put"](
              options.input,
              {
                ...(options.version === undefined
                  ? {}
                  : { ifMatch: versionEtag(options.version) }),
                idempotencyKey: options.idempotencyKey,
                signal: options.signal,
              },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    integrationClientCredentials: {
      async get(options) {
        try {
          return {
            ok: true,
            data: await client.actions["integrationClientCredentials.get"]({
              provider: options.provider,
            }, { signal: options.signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async put(options) {
        try {
          return {
            ok: true,
            data: await client.actions["integrationClientCredentials.put"](
              { provider: options.provider, ...options.input },
              {
                ...(options.version === undefined
                  ? {}
                  : { ifMatch: versionEtag(options.version) }),
                idempotencyKey: options.idempotencyKey,
                signal: options.signal,
              },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    skillStorage: {
      async get(signal) {
        try {
          return {
            ok: true,
            data: await client.actions["skillStorageSettings.get"]({}, {
              signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async put(options) {
        try {
          return {
            ok: true,
            data: await client.actions["skillStorageSettings.put"](
              options.input,
              {
                ...(options.version === undefined
                  ? {}
                  : { ifMatch: versionEtag(options.version) }),
                idempotencyKey: options.idempotencyKey,
                signal: options.signal,
              },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async verify(options) {
        try {
          return {
            ok: true,
            data: await client.actions["skillStorageSettings.verify"]({}, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    integrationConnections: {
      async create(options) {
        try {
          return {
            ok: true,
            data: await scoped(options.organizationId).actions[
              "integrationConnections.create"
            ](options.input, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async get(options) {
        try {
          return {
            ok: true,
            data: await scoped(options.organizationId).actions[
              "integrationConnections.get"
            ]({ id: options.id }, { signal: options.signal }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async list(options) {
        try {
          return {
            ok: true,
            data: await scoped(options.organizationId).actions[
              "integrationConnections.list"
            ](options.cursor === undefined ? {} : { cursor: options.cursor }, {
              signal: options.signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async update(options) {
        try {
          return {
            ok: true,
            data: await scoped(options.organizationId).actions[
              "integrationConnections.update"
            ]({ id: options.id, ...options.input }, {
              ifMatch: versionEtag(options.version),
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async remove(options) {
        try {
          return {
            ok: true,
            data: await scoped(options.organizationId).actions[
              "integrationConnections.remove"
            ]({ id: options.id }, {
              ifMatch: versionEtag(options.version),
              idempotencyKey: options.idempotencyKey,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async check(options) {
        try {
          return {
            ok: true,
            data: await scoped(options.organizationId).actions[
              "integrationConnections.check"
            ]({ id: options.id }, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    integrationResources: {
      async list(options) {
        try {
          return {
            ok: true,
            data: await scoped(options.organizationId).actions[
              "integrationResources.list"
            ]({ id: options.connectionId, ...options.query }, {
              signal: options.signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
      async update(options) {
        try {
          return {
            ok: true,
            data: await scoped(options.organizationId).actions[
              "integrationResources.update"
            ]({
              id: options.connectionId,
              resourceId: options.resourceId,
              ...options.input,
            }, {
              ifMatch: versionEtag(options.version),
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    integrationAuthAttempts: {
      async create(options) {
        try {
          return {
            ok: true,
            data: await scoped(options.organizationId).actions[
              "integrationAuthAttempts.create"
            ]({
              provider: options.provider ?? "github",
              ...(options.reconnectConnectionId === undefined
                ? {}
                : { reconnectConnectionId: options.reconnectConnectionId }),
              ...(options.returnPath === undefined
                ? {}
                : { returnPath: options.returnPath }),
            }, {
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            }),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    mySlackLink: {
      async get(organizationId, signal) {
        try {
          return {
            ok: true,
            data: await scoped(organizationId).actions["mySlackLink.get"](
              {},
              { signal },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },

      async start(organizationId) {
        try {
          return {
            ok: true,
            data: await scoped(organizationId).actions[
              "mySlackLinkAttempts.create"
            ]({}),
          };
        } catch (error) {
          return failed(error);
        }
      },

      async unlink(organizationId) {
        try {
          return {
            ok: true,
            data: await scoped(organizationId).actions["mySlackLink.delete"](
              {},
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    browserSessions: {
      async list(signal) {
        try {
          return {
            ok: true,
            data: await client.actions["browserSessions.list"](
              {},
              { signal },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },

      async revoke(id, signal) {
        try {
          return {
            ok: true,
            data: await client.actions["browserSessions.revoke"](
              { id },
              { signal },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },

      async revokeOthers(signal) {
        try {
          return {
            ok: true,
            data: await client.actions["browserSessions.revokeOthers"](
              {},
              { signal },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    access: createAccessAdminClient({
      baseUrl,
      fetchImpl,
      versionEtag,
      failed,
    }),

    connectedClients: {
      async list(signal) {
        try {
          return {
            ok: true,
            data: await client.actions["connectedClients.list"](
              {},
              { signal },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },

      async revoke(id, signal) {
        try {
          return {
            ok: true,
            data: await client.actions["connectedClients.revoke"](
              { id },
              { signal },
            ),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },

    auth: createAuthProviderClient({ baseUrl, fetch: fetchImpl }),

    async listArtifacts(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["artifacts.list"](
          {
            ...(options.repositoryId === undefined
              ? {}
              : { repositoryId: options.repositoryId }),
            ...(options.taskId === undefined ? {} : { taskId: options.taskId }),
            ...(options.artifactType === undefined
              ? {}
              : { artifactType: options.artifactType }),
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getArtifactStorage(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["artifactStorage.get"]({}, {
          signal: options.signal,
        });
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getArtifactPreviewAvailability(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["artifactPreviews.availability"]({}, {
          signal: options.signal,
        });
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async createArtifactPreview(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["artifactPreviews.create"](
          { id: options.versionId },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async revokeArtifactPreview(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["artifactPreviews.revoke"](
          { id: options.grantId },
          {
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getArtifact(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["artifacts.get"](
          { id: options.id },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listArtifactVersions(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["artifactVersions.list"](
          {
            id: options.artifactId,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getArtifactContent(options) {
      organizationId = options.organizationId;
      try {
        return {
          ok: true,
          data: await getArtifactContentResponse(fetchImpl, baseUrl, options),
        };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async importArtifactVersion(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["artifactVersions.import"](
          { id: options.artifactId, ...options.input },
          {
            ifMatch: options.ifMatch,
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async extractArtifactVersion(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["artifactVersions.extract"](
          {
            id: options.versionId,
            ...(options.startByte === undefined
              ? {}
              : { startByte: options.startByte }),
            ...(options.maxBytes === undefined
              ? {}
              : { maxBytes: options.maxBytes }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    /**
     * What the probe learned about this version's bytes, or nulls.
     *
     * Separate from the content read on purpose: the answer is small, it needs
     * no bytes, and a caller wants it before deciding whether to fetch any.
     */
    async readArtifactProbe(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["artifactVersions.probe"](
          { id: options.versionId },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listArtifactComments(options) {
      const { organizationId: scopeId, versionId, signal, ...input } = options;
      organizationId = scopeId;
      try {
        const data = await client.actions["artifactComments.list"](
          { id: versionId, ...input },
          { signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listArtifactCommentsAcrossVersions(options) {
      const { organizationId: scopeId, artifactId, signal, ...input } = options;
      organizationId = scopeId;
      try {
        const data = await client.actions
          ["artifactComments.listAcrossVersions"](
            { id: artifactId, ...input },
            { signal },
          );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async createArtifactComment(options) {
      organizationId = options.organizationId;
      try {
        if (!options.idempotencyKey) {
          throw new ApiTransportError("protocol");
        }
        const data = await client.actions["artifactComments.create"](
          { id: options.versionId, ...options.input },
          {
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async updateArtifactComment(options) {
      organizationId = options.organizationId;
      try {
        if (!options.idempotencyKey || !options.ifMatch) {
          throw new ApiTransportError("protocol");
        }
        const data = await client.actions["artifactComments.update"](
          { id: options.id, ...options.input },
          {
            idempotencyKey: options.idempotencyKey,
            ifMatch: options.ifMatch,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async updateArtifact(options) {
      organizationId = options.organizationId;
      try {
        if (!options.idempotencyKey || !options.ifMatch) {
          throw new ApiTransportError("protocol");
        }
        const data = await client.actions["artifacts.update"](
          { id: options.id, ...options.input },
          {
            idempotencyKey: options.idempotencyKey,
            ifMatch: options.ifMatch,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async openArtifactDraft(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["drafts.open"](
          { id: options.artifactId },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getDraft(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["drafts.get"](
          { id: options.draftId },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async publishDraft(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["draftPublications.create"](
          { id: options.draftId, ...options.input },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getDraftPublication(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["draftPublications.get"](
          { id: options.draftId, checkpointId: options.checkpointId },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listDraftSuggestions(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["draftSuggestions.list"](
          {
            id: options.draftId,
            ...(options.state ? { state: options.state } : {}),
            ...(options.limit ? { limit: options.limit } : {}),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async acceptDraftSuggestion(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["draftSuggestions.accept"](
          { id: options.draftId, suggestionId: options.suggestionId },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async rejectDraftSuggestion(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["draftSuggestions.reject"](
          { id: options.draftId, suggestionId: options.suggestionId },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    collaborationSocketUrl(org) {
      const url = new URL(
        `${baseUrl.replace(/\/$/, "")}/v1/collaboration`,
        globalThis.location.origin,
      );
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      url.searchParams.set("organizationId", org);
      return url.href;
    },

    async createConversation(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["conversations.create"](
          options.input,
          { idempotencyKey: options.idempotencyKey, signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async createMessage(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["messages.create"](
          { id: options.conversationId, ...options.input },
          { idempotencyKey: options.idempotencyKey, signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listMentionCandidates(options) {
      organizationId = options.organizationId;
      try {
        const query = {
          id: options.source.id,
          ...(options.query === undefined || options.query === ""
            ? {}
            : { query: options.query }),
          ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
          ...(options.limit === undefined ? {} : { limit: options.limit }),
        };
        const data = options.source.kind === "conversation"
          ? await client.actions["conversations.mentionCandidates"](query, {
            signal: options.signal,
          })
          : await client.actions["artifactComments.mentionCandidates"](query, {
            signal: options.signal,
          });
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listConversationAccess(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["conversationAccess.list"](
          {
            id: options.conversationId,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listConversationSharers(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["conversationAccess.sharers"](
          { id: options.conversationId },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listArtifactAccess(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["artifactAccess.list"](
          {
            id: options.artifactId,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listArtifactSharers(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["artifactAccess.sharers"](
          { id: options.artifactId },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async grantArtifactAccess(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["artifactAccess.grant"](
          {
            id: options.artifactId,
            principalId: options.principalId,
            level: options.level,
          },
          {
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async revokeArtifactAccess(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["artifactAccess.revoke"](
          { id: options.artifactId, principalId: options.principalId },
          {
            ifMatch: versionEtag(options.version),
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async revokeConversationAccess(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["conversationAccess.revoke"](
          { id: options.conversationId, principalId: options.principalId },
          {
            ifMatch: versionEtag(options.version),
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getConversation(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["conversations.get"](
          { id: options.conversationId },
          { signal: options.signal },
        );
        if (data.id !== options.conversationId) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listMessages(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["messages.list"](
          {
            id: options.conversationId,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listConversationTurns(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["conversationTurns.list"](
          {
            id: options.conversationId,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async cancelConversationTurn(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["conversationTurns.cancel"](
          { id: options.turnId },
          {
            idempotencyKey: options.idempotencyKey,
            ifMatch: versionEtag(options.version),
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async retryConversationTurn(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["conversationTurns.retry"](
          { id: options.turnId },
          {
            idempotencyKey: options.idempotencyKey,
            ifMatch: versionEtag(options.version),
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listPlanRevisions(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["planRevisions.list"](
          {
            taskId: options.taskId,
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listApprovals(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["approvals.list"](
          {
            taskId: options.taskId,
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async decideApproval(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["approvals.decide"](
          { id: options.approvalId, ...options.input },
          { idempotencyKey: options.idempotencyKey, signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listConversationParticipants(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["conversationParticipants.list"](
          { id: options.conversationId },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listTaskModels(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["taskModels.list"](
          { id: options.taskId },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listCoordinationPlans(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["coordinationPlans.list"](
          {
            parentTaskId: options.parentTaskId,
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async cancelCoordinationPlan(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["coordinationPlans.cancel"](
          { id: options.planId },
          {
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listTaskRepositories(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["taskRepositories.list"](
          { id: options.taskId },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listApplicationRepositoryRoles(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["applicationRepositoryRoles.list"](
          { id: options.applicationId },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listQuestions(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["questions.list"](
          {
            taskId: options.taskId,
            ...(options.status === undefined ? {} : { status: options.status }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async answerQuestion(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["questions.answer"](
          { id: options.questionId, ...options.input },
          { idempotencyKey: options.idempotencyKey, signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listWorkflowDefinitionProposals(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["workflowDefinitionProposals.list"](
          {
            id: options.conversationId,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async decideWorkflowDefinitionProposal(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions[
          "workflowDefinitionProposalDecisions.create"
        ](
          { id: options.proposalId, decision: options.decision },
          {
            ifMatch: versionEtag(options.version),
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listTasks(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["tasks.list"](
          {
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
            ...(options.status === undefined ? {} : { status: options.status }),
            ...(options.repositoryId === undefined
              ? {}
              : { repositoryId: options.repositoryId }),
            ...(options.search === undefined ? {} : { search: options.search }),
            ...(options.view === undefined ? {} : { view: options.view }),
            ...(options.creator === undefined
              ? {}
              : { creator: options.creator }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getTask(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["tasks.get"]({ id: options.id }, {
          signal: options.signal,
        });
        if (data.id !== options.id) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listNotifications(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["notifications.list"](
          {
            filter: options.filter,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async notificationCount(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["notifications.count"]({}, {
          signal: options.signal,
        });
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getNotification(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["notifications.get"](
          { id: options.id },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async resolveNotificationTarget(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["notifications.resolveTarget"](
          { id: options.id },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async setNotificationRead(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["notifications.setRead"](
          {
            id: options.id,
            read: options.read,
            expectedCasVersion: options.expectedCasVersion,
          },
          {
            signal: options.signal,
            ...(options.idempotencyKey === undefined
              ? {}
              : { idempotencyKey: options.idempotencyKey }),
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async markAllNotificationsRead(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["notifications.markAllRead"](
          { readBefore: options.readBefore },
          {
            signal: options.signal,
            ...(options.idempotencyKey === undefined
              ? {}
              : { idempotencyKey: options.idempotencyKey }),
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async setNotificationsReadMany(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["notifications.setReadMany"](
          { ids: [...options.ids], read: options.read },
          {
            signal: options.signal,
            ...(options.idempotencyKey === undefined
              ? {}
              : { idempotencyKey: options.idempotencyKey }),
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async undoMarkAllNotificationsRead(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["notifications.undoMarkAllRead"](
          { batchId: options.batchId },
          {
            signal: options.signal,
            ...(options.idempotencyKey === undefined
              ? {}
              : { idempotencyKey: options.idempotencyKey }),
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listRuns(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["runs.list"](
          {
            id: options.taskId,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getRun(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["runs.get"](
          { id: options.runId },
          { signal: options.signal },
        );
        if (data.id !== options.runId) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listRouteContinuations(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["routeContinuations.list"](
          { id: options.runId },
          { signal: options.signal },
        );
        if (data.runId !== options.runId) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async admitRouteContinuation(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["routeContinuations.admit"](
          { id: options.runId, ...options.input },
          {
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        if (data.runId !== options.runId) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async readRunMedia(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["runs.media"](
          { id: options.runId },
          { signal: options.signal },
        );
        if (data.runId !== options.runId) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async readStepGiven(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["runSteps.given"](
          {
            id: options.runId,
            stepKey: options.stepKey,
            runStepId: options.runStepId,
          },
          { signal: options.signal },
        );
        if (data.stepKey !== options.stepKey) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getHandoffManifest(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["handoffManifests.get"](
          { id: options.manifestId },
          { signal: options.signal },
        );
        if (data.id !== options.manifestId) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async continueHandoff(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["handoffManifests.continue"](
          { id: options.manifestId, ...options.input },
          {
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        if (data.manifestId !== options.manifestId) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getRunControlCapabilities(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["runs.controlCapabilities"](
          { id: options.runId },
          { signal: options.signal },
        );
        if (data.runId !== options.runId) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listWorkflowPresets(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["workflowPresets.list"](
          options.repositoryId === undefined
            ? {}
            : { repositoryId: options.repositoryId },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async createRun(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["runs.create"](
          { id: options.taskId, ...options.input },
          { idempotencyKey: options.idempotencyKey, signal: options.signal },
        );
        // A preset run records the version the server materialized; a pinned
        // version run must come back with exactly the version it asked for.
        if (
          options.signal?.aborted || data.taskId !== options.taskId ||
          (options.input.workflowVersionId !== undefined &&
            data.workflowVersionId !== options.input.workflowVersionId) ||
          (options.input.presetId !== undefined &&
            data.workflowVersionId === null) ||
          data.repositoryProfileId !==
            (options.input.repositoryProfileId ?? null)
        ) {
          throw new ApiTransportError("protocol", 201);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listGroups(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["groups.list"]({}, {
          signal: options.signal,
        });
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listRunRequests(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["runRequests.list"](
          { id: options.runId },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listMyRunRequests(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["runRequests.mine"](
          { id: options.runId },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async restartRunStep(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["runSteps.takeOver"](
          {
            id: options.runId,
            stepKey: options.stepKey,
            mode: "restart",
            ...(options.note === undefined ? {} : { note: options.note }),
          },
          {
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async retryRunStep(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["runs.retry"](
          { id: options.runId, fromStepId: options.stepId },
          {
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        if (data.id !== options.runId) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async controlRun(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["runs.control"](
          { id: options.runId, ...options.input },
          {
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        if (data.id !== options.runId) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listRunActivity(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["runActivity.list"](
          {
            id: options.runId,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listRunSteps(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["runSteps.list"](
          {
            id: options.runId,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listRunChecks(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["checks.list"](
          {
            id: options.runId,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listRunReviews(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["runReviews.list"](
          {
            id: options.runId,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listReviewFindings(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["reviewFindings.list"](
          {
            id: options.reviewCycleId,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getRunDelivery(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["runDelivery.get"](
          { id: options.runId },
          { signal: options.signal },
        );
        if (data.runId !== options.runId) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listRunDeliveryDecisions(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["runDeliveryDecisions.list"](
          {
            id: options.runId,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listPullRequests(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["pullRequests.list"](
          {
            taskId: options.taskId,
            ...(options.runId === undefined ? {} : { runId: options.runId }),
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listMergeAttempts(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["mergeAttempts.list"](
          {
            pullRequestId: options.pullRequestId,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listMergeEntries(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["mergeEntries.list"](
          {
            pullRequestId: options.pullRequestId,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async createMergeEntry(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["mergeEntries.create"](
          options.input,
          { idempotencyKey: options.idempotencyKey, signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async mergePullRequest(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["pullRequests.merge"](
          {
            id: options.pullRequestId,
            expectedHeadSha: options.expectedHeadSha,
            expectedBaseSha: options.expectedBaseSha,
            runId: options.runId,
            policyDigest: options.policyDigest,
            reviewCycleId: options.reviewCycleId,
            checkRunIds: [...options.checkRunIds],
            mergeMethod: options.mergeMethod,
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listDeployments(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["deployments.list"](
          {
            runId: options.runId,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async rollbackDeployment(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["deployments.rollback"](
          { id: options.deploymentId, reason: options.reason },
          { idempotencyKey: options.idempotencyKey, signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async allowMoreRepairTries(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["runRepairAllowances.create"](
          { id: options.runId, tries: options.tries },
          { idempotencyKey: options.idempotencyKey, signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async reconcileMergeAttempts(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["mergeAttempts.reconcile"](
          { pullRequestId: options.pullRequestId },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async sync(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["sync.snapshot"](
          {
            scopeType: options.scopeType,
            scopeId: options.scopeId,
            ...(options.after === undefined ? {} : { after: options.after }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async createTask(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["tasks.create"](
          options.input,
          { idempotencyKey: options.idempotencyKey, signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async updateTask(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["tasks.update"](
          { id: options.id, ...options.input },
          {
            idempotencyKey: options.idempotencyKey,
            ifMatch: versionEtag(options.version),
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listApplications(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["applications.list"](
          options.cursor === undefined && options.limit === undefined ? {} : {
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getApplication(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["applications.get"](
          { id: options.id },
          { signal: options.signal },
        );
        if (data.id !== options.id) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getWorkflow(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["workflows.get"](
          { id: options.id },
          { signal: options.signal },
        );
        if (data.id !== options.id) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listWorkflows(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["workflows.list"](
          options.cursor === undefined && options.limit === undefined ? {} : {
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async searchReferences(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["references.search"](
          {
            ...(options.query === undefined ? {} : { query: options.query }),
            ...(options.kind === undefined ? {} : { kind: options.kind }),
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },
    async resolveReferences(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["references.resolve"](
          { urls: [...options.urls] },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },
    async listTaskReferences(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["taskReferences.list"](
          { id: options.taskId },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },
    async listSkills(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["skills.list"](
          {
            ...(options.scope === undefined ? {} : { scope: options.scope }),
            ...(options.q === undefined ? {} : { q: options.q }),
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getSkill(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["skills.get"](
          { id: options.id },
          { signal: options.signal },
        );
        if (data.id !== options.id) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listSkillVersions(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["skillVersions.list"](
          {
            id: options.skillId,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async readSkillFile(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["skillFiles.get"](
          { id: options.versionId, path: options.path },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listSkillUsedBy(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["skills.usedBy"](
          {
            id: options.skillId,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listSkillUseGrants(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["skills.useGrants.list"](
          {
            id: options.skillId,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getSkillSource(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["skillSources.get"](
          { id: options.id },
          { signal: options.signal },
        );
        if (data.id !== options.id) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listWorkflowVersions(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["workflowVersions.list"](
          {
            id: options.workflowId,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listWorkflowDraftRevisions(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["workflowDraftRevisions.list"](
          {
            id: options.workflowId,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getWorkflowStartAddress(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["workflowStartAddresses.get"](
          {
            id: options.workflowId,
            startId: options.startId,
            key: options.key,
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async undoWorkflowDraft(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["workflowDraftUndos.create"](
          { id: options.workflowId, versionId: options.versionId },
          {
            ifMatch: versionEtag(options.version),
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listWorkflowVersionSkills(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["workflowVersions.skills"](
          { id: options.workflowId, versionId: options.versionId },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listSeatMemory(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["seatMemory.list"](
          {
            id: options.workflowId,
            seat: options.seat,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async retireSeatMemory(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["seatMemory.retire"](
          {
            id: options.workflowId,
            seat: options.seat,
            entryId: options.entryId,
          },
          {
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async activateWorkflowVersion(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["workflowActivations.create"](
          { id: options.id, versionId: options.versionId },
          {
            ifMatch: versionEtag(options.version),
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        if (data.id !== options.id) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async updateWorkflow(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["workflows.update"](
          { id: options.id, ...options.input },
          {
            ifMatch: versionEtag(options.version),
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        if (data.id !== options.id) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getAgent(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["agents.get"](
          { id: options.id },
          { signal: options.signal },
        );
        if (data.id !== options.id) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async createAgentVersion(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["agentVersions.create"](
          { id: options.agentId, ...options.input },
          {
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getSkillVersion(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["skillVersions.get"](
          { id: options.id },
          { signal: options.signal },
        );
        if (data.id !== options.id) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async activateAgentVersion(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["agents.activateVersion"](
          { id: options.id, versionId: options.versionId },
          {
            ifMatch: versionEtag(options.version),
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        if (data.id !== options.id) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async updateAgent(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["agents.update"](
          { id: options.id, ...options.input },
          {
            ifMatch: versionEtag(options.version),
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        if (data.id !== options.id) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async createWorkflow(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["workflows.create"](options.input, {
          idempotencyKey: options.idempotencyKey,
          signal: options.signal,
        });
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async createWorkflowListing(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["workflowListings.create"](
          { id: options.workflowId, ...options.input },
          {
            ifMatch: versionEtag(options.version),
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async createWorkflowVersion(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["workflowVersions.create"](
          { id: options.workflowId, ...options.input },
          {
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async publishWorkflowVersion(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["workflowVersions.publish"](
          {
            id: options.workflowId,
            versionId: options.versionId,
            expectedDigest: options.expectedDigest,
          },
          {
            ifMatch: versionEtag(options.version),
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async updateSkill(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["skills.update"](
          { id: options.id, ...options.input },
          {
            ifMatch: versionEtag(options.version),
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        if (data.id !== options.id) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listSkillSources(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["skillSources.list"](
          { cursor: options.cursor, limit: options.limit },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async createSkillSource(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["skillSources.create"](
          options.input,
          { idempotencyKey: options.idempotencyKey, signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async importSkill(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["skills.import"](
          options.input,
          { idempotencyKey: options.idempotencyKey, signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getSkillImport(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["skillImports.get"](
          { id: options.id },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async checkSkillSource(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["skills.sourceUpdate"](
          { id: options.id },
          { idempotencyKey: options.idempotencyKey, signal: options.signal },
        );
        if (data.skillId !== options.id) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async takeSkillSourceUpdate(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["skills.takeSourceUpdate"](
          { id: options.id, revision: options.revision },
          {
            ifMatch: versionEtag(options.version),
            idempotencyKey: options.idempotencyKey,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async setSkillActiveVersion(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["skills.setActiveVersion"](
          { id: options.id, versionId: options.versionId },
          {
            ifMatch: versionEtag(options.version),
            idempotencyKey: options.idempotencyKey,
          },
        );
        if (data.id !== options.id) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async createSkill(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["skills.create"](
          options.input,
          { idempotencyKey: options.idempotencyKey, signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async openSkillDraft(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["skillDrafts.open"](
          { id: options.id },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getSkillDraft(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["skillDrafts.get"](
          { id: options.id },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getSkillDraftFile(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["skillDraftFiles.get"](
          { id: options.id, fileId: options.fileId },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async updateSkillDraft(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["skillDrafts.update"](
          { id: options.id, ...options.input },
          {
            ifMatch: versionEtag(options.version),
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async saveSkillDraftFile(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["skillDraftFiles.save"](
          { id: options.id, ...options.input },
          {
            ifMatch: versionEtag(options.version),
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async renameSkillDraftFile(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["skillDraftFiles.rename"](
          { id: options.id, path: options.path, newPath: options.newPath },
          {
            ifMatch: versionEtag(options.version),
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async deleteSkillDraftFile(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["skillDraftFiles.delete"](
          { id: options.id, fileId: options.fileId },
          {
            ifMatch: versionEtag(options.version),
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async discardSkillDraft(options) {
      organizationId = options.organizationId;
      try {
        await client.actions["skillDrafts.discard"](
          { id: options.id },
          {
            ifMatch: versionEtag(options.version),
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data: undefined };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async checkSkillDraft(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["skillDrafts.check"](
          { id: options.id },
          { idempotencyKey: options.idempotencyKey, signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async publishSkillDraft(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["skillDrafts.publish"](
          { id: options.id },
          {
            ifMatch: versionEtag(options.version),
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async copySkill(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["skills.copy"](
          { id: options.id, name: options.name, scope: options.scope },
          {
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async deleteSkillUseGrant(options) {
      organizationId = options.organizationId;
      try {
        await client.actions["skills.useGrants.delete"](
          { id: options.skillId, grantId: options.id },
          {
            ifMatch: versionEtag(options.version),
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data: undefined };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async updateWorkflowVersion(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["workflowVersions.update"](
          {
            id: options.workflowId,
            versionId: options.versionId,
            ...options.input,
          },
          {
            ifMatch: versionEtag(options.version),
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listWorkflowEditProposals(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["workflowEditProposals.list"](
          {
            id: options.workflowId,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getWorkflowEditProposal(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["workflowEditProposals.get"](
          { id: options.proposalId },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async decideWorkflowEditProposal(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions
          ["workflowEditProposalDecisions.create"](
            { id: options.proposalId, decision: options.decision },
            {
              ifMatch: versionEtag(options.version),
              idempotencyKey: options.idempotencyKey,
              signal: options.signal,
            },
          );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async validateWorkflow(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["workflows.validate"](options.input, {
          idempotencyKey: options.idempotencyKey,
          signal: options.signal,
        });
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async testRunWorkflow(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["workflowTestRuns.create"](
          options.input,
          {
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listAgentVersions(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["agentVersions.list"](
          {
            id: options.agentId,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listMemories(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["memories.list"](
          options.cursor === undefined && options.limit === undefined ? {} : {
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getMemory(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["memories.get"](
          { id: options.id },
          { signal: options.signal },
        );
        if (data.id !== options.id) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listMemoryRevisions(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["memoryRevisions.list"](
          {
            id: options.id,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listEvaluationBatches(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["evaluationBatches.list"](
          {
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getEvaluationBatch(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["evaluationBatches.get"](
          { id: options.id },
          { signal: options.signal },
        );
        if (data.id !== options.id) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listEvaluationDatasets(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["evaluationDatasets.list"](
          {
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listEvaluationDefinitions(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["evaluationDefinitions.list"](
          {
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async createEvaluationBatch(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["evaluationBatches.create"](
          options.input,
          { idempotencyKey: options.idempotencyKey, signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async runEvaluationBatch(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["evaluationBatches.run"](
          { id: options.id },
          { idempotencyKey: options.idempotencyKey, signal: options.signal },
        );
        if (data.id !== options.id) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async compareEvaluationBatches(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["evaluationBatches.compare"](
          { id: options.id, other: options.other },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async cancelEvaluationBatch(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["evaluationBatches.cancel"](
          { id: options.id },
          {
            ifMatch: versionEtag(options.version),
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        if (data.id !== options.id) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listEvaluationResults(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["evaluationBatchResults.list"](
          {
            id: options.id,
            ...(options.state === undefined ? {} : { state: options.state }),
            ...(options.required === undefined
              ? {}
              : { required: options.required }),
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listEvaluationAttempts(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["evaluationAttempts.list"](
          {
            id: options.id,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async updateMemory(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["memories.update"](
          { id: options.id, status: options.status },
          {
            ifMatch: versionEtag(options.version),
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        if (data.id !== options.id) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async createMemoryRevision(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["memoryRevisions.create"](
          { id: options.id, ...options.input },
          {
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        if (data.memoryId !== options.id) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listAgents(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["agents.list"](
          options.cursor === undefined && options.limit === undefined ? {} : {
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async createApplication(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["applications.create"](
          options.input,
          { idempotencyKey: options.idempotencyKey, signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async updateApplication(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["applications.update"](
          { id: options.id, ...options.input },
          {
            ifMatch: options.ifMatch,
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        if (data.id !== options.id) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listRepositories(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["repositories.list"](
          options.cursor === undefined && options.limit === undefined ? {} : {
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listRepositoryBranches(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["repositories.listBranches"](
          {
            id: options.repositoryId,
            ...(options.query === undefined ? {} : { query: options.query }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getRepository(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["repositories.get"](
          { id: options.id },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async createRepository(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["repositories.create"](
          options.input,
          { idempotencyKey: options.idempotencyKey, signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async updateRepository(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["repositories.update"](
          { id: options.id, ...options.input },
          {
            ifMatch: options.ifMatch,
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },
    async startRepositoryOnboarding(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["repositories.onboard"](
          {
            id: options.repositoryId,
            ...(options.branch === undefined ? {} : { branch: options.branch }),
          },
          { idempotencyKey: options.idempotencyKey, signal: options.signal },
        );
        if (data.repositoryId !== options.repositoryId) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getRepositoryOnboarding(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["repositoryOnboardings.get"](
          { id: options.id },
          { signal: options.signal },
        );
        if (data.id !== options.id) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getRepositoryProfileObservation(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["repositoryObservations.get"](
          { id: options.id },
          { signal: options.signal },
        );
        const payload = RepositoryProfileObservationPayloadSchema.safeParse(
          data.payload,
        );
        if (
          data.id !== options.id || !payload.success ||
          payload.data.organizationId !== options.organizationId ||
          payload.data.repositoryId !== data.repositoryId ||
          payload.data.profileId !== data.profileId ||
          payload.data.profileRevision !== data.profileRevision ||
          payload.data.profileDigest !== data.profileDigest ||
          payload.data.source.baseSha !== data.baseSha
        ) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data: { ...data, payload: payload.data } };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listRepositoryRoles(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["projects.roles.list"](
          {
            applicationId: options.applicationId,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async createRepositoryRole(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["projects.roles.create"](
          options.input,
          { idempotencyKey: options.idempotencyKey, signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async updateRepositoryRole(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["projects.roles.update"](
          {
            applicationId: options.applicationId,
            roleId: options.roleId,
            ...options.input,
          },
          {
            ifMatch: versionEtag(options.input.expectedVersion),
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async resolveRepositoryRole(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["projects.roles.resolve"](
          { applicationId: options.applicationId, ...options.input },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getRepositoryCheckHosts(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["repositoryCheckHosts.get"](
          { id: options.repositoryId },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async putRepositoryCheckHosts(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["repositoryCheckHosts.put"](
          { id: options.repositoryId, hosts: [...options.hosts] },
          {
            ifMatch: `"${options.version}"`,
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listRepositoryProfiles(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["repositoryProfiles.list"](
          {
            id: options.repositoryId,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getOrganizationRepositoryRules(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["repositoryRules.get"](
          { id: options.organizationId },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async previewOrganizationRepositoryRules(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions[
          "repositoryRulePreviews.createForOrganization"
        ](
          {
            id: options.organizationId,
            expectedRevision: options.expectedRevision,
            entries: options.entries,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getRepositoryEffectiveRules(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["repositoryRules.getEffective"](
          { id: options.repositoryId },
          { signal: options.signal },
        );
        if (data.repositoryId !== options.repositoryId) {
          throw new ApiTransportError("protocol", 200);
        }
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async publishOrganizationRepositoryRules(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["repositoryRuleVersions.create"](
          {
            id: options.organizationId,
            expectedRevision: options.expectedRevision,
            entries: options.entries,
          },
          { idempotencyKey: options.idempotencyKey, signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async listOrganizationRepositoryRuleVersions(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["repositoryRuleVersions.list"](
          {
            id: options.organizationId,
            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getRepositoryPreviewCommand(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["repositoryPreviewCommand.get"](
          { id: options.repositoryId },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async putRepositoryPreviewCommand(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["repositoryPreviewCommand.put"](
          {
            id: options.repositoryId,
            command: options.command,
            port: options.port,
          },
          {
            ifMatch: `"${options.version}"`,
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getTaskPreview(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["taskPreview.get"](
          { id: options.taskId },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async startTaskPreview(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["taskPreview.start"](
          { id: options.taskId },
          { idempotencyKey: options.idempotencyKey, signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async stopTaskPreview(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["taskPreview.stop"](
          { id: options.taskId },
          { idempotencyKey: options.idempotencyKey, signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async getTaskSimulator(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["taskSimulator.get"](
          { id: options.taskId },
          { signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async startTaskSimulator(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["taskSimulator.start"](
          { id: options.taskId },
          { idempotencyKey: options.idempotencyKey, signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async stopTaskSimulator(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["taskSimulator.stop"](
          { id: options.taskId },
          { idempotencyKey: options.idempotencyKey, signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async sendTaskSimulatorInput(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["taskSimulator.input"](
          { id: options.taskId, ...options.input },
          { idempotencyKey: options.idempotencyKey, signal: options.signal },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },

    async createRepositoryProfile(options) {
      organizationId = options.organizationId;
      try {
        const data = await client.actions["repositoryProfiles.create"](
          { id: options.repositoryId, ...options.input },
          {
            ifMatch: options.ifMatch,
            idempotencyKey: options.idempotencyKey,
            signal: options.signal,
          },
        );
        return { ok: true, data };
      } catch (error) {
        return failed(error);
      } finally {
        organizationId = undefined;
      }
    },
  };
}
