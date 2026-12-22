import { test } from "node:test";
import { readFile } from "node:fs/promises";
import "../helpers/private-local-storage.ts";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import type {
  BakeryApiClient,
  OrganizationAccess,
  OrganizationAccessPage,
} from "../../apps/web/src/api/client.ts";
import {
  QueryClient,
  QueryScopeController,
} from "../../apps/web/src/app/query-scope.ts";
import {
  clear,
  handleForbidden,
  ORGANIZATION_PREFERENCE_KEY,
  remember,
  resolve,
  restore,
} from "../../apps/web/src/app/organization-selection.ts";

function recordingStorage() {
  const entries = new Map<string, string>();
  return {
    entries,
    setItem(key: string, value: string) {
      entries.set(key, value);
    },
    getItem(key: string): string | null {
      return entries.get(key) ?? null;
    },
  };
}

function membershipOf(id: string): OrganizationAccess {
  return {
    id,
    name: `Organization ${id}`,
    slug: id,
    logo: null,
    metadata: null,
    defaultLocale: null,
    createdAt: "2024-01-01T00:00:00Z",
    updatedAt: "2024-01-01T00:00:00Z",
    version: 1,
    role: "admin",
  };
}

function rejecting(): Promise<never> {
  return Promise.reject(new Error("not stubbed for this test"));
}

/** A fake facade whose `listOrganizations` walks the given cursor pages. */
function fakeApi(
  pages: readonly (readonly OrganizationAccess[])[],
): BakeryApiClient {
  return {
    readiness: rejecting,
    identity: rejecting,
    installationStatus: rejecting,
    installationPublicAddress: rejecting,
    taskTargets: { read: rejecting, save: rejecting },
    listTaskReferences: rejecting,
    listOrganizations(cursor) {
      const index = cursor === undefined ? 0 : Number(cursor);
      const items = pages[index] ?? [];
      const nextCursor = index + 1 < pages.length ? String(index + 1) : null;
      const page: OrganizationAccessPage = { items: [...items], nextCursor };
      return Promise.resolve({ ok: true, data: page });
    },
    files: {
      roots: rejecting,
      entries: rejecting,
      versions: rejecting,
      uses: rejecting,
      atVersion: rejecting,
      library: rejecting,
      search: rejecting,
      content: rejecting,
      probe: rejecting,
      mediaUrl: () => "",
      thumbnailUrl: () => "",
      facts: rejecting,
      uploadLimits: rejecting,
      startUpload: rejecting,
      uploadPart: rejecting,
      createArtifact: rejecting,
      publishUpload: rejecting,
      completeUpload: rejecting,
      save: rejecting,
    },
    invitations: {
      preview: rejecting,
      recipientGet: rejecting,
      recipientAccept: rejecting,
      recipientReject: rejecting,
    },
    mySlackLink: { get: rejecting, start: rejecting, unlink: rejecting },
    browserSessions: {
      list: rejecting,
      revoke: rejecting,
      revokeOthers: rejecting,
    },
    connectedClients: { list: rejecting, revoke: rejecting },
    access: {} as BakeryApiClient["access"],
    profile: { get: rejecting, update: rejecting },
    userPreferences: { get: rejecting, update: rejecting },
    plugins: {
      packages: rejecting,
      versions: rejecting,
      installs: rejecting,
      pages: rejecting,
      page: rejecting,
      install: rejecting,
      update: rejecting,
      savedData: rejecting,
      author: rejecting,
      authoringRun: rejecting,
    },
    previews: {
      availability: rejecting,
      list: rejecting,
      access: rejecting,
      stop: rejecting,
    },
    batches: {
      list: rejecting,
      startable: rejecting,
      get: rejecting,
      create: rejecting,
      control: rejecting,
      stop: rejecting,
    },
    tickets: {
      get: rejecting,
      check: rejecting,
      request: rejecting,
      cancelRequest: rejecting,
      list: rejecting,
      sources: rejecting,
      createSource: rejecting,
      updateSource: rejecting,
      source: rejecting,
      preview: rejecting,
      lookupPerson: rejecting,
      sync: rejecting,
      links: rejecting,
      requests: rejecting,
      labels: rejecting,
      resyncNote: rejecting,
      routingRules: rejecting,
      replaceRoutingRules: rejecting,
    },
    workers: {
      list: rejecting,
      get: rejecting,
      enroll: rejecting,
      repairEnrollment: rejecting,
      update: rejecting,
      revoke: rejecting,
    },
    machines: { dispatchBlockers: rejecting, models: rejecting },
    workerLinkRequests: {
      find: rejecting,
      approve: rejecting,
      decline: rejecting,
    },
    workerEnrollments: {
      list: rejecting,
      get: rejecting,
      cancel: rejecting,
      replace: rejecting,
    },
    workerAgents: {
      list: rejecting,
      setEnabled: rejecting,
      setAutoUpdate: rejecting,
    },
    workerComponents: { list: rejecting },
    workerMaintenance: {
      refreshInventory: rejecting,
      get: rejecting,
      changeSoftware: rejecting,
      list: rejecting,
      cancel: rejecting,
    },
    workerAttempts: { list: rejecting },
    modelProviderAccounts: { list: rejecting },
    providerRoutes: {
      list: rejecting,
      health: rejecting,
      create: rejecting,
      update: rejecting,
    },
    workerProviderBindings: {
      list: rejecting,
      create: rejecting,
      listAll: rejecting,
      listSignIns: rejecting,
      chooseAccount: rejecting,
      check: rejecting,
      signOut: rejecting,
      disable: rejecting,
      enable: rejecting,
    },
    workerProviderAuth: {
      create: rejecting,
      get: rejecting,
      cancel: rejecting,
    },
    organizations: {
      get: rejecting,
      effectiveAccess: rejecting,
      update: rejecting,
    },
    installationCapabilities: { get: rejecting },
    telemetryDestinations: {
      list: rejecting,
      get: rejecting,
      create: rejecting,
      update: rejecting,
      remove: rejecting,
      test: rejecting,
    },
    alertRules: { list: rejecting, update: rejecting },
    alertChannels: {
      list: rejecting,
      create: rejecting,
      update: rejecting,
      remove: rejecting,
      test: rejecting,
      rotateSecret: rejecting,
    },
    sandboxProviders: {
      list: rejecting,
      create: rejecting,
      update: rejecting,
      test: rejecting,
    },
    alerts: { list: rejecting },
    installationRestore: { get: rejecting, step: rejecting },
    backups: {
      status: rejecting,
      list: rejecting,
      drills: rejecting,
      start: rejecting,
      schedule: rejecting,
      pointInTime: rejecting,
      offsite: rejecting,
      issueRunnerCredential: rejecting,
      putSchedule: rejecting,
      putOffsite: rejecting,
      putPointInTime: rejecting,
      verifyOffsite: rejecting,
    },
    installationUpdates: {
      status: rejecting,
      list: rejecting,
      dismiss: rejecting,
    },
    installationUncertainActions: { get: rejecting },
    installationSettings: { get: rejecting, update: rejecting },
    agentDefaults: { get: rejecting, listOptions: rejecting, put: rejecting },
    storageSettings: { get: rejecting, put: rejecting },
    usage: { list: rejecting },
    metrics: { get: rejecting, sources: rejecting },
    integrationClientCredentials: { get: rejecting, put: rejecting },
    integrationAppRegistrations: {
      get: rejecting,
      begin: rejecting,
      put: rejecting,
    },
    skillStorage: { get: rejecting, put: rejecting, verify: rejecting },
    integrationConnections: {
      create: rejecting,
      get: rejecting,
      list: rejecting,
      update: rejecting,
      check: rejecting,
      remove: rejecting,
    },
    integrationResources: { list: rejecting, update: rejecting },
    integrationAuthAttempts: { create: rejecting },
    scimConnection: {
      get: rejecting,
      create: rejecting,
      rotate: rejecting,
      revoke: rejecting,
    },
    auditEvents: { list: rejecting, export: rejecting },
    auditRetention: { get: rejecting, update: rejecting },
    installationAuditEvents: { list: rejecting },
    organizationRoles: {
      list: rejecting,
      create: rejecting,
      update: rejecting,
      delete: rejecting,
      assign: rejecting,
      unassign: rejecting,
    },
    principals: { list: rejecting },
    auth: {
      signInEmail: rejecting,
      signUpEmail: rejecting,
      signOut: rejecting,
      twoFactor: {
        verifyTotp: rejecting,
        verifyBackupCode: rejecting,
        enable: rejecting,
        generateBackupCodes: rejecting,
        disable: rejecting,
      },
      changePassword: rejecting,
      reauthenticate: rejecting,
      passkey: {
        generateRegisterOptions: rejecting,
        generateAuthenticateOptions: rejecting,
        verifyAuthentication: rejecting,
        verifyRegistration: rejecting,
        listUserPasskeys: rejecting,
        updatePasskey: rejecting,
        deletePasskey: rejecting,
      },
    },
    output: {
      attempts: rejecting,
      list: rejecting,
      read: rejecting,
      socketUrl: () => {
        throw new Error("not stubbed for this test");
      },
    },
    sessions: { list: rejecting, feed: rejecting, stream: rejecting },
    getArtifactStorage: rejecting,
    getArtifactPreviewAvailability: rejecting,
    createArtifactPreview: rejecting,
    revokeArtifactPreview: rejecting,
    listArtifactComments: rejecting,
    listArtifactCommentsAcrossVersions: rejecting,
    createArtifactComment: rejecting,
    updateArtifactComment: rejecting,
    updateArtifact: rejecting,
    openArtifactDraft: rejecting,
    getDraft: rejecting,
    publishDraft: rejecting,
    getDraftPublication: rejecting,
    listDraftSuggestions: rejecting,
    acceptDraftSuggestion: rejecting,
    rejectDraftSuggestion: rejecting,
    collaborationSocketUrl: () => "ws://127.0.0.1/v1/collaboration",
    createConversation: rejecting,
    spendSettings: { get: rejecting },
    searchReferences: rejecting,
    resolveReferences: rejecting,
    getTaskPreview: rejecting,
    startTaskPreview: rejecting,
    stopTaskPreview: rejecting,
    getTaskSimulator: rejecting,
    startTaskSimulator: rejecting,
    stopTaskSimulator: rejecting,
    sendTaskSimulatorInput: rejecting,
    createMessage: rejecting,
    listMessages: rejecting,
    listConversationTurns: rejecting,
    cancelConversationTurn: rejecting,
    retryConversationTurn: rejecting,
    listPlanRevisions: rejecting,
    listApprovals: rejecting,
    decideApproval: rejecting,
    listConversationParticipants: rejecting,
    listTaskModels: rejecting,
    listCoordinationPlans: rejecting,
    cancelCoordinationPlan: rejecting,
    listTaskRepositories: rejecting,
    listApplicationRepositoryRoles: rejecting,
    listQuestions: rejecting,
    answerQuestion: rejecting,
    listWorkflowDefinitionProposals: rejecting,
    decideWorkflowDefinitionProposal: rejecting,
    updateTask: rejecting,
    listArtifacts: rejecting,
    getArtifact: rejecting,
    listArtifactVersions: rejecting,
    getArtifactContent: rejecting,
    importArtifactVersion: rejecting,
    extractArtifactVersion: rejecting,
    readArtifactProbe: rejecting,
    listTasks: rejecting,
    getTask: rejecting,
    createTask: rejecting,
    // The notification reads and writes belong to the same client surface as
    // the other task calls; a fake that omits them stops type-checking the
    // moment the real client gains them.
    listNotifications: rejecting,
    notificationCount: rejecting,
    resolveNotificationTarget: rejecting,
    getNotification: rejecting,
    createSkill: rejecting,
    openSkillDraft: rejecting,
    getSkillDraft: rejecting,
    getSkillDraftFile: rejecting,
    updateSkillDraft: rejecting,
    saveSkillDraftFile: rejecting,
    renameSkillDraftFile: rejecting,
    deleteSkillDraftFile: rejecting,
    discardSkillDraft: rejecting,
    checkSkillDraft: rejecting,
    publishSkillDraft: rejecting,
    setNotificationRead: rejecting,
    markAllNotificationsRead: rejecting,
    setNotificationsReadMany: rejecting,
    undoMarkAllNotificationsRead: rejecting,
    createRun: rejecting,
    listRuns: rejecting,
    listGroups: rejecting,
    listRunRequests: rejecting,
    listMyRunRequests: rejecting,
    restartRunStep: rejecting,
    retryRunStep: rejecting,
    controlRun: rejecting,
    getRun: rejecting,
    getRunControlCapabilities: rejecting,
    listRouteContinuations: rejecting,
    admitRouteContinuation: rejecting,
    readStepGiven: rejecting,
    getHandoffManifest: rejecting,
    continueHandoff: rejecting,
    listRunSteps: rejecting,
    listRunActivity: rejecting,
    listRunChecks: rejecting,
    listRunReviews: rejecting,
    listReviewFindings: rejecting,
    getRunDelivery: rejecting,
    listRunDeliveryDecisions: rejecting,
    listPullRequests: rejecting,
    listMergeAttempts: rejecting,
    listDeployments: rejecting,
    rollbackDeployment: rejecting,
    allowMoreRepairTries: rejecting,
    listMergeEntries: rejecting,
    createMergeEntry: rejecting,
    mergePullRequest: rejecting,
    reconcileMergeAttempts: rejecting,
    sync: rejecting,
    listApplications: rejecting,
    createApplication: rejecting,
    getApplication: rejecting,
    updateApplication: rejecting,
    listRepositories: rejecting,
    getRepository: rejecting,
    createRepository: rejecting,
    updateRepository: rejecting,
    listRepositoryRoles: rejecting,
    createRepositoryRole: rejecting,
    updateRepositoryRole: rejecting,
    resolveRepositoryRole: rejecting,
    getOrganizationRepositoryRules: rejecting,
    getRepositoryEffectiveRules: rejecting,
    listOrganizationRepositoryRuleVersions: rejecting,
    previewOrganizationRepositoryRules: rejecting,
    publishOrganizationRepositoryRules: rejecting,
    listRepositoryProfiles: rejecting,
    listRepositoryBranches: rejecting,
    getRepositoryCheckHosts: rejecting,
    putRepositoryCheckHosts: rejecting,
    getRepositoryPreviewCommand: rejecting,
    putRepositoryPreviewCommand: rejecting,
    createRepositoryProfile: rejecting,
    startRepositoryOnboarding: rejecting,
    getRepositoryOnboarding: rejecting,
    getRepositoryProfileObservation: rejecting,
    listWorkflowPresets: rejecting,
    getWorkflow: rejecting,
    listSeatMemory: rejecting,
    retireSeatMemory: rejecting,
    listWorkflows: rejecting,
    listAgents: rejecting,
    listMemories: rejecting,
    getMemory: rejecting,
    listMemoryRevisions: rejecting,
    listMentionCandidates: rejecting,
    listConversationAccess: rejecting,
    listConversationSharers: rejecting,
    revokeConversationAccess: rejecting,
    listArtifactAccess: rejecting,
    listArtifactSharers: rejecting,
    grantArtifactAccess: rejecting,
    revokeArtifactAccess: rejecting,
    listEvaluationBatches: rejecting,
    getEvaluationBatch: rejecting,
    cancelEvaluationBatch: rejecting,
    compareEvaluationBatches: rejecting,
    listEvaluationDatasets: rejecting,
    listEvaluationDefinitions: rejecting,
    createEvaluationBatch: rejecting,
    runEvaluationBatch: rejecting,
    listEvaluationResults: rejecting,
    listEvaluationAttempts: rejecting,
    updateMemory: rejecting,
    createMemoryRevision: rejecting,
    listSkills: rejecting,
    getSkill: rejecting,
    listSkillVersions: rejecting,
    readSkillFile: rejecting,
    listSkillUsedBy: rejecting,
    listSkillUseGrants: rejecting,
    getSkillSource: rejecting,
    listSkillSources: rejecting,
    createSkillSource: rejecting,
    importSkill: rejecting,
    getSkillImport: rejecting,
    listWorkflowVersions: rejecting,
    listWorkflowDraftRevisions: rejecting,
    undoWorkflowDraft: rejecting,
    listWorkflowVersionSkills: rejecting,
    activateWorkflowVersion: rejecting,
    updateWorkflow: rejecting,
    listAgentVersions: rejecting,
    getAgent: rejecting,
    activateAgentVersion: rejecting,
    createAgentVersion: rejecting,
    getSkillVersion: rejecting,
    updateAgent: rejecting,
    createWorkflow: rejecting,
    createWorkflowListing: rejecting,
    createWorkflowVersion: rejecting,
    updateWorkflowVersion: rejecting,
    publishWorkflowVersion: rejecting,
    updateSkill: rejecting,
    copySkill: rejecting,
    checkSkillSource: rejecting,
    takeSkillSourceUpdate: rejecting,
    setSkillActiveVersion: rejecting,
    deleteSkillUseGrant: rejecting,
    validateWorkflow: rejecting,
    testRunWorkflow: rejecting,
    listWorkflowEditProposals: rejecting,
    getWorkflowEditProposal: rejecting,
    decideWorkflowEditProposal: rejecting,
    readRunMedia: rejecting,
  };
}

test("resolve selects a remembered id found on a later cursor page", async () => {
  const storage = recordingStorage();
  storage.entries.set(ORGANIZATION_PREFERENCE_KEY, "org-b");
  const queryScope = new QueryScopeController(new QueryClient());
  const api = fakeApi([[membershipOf("org-a")], [
    membershipOf("org-b"),
    membershipOf("org-c"),
  ]]);

  const outcome = await resolve(api, queryScope, storage);

  assertEquals(outcome, "selected");
  assertEquals(queryScope.getSnapshot().organizationId, "org-b");
});

test("resolve auto-selects and remembers a sole membership", async () => {
  const storage = recordingStorage();
  const queryScope = new QueryScopeController(new QueryClient());
  const api = fakeApi([[membershipOf("org-only")]]);

  const outcome = await resolve(api, queryScope, storage);

  assertEquals(outcome, "selected");
  assertEquals(queryScope.getSnapshot().organizationId, "org-only");
  assertEquals(
    storage.entries.get(ORGANIZATION_PREFERENCE_KEY),
    "org-only",
  );
});

test("resolve asks the principal to choose among multiple memberships", async () => {
  const storage = recordingStorage();
  const queryScope = new QueryScopeController(new QueryClient());
  const api = fakeApi([[membershipOf("org-a"), membershipOf("org-b")]]);

  const outcome = await resolve(api, queryScope, storage);

  assertEquals(outcome, "choose");
  assertEquals(queryScope.getSnapshot().organizationId, null);
});

test("resolve asks the principal to choose when the remembered id is not a live membership", async () => {
  const storage = recordingStorage();
  storage.entries.set(ORGANIZATION_PREFERENCE_KEY, "org-gone");
  const queryScope = new QueryScopeController(new QueryClient());
  const api = fakeApi([[membershipOf("org-a"), membershipOf("org-b")]]);

  const outcome = await resolve(api, queryScope, storage);

  assertEquals(outcome, "choose");
  assertEquals(queryScope.getSnapshot().organizationId, null);
});

test("resolve propagates a listOrganizations failure instead of choosing", async () => {
  const storage = recordingStorage();
  const queryScope = new QueryScopeController(new QueryClient());
  const api: BakeryApiClient = {
    ...fakeApi([]),
    listOrganizations() {
      return Promise.resolve({ ok: false, error: { kind: "network" } });
    },
  };

  const error = await assertRejects(() => resolve(api, queryScope, storage));

  assertEquals(error, { kind: "network" });
  assertEquals(queryScope.getSnapshot().organizationId, null);
});

test("resolve does not mutate scope after cancellation", async () => {
  const storage = recordingStorage();
  const queryScope = new QueryScopeController(new QueryClient());
  const controller = new AbortController();
  const api: BakeryApiClient = {
    ...fakeApi([]),
    listOrganizations(_cursor, signal) {
      const { promise, resolve: resolvePage } = Promise.withResolvers<{
        readonly ok: true;
        readonly data: OrganizationAccessPage;
      }>();
      signal?.addEventListener(
        "abort",
        () =>
          resolvePage({
            ok: true,
            data: { items: [membershipOf("org-only")], nextCursor: null },
          }),
        { once: true },
      );
      return promise;
    },
  };
  const resolving = resolve(
    api,
    queryScope,
    storage,
    controller.signal,
  );
  controller.abort();

  await assertRejects(() => resolving);
  assertEquals(queryScope.getSnapshot().organizationId, null);
});

test("handleForbidden forgets the remembered organization and clears the scoped identity", () => {
  const queryScope = new QueryScopeController(new QueryClient());
  try {
    remember("org-a");
    queryScope.setIdentity("org-a");

    handleForbidden(queryScope);

    assertEquals(
      globalThis.localStorage.getItem(ORGANIZATION_PREFERENCE_KEY),
      null,
    );
    assertEquals(queryScope.getSnapshot().organizationId, null);
  } finally {
    clear();
  }
});

for (const replacement of ["session", "tenant"] as const) {
  test(`resolve refuses a late membership after ${replacement} replacement`, async () => {
    const storage = recordingStorage();
    const queryScope = new QueryScopeController(new QueryClient());
    const pending = Promise.withResolvers<{
      readonly ok: true;
      readonly data: OrganizationAccessPage;
    }>();
    const api: BakeryApiClient = {
      ...fakeApi([]),
      listOrganizations: () => pending.promise,
    };
    const resolving = resolve(api, queryScope, storage);
    if (replacement === "session") queryScope.reset();
    else queryScope.setIdentity("org-replacement");
    const replacementScope = queryScope.getSnapshot();
    pending.resolve({
      ok: true,
      data: { items: [membershipOf("org-only")], nextCursor: null },
    });

    await assertRejects(
      () => resolving,
      Error,
      "ORGANIZATION_SELECTION_SUPERSEDED",
    );
    assertEquals(queryScope.getSnapshot(), replacementScope);
    assertEquals(storage.entries.size, 0);
  });
}

test("restore: multi-organization person is not sent to choose when quiet", async () => {
  const scope = new QueryScopeController(new QueryClient());
  const storage = recordingStorage();
  let chose = 0;
  const outcome = await restore(
    fakeApi([[membershipOf("a"), membershipOf("b")]]),
    scope,
    null,
    undefined,
    storage,
  );
  assertEquals(outcome, "choose");
  assertEquals(chose, 0);
  assertEquals(scope.getSnapshot().organizationId, null);
  await restore(
    fakeApi([[membershipOf("a"), membershipOf("b")]]),
    scope,
    () => {
      chose += 1;
    },
    undefined,
    storage,
  );
  assertEquals(chose, 1);
});

test("restore: sole membership is selected without a redirect", async () => {
  const scope = new QueryScopeController(new QueryClient());
  const storage = recordingStorage();
  let chose = 0;
  const outcome = await restore(
    fakeApi([[membershipOf("only")]]),
    scope,
    () => {
      chose += 1;
    },
    undefined,
    storage,
  );
  assertEquals(outcome, "selected");
  assertEquals(chose, 0);
  assertEquals(scope.getSnapshot().organizationId, "only");
});

test("restore: remembered organization wins over choosing", async () => {
  const scope = new QueryScopeController(new QueryClient());
  const storage = recordingStorage();
  storage.setItem(ORGANIZATION_PREFERENCE_KEY, "b");
  const outcome = await restore(
    fakeApi([[membershipOf("a"), membershipOf("b")]]),
    scope,
    null,
    undefined,
    storage,
  );
  assertEquals(outcome, "selected");
  assertEquals(scope.getSnapshot().organizationId, "b");
});

test("the app remembers an emailed link's organization before it renders or picks one", async () => {
  const main = await readFile(
    new URL("../../apps/web/src/main.tsx", import.meta.url),
    "utf8",
  );
  const call = main.indexOf(
    "\nrememberLinkedOrganization(globalThis.location.search);",
  );
  assert(call > 0, "main.tsx calls rememberLinkedOrganization at startup");
  assert(call < main.indexOf("createRoot("), "before the app renders");
});
