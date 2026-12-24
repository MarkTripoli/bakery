import type { z } from "zod";
import {
  type ActionAuthorityRunner,
  type ActionContext,
  validateEncodedSuccessResponse,
} from "@bakery/contracts/action-registry";
import { contractSchemas } from "@bakery/contracts/contracts";
import { DeliveryImplementedAction } from "@bakery/contracts/implemented-actions";
import {
  createNormalizedCommandMetadata,
  StandardError,
  unprocessable,
} from "@bakery/contracts/http";
import {
  authorize,
  effectivePermissions,
  permissionForAction,
} from "../auth/application/authorize.ts";
import type {
  AuthorizedActionContext,
  OrganizationActor,
} from "../auth/application/authority.ts";
import {
  type PgDatabase,
  type PgTransactionClient,
  withPgTransaction,
} from "../../platform/database.ts";
import {
  organizationId as toOrganizationId,
  principalId as toPrincipalId,
} from "@bakery/contracts/contracts";
import { resolveOrganizationActor } from "../auth/adapters/authority-postgres.ts";
import { readCompletedCommandReplay } from "../../platform/command-replay.ts";
import { boundRetryAfterSeconds } from "../../platform/retry-after.ts";
import { requireWorkTransaction } from "../work/work-transaction.ts";
import { readAppCredentials } from "../integrations/callbacks.ts";
import {
  authorityDeniedAtWrite,
  checkRunFactOf,
  forgetFailedToken,
  MAX_CHECK_PAGES,
  mintInstallationToken,
  mintReadToken,
} from "../integrations/fact-reads.ts";
import {
  DEFAULT_RATE_LIMIT_SECONDS,
  type GitHubPullRequest,
  GitHubReadFailure,
  isGitBranchName,
} from "../integrations/github-app.ts";
import {
  countLines,
  type DiffFile,
  MAX_LINE_COUNT_PAGES,
} from "../integrations/line-counter.ts";
import {
  observePullRequest,
  registerPullRequest,
  resolveRepositoryId,
} from "../integrations/pull-requests.ts";
import type { ReconcileDependencies } from "../integrations/reconcile.ts";
import type { OrganizationBlobStore } from "../catalog/storage-port.ts";
import { type RemoteFact, upsertFact } from "../integrations/remote-facts.ts";
import { storeLineCount } from "../integrations/line-count-store.ts";
import { PULL_REQUEST_MERGE_METHOD } from "./postgres.ts";
import { pinnedTargetBranchSql, targetBranchOf } from "./target-branch.ts";
import {
  runContinuedPullRequest,
  runPushedNamedBranch,
} from "./continued-pull-request.ts";
import {
  publishStills,
  readHeadStills,
  withStillsSection,
} from "./pr-evidence-publish.ts";
import { withVerificationTicksForHead } from "./continued-pull-request-body.ts";
import {
  mergeConflictSection,
  readRunMergeConflict,
  withMergeConflictSection,
} from "./merge-conflict-note.ts";
import {
  classifyReread,
  type PullRequestChange,
  pullRequestChanges,
  type PullRequestReread,
} from "./pull-request-reread.ts";

type RegistrationInput = z.output<
  typeof contractSchemas.PullRequestRegistrationCreate
>;
type OpenInput = z.output<typeof contractSchemas.PullRequestOpen>;
type RegistrationScope = Pick<RegistrationInput, "repositoryId" | "runId">;
type OpenOrRegister =
  | { kind: "open"; input: OpenInput }
  | { kind: "register"; input: RegistrationInput };

function registrationScopeOf(
  input: RegistrationInput | OpenInput,
): RegistrationScope {
  return {
    repositoryId: input.repositoryId,
    ...(input.runId === undefined ? {} : { runId: input.runId }),
  };
}

function parsedScope(
  action: string,
  input: unknown,
): RegistrationScope {
  return registrationScopeOf(
    action === DeliveryImplementedAction.PullRequestsOpen
      ? contractSchemas.PullRequestOpen.parse(input)
      : contractSchemas.PullRequestRegistrationCreate.parse(input),
  );
}
type PullRequestOutput = z.output<typeof contractSchemas.PullRequest>;

type RegistrationAuthority = {
  organizationId: string;
  taskId: string;
  repositoryId: string;
  runId: string | null;
  connectionId: string;
  installationId: string;
  installationExternalId: string;
  registrationId: string;
  resourceId: string;
  resourceExternalId: string;
  displayName: string;
  connectionStatus: string;
  installationStatus: string;
};

type PreparedRegistration = {
  authority: RegistrationAuthority;
  pullRequest: GitHubPullRequest;
  observedStartedAt: Date;
  checkFacts: RemoteFact[];
  lineCount: ReturnType<typeof countLines> | null;
};

type PreparedContext = ActionContext & {
  registration: PreparedRegistration;
};

function taskIdOf(context: ActionContext): string {
  const parsed = contractSchemas.IdPath.safeParse({ id: context.params.id });
  if (!parsed.success) throw new StandardError({ code: "MALFORMED_REQUEST" });
  return parsed.data.id;
}

function stateConflict(reason: string): StandardError {
  return new StandardError({ code: "STATE_CONFLICT", params: { reason } });
}

export async function connectionIdFor(
  transaction: PgTransactionClient,
  organizationId: string,
  repositoryId: string,
): Promise<string> {
  const result = await transaction.query<{ connection_id: string | null }>(
    `select integration_connection_id as connection_id
       from bakery.repositories
      where organization_id = $1 and id = $2 and archived_at is null`,
    [organizationId, repositoryId],
  );
  const connectionId = result.rows[0]?.connection_id;
  if (connectionId === undefined) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  if (connectionId === null) {
    throw stateConflict("repository_integration_unbound");
  }
  return connectionId;
}

export async function defaultBranchOf(
  transaction: PgTransactionClient,
  organizationId: string,
  repositoryId: string,
): Promise<string> {
  const result = await transaction.query<{ default_branch: string }>(
    `select default_branch from bakery.repositories
      where organization_id = $1 and id = $2 and archived_at is null`,
    [organizationId, repositoryId],
  );
  const branch = result.rows[0]?.default_branch;
  if (branch === undefined) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  return branch;
}

export async function readRegistrationAuthority(
  transaction: PgTransactionClient,
  organizationId: string,
  taskId: string,
  input: RegistrationScope,
  expectedConnectionId: string,
  lock: boolean,
): Promise<RegistrationAuthority> {
  const result = await transaction.query<{
    connection_id: string;
    installation_id: string;
    installation_external_id: string;
    registration_id: string;
    resource_id: string;
    resource_external_id: string;
    display_name: string;
    connection_status: string;
    installation_status: string;
  }>(
    `select repository.integration_connection_id as connection_id,
            connection.installation_id,
            installation.external_authorization_id as installation_external_id,
            installation.registration_id,
            resource.id as resource_id,
            resource.external_id as resource_external_id,
            resource.display_name,
            connection.status as connection_status,
            installation.status as installation_status
       from bakery.tasks as task
       join bakery.repositories as repository
         on repository.organization_id = task.organization_id
        and repository.id = $3
        and repository.application_id = task.application_id
        and repository.archived_at is null
       join bakery.integration_connections as connection
         on connection.organization_id = repository.organization_id
        and connection.id = repository.integration_connection_id
        and connection.archived_at is null
       join bakery.integration_installations as installation
         on installation.id = connection.installation_id
       join bakery.integration_resources as resource
         on resource.organization_id = repository.organization_id
        and resource.connection_id = connection.id
        and resource.kind = 'repository'
        and resource.archived_at is null
        and (resource.external_id = repository.provider_repo_id
          or resource.display_name = repository.provider_repo_id)
      where task.organization_id = $1 and task.id = $2
        and task.archived_at is null
        and repository.integration_connection_id = $4
        and (task.repository_id = repository.id or exists (
              select 1 from bakery.task_repositories as binding
               where binding.organization_id = task.organization_id
                 and binding.task_id = task.id
                 and binding.repository_id = repository.id))
        and resource.selected = true and resource.available = true
      ${lock ? "for update of task, repository" : ""}`,
    [organizationId, taskId, input.repositoryId, expectedConnectionId],
  );
  if (result.rows.length !== 1) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  const row = result.rows[0];
  if (row.connection_status !== "enabled") {
    throw stateConflict("integration_connection_not_enabled");
  }
  if (row.installation_status !== "enabled") {
    throw stateConflict("integration_installation_not_enabled");
  }
  const resolvedRepositoryId = await resolveRepositoryId(transaction, {
    organizationId,
    connectionId: row.connection_id,
    externalId: row.resource_external_id,
    displayName: row.display_name,
  });
  if (resolvedRepositoryId !== input.repositoryId) {
    throw stateConflict("repository_resource_mapping_changed");
  }
  if (input.runId !== undefined) {
    const run = await transaction.query<{ id: string }>(
      `select id from bakery.workflow_runs
        where organization_id = $1 and id = $2 and task_id = $3
          and application_id = (
            select application_id from bakery.tasks
             where organization_id = $1 and id = $3)
          and repository_id = $4
        ${lock ? "for update" : ""}`,
      [organizationId, input.runId, taskId, input.repositoryId],
    );
    if (run.rows[0] === undefined) {
      throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
    }
  }
  return {
    organizationId,
    taskId,
    repositoryId: input.repositoryId,
    runId: input.runId ?? null,
    connectionId: row.connection_id,
    installationId: row.installation_id,
    installationExternalId: row.installation_external_id,
    registrationId: row.registration_id,
    resourceId: row.resource_id,
    resourceExternalId: row.resource_external_id,
    displayName: row.display_name,
    connectionStatus: row.connection_status,
    installationStatus: row.installation_status,
  };
}

function sameAuthority(
  expected: RegistrationAuthority,
  current: RegistrationAuthority,
): boolean {
  return expected.organizationId === current.organizationId &&
    expected.taskId === current.taskId &&
    expected.repositoryId === current.repositoryId &&
    expected.runId === current.runId &&
    expected.connectionId === current.connectionId &&
    expected.installationId === current.installationId &&
    expected.installationExternalId === current.installationExternalId &&
    expected.registrationId === current.registrationId &&
    expected.resourceId === current.resourceId &&
    expected.resourceExternalId === current.resourceExternalId &&
    expected.displayName === current.displayName;
}

export function providerFailure(error: unknown): StandardError {
  if (error instanceof GitHubReadFailure) {
    if (error.kind === "rate_limited") {
      return new StandardError({
        code: "PROVIDER_QUOTA_EXCEEDED",
        params: {
          retryAfterSeconds: boundRetryAfterSeconds(
            error.retryAfterSeconds ?? DEFAULT_RATE_LIMIT_SECONDS,
          ),
        },
      });
    }
    if (error.kind === "timeout") {
      return new StandardError({ code: "DEPENDENCY_TIMEOUT" });
    }
  }
  return new StandardError({ code: "DEPENDENCY_UNAVAILABLE" });
}

export function tokenAuthorityOf(
  authority: RegistrationAuthority,
  generation: number,
  credentials: Awaited<ReturnType<typeof readAppCredentials>>,
) {
  return {
    connectionId: authority.connectionId,
    generation,
    connection: { status: authority.connectionStatus },
    installation: {
      status: authority.installationStatus,
      externalId: authority.installationExternalId,
      registrationId: authority.registrationId,
    },
    resource: { externalId: authority.resourceExternalId },
    credentials,
  };
}

const OPEN_PERMISSIONS = {
  metadata: "read",
  pull_requests: "write",
} as const;

function assertOpenable(open: OpenInput & { base: string }): void {
  if (!isGitBranchName(open.headBranch)) {
    throw unprocessable(["headBranch"], "branch_name_invalid");
  }
  if (!isGitBranchName(open.base)) {
    throw unprocessable(["baseBranch"], "branch_name_invalid");
  }
  if (open.title.trim() === "") {
    throw unprocessable(["title"], "pull_request_title_required");
  }
}

async function openOnProvider(
  dependencies: ReconcileDependencies,
  authority: RegistrationAuthority,
  generation: number,
  credentials: Awaited<ReturnType<typeof readAppCredentials>>,
  open: OpenInput & { base: string; draft?: boolean },
  signal: AbortSignal,
): Promise<{ number: number; adopted: boolean }> {
  assertOpenable(open);
  const token = await mintInstallationToken(
    dependencies,
    tokenAuthorityOf(authority, generation, credentials),
    OPEN_PERMISSIONS,
    signal,
  );
  if (token.kind === "refused") {
    throw stateConflict("provider_open_authority_missing");
  }
  const branch = {
    token: token.token,
    fullName: authority.displayName,
    head: open.headBranch,
    base: open.base,
  };
  try {
    const existing = await dependencies.github.findOpenPullRequest(
      branch,
      signal,
    );
    if (existing !== null) return { number: existing, adopted: true };
    const outcome = await dependencies.github.openPullRequest({
      ...branch,
      title: open.title,
      body: open.body ?? "",
      ...(open.draft === true ? { draft: true } : {}),
    }, signal);
    if (outcome.kind === "opened") {
      return { number: outcome.number, adopted: false };
    }
    if (outcome.kind === "unknown") {
      const settled = await dependencies.github.findOpenPullRequest(
        branch,
        signal,
      );
      if (settled !== null) return { number: settled, adopted: false };
      throw new StandardError({
        code: "DEPENDENCY_UNAVAILABLE",
        params: { reason: "pull_request_open_unknown" },
      });
    }
    const raced = await dependencies.github.findOpenPullRequest(
      branch,
      signal,
    );
    if (raced !== null) return { number: raced, adopted: true };
    throw stateConflict(
      outcome.status === 422
        ? "pull_request_open_refused"
        : "provider_open_authority_missing",
    );
  } catch (error) {
    if (error instanceof StandardError) throw error;
    forgetFailedToken(
      dependencies,
      authority.connectionId,
      token.token,
      error,
      signal,
    );
    signal.throwIfAborted();
    throw providerFailure(error);
  }
}

const EVIDENCE_PERMISSIONS = {
  metadata: "read",
  contents: "write",
} as const;

async function evidenceToken(
  dependencies: ReconcileDependencies,
  authority: RegistrationAuthority,
  generation: number,
  credentials: Awaited<ReturnType<typeof readAppCredentials>>,
  stillCount: number,
  signal: AbortSignal,
): Promise<string> {
  if (stillCount === 0) return "";
  const token = await mintInstallationToken(
    dependencies,
    tokenAuthorityOf(authority, generation, credentials),
    EVIDENCE_PERMISSIONS,
    signal,
  );
  if (token.kind === "refused") {
    throw stateConflict("provider_evidence_authority_missing");
  }
  return token.token;
}

async function replaceBody(
  dependencies: ReconcileDependencies,
  authority: RegistrationAuthority,
  generation: number,
  credentials: Awaited<ReturnType<typeof readAppCredentials>>,
  update: { number: number; body: string },
  signal: AbortSignal,
): Promise<void> {
  const token = await mintInstallationToken(
    dependencies,
    tokenAuthorityOf(authority, generation, credentials),
    OPEN_PERMISSIONS,
    signal,
  );
  if (token.kind === "refused") {
    throw stateConflict("provider_open_authority_missing");
  }
  let outcome;
  try {
    outcome = await dependencies.github.updatePullRequest({
      token: token.token,
      fullName: authority.displayName,
      number: update.number,
      body: update.body,
    }, signal);
  } catch (error) {
    forgetFailedToken(
      dependencies,
      authority.connectionId,
      token.token,
      error,
      signal,
    );
    signal.throwIfAborted();
    throw providerFailure(error);
  }
  if (outcome.kind === "refused") {
    throw stateConflict("pull_request_update_refused");
  }
}

function lineEndingsOf(text: string): string {
  return text.replaceAll("\r\n", "\n");
}

function comparableBody(text: string): string {
  return lineEndingsOf(text).split("\n").map((line) => line.trimEnd())
    .join("\n").trimEnd();
}

async function readPullRequestBody(
  dependencies: ReconcileDependencies,
  authority: RegistrationAuthority,
  generation: number,
  credentials: Awaited<ReturnType<typeof readAppCredentials>>,
  number: number,
  signal: AbortSignal,
): Promise<string> {
  const token = await mintReadToken(
    dependencies,
    tokenAuthorityOf(authority, generation, credentials),
    "pull_request",
    signal,
  );
  if (token.kind === "refused") {
    throw stateConflict("provider_read_authority_changed");
  }
  let detail;
  try {
    detail = await dependencies.github.readIssueDetail({
      token: token.token,
      fullName: authority.displayName,
      number,
    }, signal);
  } catch (error) {
    forgetFailedToken(
      dependencies,
      authority.connectionId,
      token.token,
      error,
      signal,
    );
    signal.throwIfAborted();
    throw providerFailure(error);
  }
  if (detail.kind === "gone" || detail.kind === "moved") {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  return detail.body;
}

async function assertBodyReadBack(
  dependencies: ReconcileDependencies,
  authority: RegistrationAuthority,
  generation: number,
  credentials: Awaited<ReturnType<typeof readAppCredentials>>,
  number: number,
  expected: { body: string; replaced: string | null },
  signal: AbortSignal,
): Promise<void> {
  for (let attempt = 1;; attempt++) {
    const body = comparableBody(
      await readPullRequestBody(
        dependencies,
        authority,
        generation,
        credentials,
        number,
        signal,
      ),
    );
    if (body === comparableBody(expected.body)) return;
    const ownEditLag = expected.replaced !== null &&
      body === comparableBody(expected.replaced);
    if (!ownEditLag || attempt >= OWN_EDIT_SETTLE_ATTEMPTS) {
      throw stateConflict("pull_request_body_mismatch");
    }
    await settleDelay(signal);
  }
}

async function amendMergeConflictNote(
  dependencies: ReconcileDependencies,
  authority: RegistrationAuthority,
  generation: number,
  credentials: Awaited<ReturnType<typeof readAppCredentials>>,
  update: { number: number; section: string },
  signal: AbortSignal,
): Promise<void> {
  const previous = lineEndingsOf(
    await readPullRequestBody(
      dependencies,
      authority,
      generation,
      credentials,
      update.number,
      signal,
    ),
  );
  const body = withMergeConflictSection(previous, update.section);
  if (comparableBody(body) === comparableBody(previous)) return;
  await replaceBody(
    dependencies,
    authority,
    generation,
    credentials,
    { number: update.number, body },
    signal,
  );
}

async function rewriteContinuedDescription(
  dependencies: ReconcileDependencies,
  authority: RegistrationAuthority,
  generation: number,
  credentials: Awaited<ReturnType<typeof readAppCredentials>>,
  update: { number: number; title?: string; body: string },
  pushedHead: string | null,
  signal: AbortSignal,
): Promise<{ sent: string; replaced: string }> {
  const current = await readPullRequest(
    dependencies,
    authority,
    generation,
    credentials,
    update.number,
    signal,
    { pushedHead },
  );
  const previous = await readPullRequestBody(
    dependencies,
    authority,
    generation,
    credentials,
    update.number,
    signal,
  );
  const body = withVerificationTicksForHead(
    lineEndingsOf(previous),
    update.body,
    current.pullRequest.headSha,
  );
  const token = await mintInstallationToken(
    dependencies,
    tokenAuthorityOf(authority, generation, credentials),
    OPEN_PERMISSIONS,
    signal,
  );
  if (token.kind === "refused") {
    throw stateConflict("provider_open_authority_missing");
  }
  let outcome;
  try {
    outcome = await dependencies.github.updatePullRequest({
      token: token.token,
      fullName: authority.displayName,
      number: update.number,
      ...(update.title === undefined ? {} : { title: update.title }),
      body,
    }, signal);
  } catch (error) {
    forgetFailedToken(
      dependencies,
      authority.connectionId,
      token.token,
      error,
      signal,
    );
    signal.throwIfAborted();
    throw providerFailure(error);
  }
  if (outcome.kind === "refused") {
    throw stateConflict("pull_request_update_refused");
  }
  return { sent: body, replaced: previous };
}

const OWN_EDIT_SETTLE_ATTEMPTS = 3;
const SETTLE_ATTEMPTS = 5;
const SETTLE_READ_DELAY_MS = 1_000;

type OwnWrites = Readonly<{ pushedHead: string | null }>;

const NO_OWN_WRITES: OwnWrites = { pushedHead: null };

function sameHead(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

function changedDuringRegistration(
  changes: readonly PullRequestChange[],
): StandardError {
  return new StandardError({
    code: "STATE_CONFLICT",
    params: {
      reason: "provider_pull_request_changed_during_registration",
      changes,
    },
  });
}

function settleDelay(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, SETTLE_READ_DELAY_MS);
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
  });
}

async function readPullRequest(
  dependencies: ReconcileDependencies,
  authority: RegistrationAuthority,
  generation: number,
  credentials: Awaited<ReturnType<typeof readAppCredentials>>,
  number: number,
  signal: AbortSignal,
  own: OwnWrites = NO_OWN_WRITES,
): Promise<PreparedRegistration> {
  let mustEndAtPushedHead = false;
  for (let attempt = 1;; attempt++) {
    const read = await readPullRequestOnce(
      dependencies,
      authority,
      generation,
      credentials,
      number,
      signal,
      own,
    );
    if (read.kind === "read") {
      const settledHead = read.prepared.pullRequest.headSha;
      if (
        mustEndAtPushedHead && own.pushedHead !== null &&
        !sameHead(settledHead, own.pushedHead)
      ) {
        throw changedDuringRegistration([{
          field: "headSha",
          before: own.pushedHead,
          after: settledHead,
        }]);
      }
      return read.prepared;
    }
    if (read.reread.kind === "changed") {
      throw changedDuringRegistration(read.reread.changes);
    }
    if (read.reread.towardPushedHead) mustEndAtPushedHead = true;
    if (attempt >= SETTLE_ATTEMPTS) {
      throw changedDuringRegistration(read.changes);
    }
    await settleDelay(signal);
  }
}

async function readPullRequestOnce(
  dependencies: ReconcileDependencies,
  authority: RegistrationAuthority,
  generation: number,
  credentials: Awaited<ReturnType<typeof readAppCredentials>>,
  number: number,
  signal: AbortSignal,
  own: OwnWrites,
): Promise<
  | { kind: "read"; prepared: PreparedRegistration }
  | {
    kind: "changed";
    reread: Exclude<PullRequestReread, { kind: "same" }>;
    changes: readonly PullRequestChange[];
  }
> {
  const tokenAuthority = tokenAuthorityOf(authority, generation, credentials);
  const pullToken = await mintReadToken(
    dependencies,
    tokenAuthority,
    "pull_request",
    signal,
  );
  if (pullToken.kind === "refused") {
    throw stateConflict("provider_read_authority_changed");
  }
  const observedStartedAt = new Date();
  let initial;
  try {
    initial = await dependencies.github.readPullRequest({
      token: pullToken.token,
      fullName: authority.displayName,
      number,
    }, signal);
  } catch (error) {
    forgetFailedToken(
      dependencies,
      authority.connectionId,
      pullToken.token,
      error,
      signal,
    );
    signal.throwIfAborted();
    throw providerFailure(error);
  }
  if ("kind" in initial) {
    if (initial.kind === "moved") {
      throw stateConflict("provider_repository_moved");
    }
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  if (initial.number !== number) {
    throw stateConflict("provider_pull_request_number_mismatch");
  }

  const checkToken = await mintReadToken(
    dependencies,
    tokenAuthority,
    "check",
    signal,
  );
  if (checkToken.kind === "refused") {
    throw stateConflict("provider_check_authority_changed");
  }
  const checkFacts: RemoteFact[] = [];
  try {
    for (let page = 1; page <= MAX_CHECK_PAGES; page++) {
      const readAt = new Date();
      const result = await dependencies.github.listCheckRuns({
        token: checkToken.token,
        fullName: authority.displayName,
        headSha: initial.headSha,
        page,
      }, signal);
      for (const run of result.checkRuns) {
        const fact = checkRunFactOf(
          {
            organizationId: authority.organizationId,
            resourceId: authority.resourceId,
          },
          initial.headSha,
          run,
          readAt,
        );
        if (fact !== null) checkFacts.push(fact);
      }
      if (!result.hasNext) break;
    }
  } catch (error) {
    forgetFailedToken(
      dependencies,
      authority.connectionId,
      checkToken.token,
      error,
      signal,
    );
    signal.throwIfAborted();
    throw providerFailure(error);
  }

  let lineCount: ReturnType<typeof countLines> | null = null;
  if (initial.merged) {
    const files: DiffFile[] = [];
    let listCut = false;
    try {
      for (let page = 1; page <= MAX_LINE_COUNT_PAGES; page++) {
        const result = await dependencies.github.listPullRequestFiles({
          token: pullToken.token,
          fullName: authority.displayName,
          number,
          page,
        }, signal);
        if ("kind" in result) {
          if (result.kind === "moved") {
            throw stateConflict("provider_repository_moved");
          }
          throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
        }
        files.push(...result.items);
        if (!result.hasNext) break;
        if (page === MAX_LINE_COUNT_PAGES) listCut = true;
      }
    } catch (error) {
      forgetFailedToken(
        dependencies,
        authority.connectionId,
        pullToken.token,
        error,
        signal,
      );
      signal.throwIfAborted();
      if (error instanceof StandardError) throw error;
      throw providerFailure(error);
    }
    lineCount = countLines(files, {
      expectedFiles: initial.changedFiles,
      listCut,
    });
  }

  let confirmed;
  try {
    confirmed = await dependencies.github.readPullRequest({
      token: pullToken.token,
      fullName: authority.displayName,
      number,
    }, signal);
  } catch (error) {
    forgetFailedToken(
      dependencies,
      authority.connectionId,
      pullToken.token,
      error,
      signal,
    );
    signal.throwIfAborted();
    throw providerFailure(error);
  }
  if ("kind" in confirmed) {
    throw stateConflict(
      confirmed.kind === "moved"
        ? "provider_repository_moved"
        : "provider_pull_request_gone_during_registration",
    );
  }
  const reread = classifyReread(initial, confirmed, own.pushedHead);
  if (reread.kind !== "same") {
    return {
      kind: "changed",
      reread,
      changes: pullRequestChanges(initial, confirmed),
    };
  }
  return {
    kind: "read",
    prepared: {
      authority,
      pullRequest: confirmed,
      observedStartedAt,
      checkFacts,
      lineCount,
    },
  };
}

export function createPullRequestRegistrationAuthorityRunner(
  authority: ActionAuthorityRunner,
  dependencies: ReconcileDependencies,
): ActionAuthorityRunner {
  return {
    async run(action, context, input, next) {
      const opening =
        action.name === DeliveryImplementedAction.PullRequestsOpen;
      if (
        !opening &&
        action.name !== DeliveryImplementedAction.PullRequestsRegister
      ) {
        return await authority.run(action, context, input, next);
      }
      const request: OpenOrRegister = opening
        ? { kind: "open", input: contractSchemas.PullRequestOpen.parse(input) }
        : {
          kind: "register",
          input: contractSchemas.PullRequestRegistrationCreate.parse(input),
        };
      const parsed = registrationScopeOf(request.input);
      const commandInput = request.input;
      const taskId = taskIdOf(context);
      const metadata = createNormalizedCommandMetadata(
        action,
        context.request,
        context.params,
        commandInput,
      );
      const first = await authority.run(
        action,
        context,
        parsed,
        async (authorized) => {
          const replay = await readCompletedCommandReplay({
            context: authorized,
            metadata,
            input: commandInput,
          });
          if (replay) {
            return { replay: validateEncodedSuccessResponse(action, replay) };
          }
          const work = requireWorkTransaction(authorized);
          return {
            connectionId: await connectionIdFor(
              work.transaction,
              work.organizationId,
              parsed.repositoryId,
            ),
          };
        },
      ) as
        | { replay: ReturnType<typeof validateEncodedSuccessResponse> }
        | { connectionId: string };
      if ("replay" in first) return first.replay;
      const generation = dependencies.broker.generation(first.connectionId);
      const preparedAuthority = await authority.run(
        action,
        context,
        parsed,
        async (authorized) => {
          const work = requireWorkTransaction(authorized);
          const registrationAuthority = await readRegistrationAuthority(
            work.transaction,
            work.organizationId,
            taskId,
            parsed,
            first.connectionId,
            false,
          );
          return {
            registrationAuthority,
            credentials: await readAppCredentials(work.transaction),
            targetBranch: await targetBranchOf(
              work.transaction,
              work.organizationId,
              taskId,
              parsed.repositoryId,
            ),
          };
        },
      ) as {
        registrationAuthority: RegistrationAuthority;
        credentials: Awaited<ReturnType<typeof readAppCredentials>>;
        targetBranch: string;
      };
      const number = request.kind === "register"
        ? request.input.providerNumber
        : (await openOnProvider(
          dependencies,
          preparedAuthority.registrationAuthority,
          generation,
          preparedAuthority.credentials,
          {
            ...request.input,
            base: request.input.baseBranch ?? preparedAuthority.targetBranch,
          },
          context.signal,
        )).number;
      const prepared = await readPullRequest(
        dependencies,
        preparedAuthority.registrationAuthority,
        generation,
        preparedAuthority.credentials,
        number,
        context.signal,
      );
      return await authority.run(
        action,
        context,
        parsed,
        (authorized) =>
          next(Object.assign({}, authorized, { registration: prepared })),
      );
    },
  };
}

function preparedRegistration(context: ActionContext): PreparedRegistration {
  const prepared = (context as Partial<PreparedContext>).registration;
  if (prepared === undefined) {
    throw new StandardError({ code: "INTERNAL" });
  }
  return prepared;
}

function toIso(value: string | Date): string {
  return typeof value === "string"
    ? new Date(value).toISOString()
    : value.toISOString();
}

async function commitRegistration(
  transaction: PgTransactionClient,
  organizationId: string,
  taskId: string,
  parsed: RegistrationScope,
  prepared: PreparedRegistration,
  actor: OrganizationActor,
  continuesEarlierRun = false,
): Promise<PullRequestOutput> {
  const denied = await authorityDeniedAtWrite(transaction, {
    organizationId: organizationId,
    connectionId: prepared.authority.connectionId,
    installationId: prepared.authority.installationId,
    resourceId: prepared.authority.resourceId,
    purpose: "fact_refresh",
    eventKind: "pull_request",
  });
  if (denied !== null) throw stateConflict(denied);
  const currentAuthority = await readRegistrationAuthority(
    transaction,
    organizationId,
    taskId,
    parsed,
    prepared.authority.connectionId,
    true,
  );
  if (!sameAuthority(prepared.authority, currentAuthority)) {
    throw stateConflict("registration_authority_changed");
  }
  const read = prepared.pullRequest;
  const registered = await registerPullRequest(transaction, {
    organizationId: organizationId,
    taskId: currentAuthority.taskId,
    repositoryId: currentAuthority.repositoryId,
    providerNumber: read.number,
    url: read.url,
    headSha: read.headSha,
    baseSha: read.baseSha,
    ...(read.headRef === undefined ? {} : { headBranch: read.headRef }),
    ...(currentAuthority.runId === null
      ? {}
      : { runId: currentAuthority.runId }),
  }, { continuesEarlierRun });
  await observePullRequest(transaction, currentAuthority.repositoryId, {
    organizationId: organizationId,
    number: read.number,
    state: read.state,
    merged: read.merged,
    url: read.url,
    headSha: read.headSha,
    baseSha: read.baseSha,
    mergedSha: read.mergedSha,
    providerUpdatedAt: new Date(read.updatedAt),
    observedStartedAt: prepared.observedStartedAt,
    openedAt: read.openedAt ? new Date(read.openedAt) : null,
    closedAt: read.closedAt ? new Date(read.closedAt) : null,
    mergedAt: read.mergedAt ? new Date(read.mergedAt) : null,
    additions: read.additions,
    deletions: read.deletions,
    changedFiles: read.changedFiles,
  });
  for (const fact of prepared.checkFacts) {
    await upsertFact(transaction, fact);
  }
  if (prepared.lineCount !== null) {
    await storeLineCount(transaction, {
      organizationId: organizationId,
      pullRequestId: registered.pullRequest.id,
      headSha: read.headSha,
      count: prepared.lineCount,
    });
  }
  const stored = await transaction.query<{
    id: string;
    task_id: string;
    repository_id: string;
    run_id: string | null;
    provider_number: number;
    url: string;
    head_sha: string;
    base_sha: string;
    status: "open" | "merged" | "closed";
    merged_sha: string | null;
    created_at: Date | string;
    updated_at: Date | string;
    version: number;
    target_branch: string;
  }>(
    `select pull_request.id, pull_request.task_id,
            pull_request.repository_id, pull_request.run_id,
            pull_request.provider_number, pull_request.url,
            pull_request.head_sha, pull_request.base_sha,
            pull_request.status, pull_request.merged_sha,
            pull_request.created_at, pull_request.updated_at,
            pull_request.version,
            ${
      pinnedTargetBranchSql({
        organization: "pull_request.organization_id",
        task: "pull_request.task_id",
        repository: "repository",
      })
    } as target_branch
       from bakery.pull_requests as pull_request
       join bakery.repositories as repository
         on repository.organization_id = pull_request.organization_id
        and repository.id = pull_request.repository_id
      where pull_request.organization_id = $1 and pull_request.id = $2`,
    [organizationId, registered.pullRequest.id],
  );
  const row = stored.rows[0];
  if (row === undefined) throw new StandardError({ code: "INTERNAL" });
  return {
    id: row.id,
    taskId: row.task_id,
    repositoryId: row.repository_id,
    runId: row.run_id,
    providerNumber: row.provider_number,
    url: row.url,
    headSha: row.head_sha,
    baseSha: row.base_sha,
    status: row.status,
    mergedSha: row.merged_sha,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    version: row.version,
    mayMerge: effectivePermissions(actor).includes("pullRequest:merge"),
    mergeMethod: PULL_REQUEST_MERGE_METHOD,
    targetBranch: row.target_branch,
  };
}

export function createPullRequestRegistrationHandler(action: string) {
  return async (
    context: ActionContext,
    input: unknown,
  ): Promise<PullRequestOutput> => {
    const work = requireWorkTransaction(context);
    return await commitRegistration(
      work.transaction,
      work.organizationId,
      taskIdOf(context),
      parsedScope(action, input),
      preparedRegistration(context),
      (context as AuthorizedActionContext).authority as OrganizationActor,
    );
  };
}

export type RunPullRequestOpen = Readonly<{
  organizationId: string;
  taskId: string;
  runId: string;
  principalId: string;
  repositoryId: string;
  headBranch: string;
  baseBranch?: string;
  title?: string;
  body?: string;
  draft?: boolean;
  readBack?: boolean;
  headSha?: string;
  evidenceHeadSha?: string;
}>;

const PULL_REQUEST_TITLE_MAX = 256;
const PULL_REQUEST_BODY_MAX = 65_536;

async function taskTextOf(
  transaction: PgTransactionClient,
  organizationId: string,
  taskId: string,
): Promise<{ title: string; description: string }> {
  const result = await transaction.query<
    { title: string; description: string }
  >(
    `select title, description from bakery.tasks
      where organization_id = $1 and id = $2`,
    [organizationId, taskId],
  );
  const task = result.rows[0];
  if (task === undefined) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  return task;
}

export async function runActor(
  transaction: PgTransactionClient,
  open: Pick<RunPullRequestOpen, "principalId" | "organizationId">,
): Promise<OrganizationActor> {
  const actor = await resolveOrganizationActor(
    transaction,
    toPrincipalId(open.principalId),
    toOrganizationId(open.organizationId),
  );
  const action = DeliveryImplementedAction.PullRequestsOpen;
  authorize(actor, permissionForAction(action), { action });
  return actor as OrganizationActor;
}

export type PullRequestRegistrationDependencies =
  & ReconcileDependencies
  & Readonly<{ blobStore?: OrganizationBlobStore }>;

export async function openPullRequestForRun(
  database: PgDatabase,
  dependencies: PullRequestRegistrationDependencies,
  open: RunPullRequestOpen,
  signal: AbortSignal,
): Promise<PullRequestOutput> {
  const scope = { repositoryId: open.repositoryId, runId: open.runId };
  const connectionId = await withPgTransaction(
    database,
    async (transaction) => {
      await runActor(transaction, open);
      return await connectionIdFor(
        transaction,
        open.organizationId,
        open.repositoryId,
      );
    },
  );
  const generation = dependencies.broker.generation(connectionId);
  const read = await withPgTransaction(database, async (transaction) => ({
    authority: await readRegistrationAuthority(
      transaction,
      open.organizationId,
      open.taskId,
      scope,
      connectionId,
      false,
    ),
    credentials: await readAppCredentials(transaction),
    targetBranch: await targetBranchOf(
      transaction,
      open.organizationId,
      open.taskId,
      open.repositoryId,
    ),
    task: await taskTextOf(transaction, open.organizationId, open.taskId),
    continued: await runContinuedPullRequest(
      transaction,
      open.organizationId,
      open.runId,
    ),
    pushedNamedBranch: await runPushedNamedBranch(
      transaction,
      open.organizationId,
      open.runId,
    ),
    mergeConflict: await readRunMergeConflict(
      transaction,
      open.organizationId,
      open.runId,
    ),
    stills: open.headSha === undefined ? [] : await readHeadStills(
      transaction,
      {
        organizationId: open.organizationId,
        taskId: open.taskId,
        headSha: open.evidenceHeadSha ?? open.headSha,
      },
      dependencies.blobStore,
    ),
  }));
  const isOpenedBranch = (
    target: { repositoryId: string; branch: string } | null,
  ) =>
    target?.repositoryId === open.repositoryId &&
    target.branch === open.headBranch;
  const defaultBody = read.task.description.slice(0, PULL_REQUEST_BODY_MAX);
  const conflictSection = mergeConflictSection(read.mergeConflict);
  const openedBody = withMergeConflictSection(
    open.body ?? defaultBody,
    conflictSection,
  );
  const { number, adopted } = await openOnProvider(
    dependencies,
    read.authority,
    generation,
    read.credentials,
    {
      repositoryId: open.repositoryId,
      headBranch: open.headBranch,
      title: open.title ?? read.task.title.slice(0, PULL_REQUEST_TITLE_MAX),
      body: openedBody,
      base: open.baseBranch ?? read.targetBranch,
      ...(open.draft === true ? { draft: true } : {}),
    },
    signal,
  );
  const updatesContinued =
    (isOpenedBranch(read.continued) && number === read.continued?.number) ||
    (adopted && isOpenedBranch(read.pushedNamedBranch));
  const section = open.headSha === undefined ? "" : await publishStills(
    dependencies.github,
    {
      token: await evidenceToken(
        dependencies,
        read.authority,
        generation,
        read.credentials,
        read.stills.length,
        signal,
      ),
      fullName: read.authority.displayName,
      pullRequestNumber: number,
      headSha: open.headSha,
      stills: read.stills,
    },
    signal,
  );
  const ownBody = section === ""
    ? open.body
    : withStillsSection(open.body ?? defaultBody, section);
  const intendedBody = ownBody === undefined
    ? undefined
    : withMergeConflictSection(ownBody, conflictSection);
  const replacesBody = section !== "" && !updatesContinued;
  const rewritesBody = updatesContinued && intendedBody !== undefined;
  if (
    adopted && !replacesBody && !rewritesBody && read.mergeConflict !== null
  ) {
    await amendMergeConflictNote(
      dependencies,
      read.authority,
      generation,
      read.credentials,
      { number, section: conflictSection },
      signal,
    );
  }
  if (replacesBody) {
    await replaceBody(
      dependencies,
      read.authority,
      generation,
      read.credentials,
      { number, body: intendedBody! },
      signal,
    );
  }
  const rewritten = updatesContinued && intendedBody !== undefined
    ? await rewriteContinuedDescription(
      dependencies,
      read.authority,
      generation,
      read.credentials,
      {
        number,
        ...(open.title === undefined ? {} : { title: open.title }),
        body: intendedBody,
      },
      open.headSha ?? null,
      signal,
    )
    : null;
  if (open.readBack === true && (!updatesContinued || rewritten !== null)) {
    await assertBodyReadBack(
      dependencies,
      read.authority,
      generation,
      read.credentials,
      number,
      {
        body: rewritten?.sent ?? intendedBody ?? openedBody,
        replaced: rewritten?.replaced ?? null,
      },
      signal,
    );
  }
  const prepared = await readPullRequest(
    dependencies,
    read.authority,
    generation,
    read.credentials,
    number,
    signal,
    { pushedHead: open.headSha ?? null },
  );
  return await withPgTransaction(
    database,
    async (transaction) =>
      await commitRegistration(
        transaction,
        open.organizationId,
        open.taskId,
        scope,
        prepared,
        await runActor(transaction, open),
        updatesContinued,
      ),
  );
}
