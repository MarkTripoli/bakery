import {
  buildWorkflowPlan,
  parseStepKey,
  type WorkflowPlan,
} from "@bakery/contracts/workflow-compiler";
import type { WorkspaceRequirement } from "@bakery/contracts/scope-profiles";
import type { WorkspaceDeclaration } from "@bakery/contracts/workspace-contract";
import { StandardError } from "@bakery/contracts/http";
import { otherStepWritesFolders } from "@bakery/persistence";
import type { PgTransactionClient } from "../../platform/database.ts";
import {
  accessAt,
  isOrganizationAdmin,
} from "../knowledge/folder-access-store.ts";
import {
  projectWorkspaceFolders,
  snapshotFolder,
} from "../knowledge/storage-snapshots.ts";
import { planRuntimeFromSnapshot } from "../workflow-adapter/plan-state.ts";
import { deriveRunWorkspaceRequirement } from "./run-steps.ts";
import {
  appendWorkspaceRevision,
  startWorkspaceChain,
  workspaceHead,
} from "./workspace-revisions.ts";

type PlanStep = WorkflowPlan["steps"][number];

export type FilesWorkspaces = Readonly<Record<string, string>>;

export type MountedFolder = Readonly<
  { folderId: string; access: WorkspaceDeclaration["access"] }
>;

export function mountedFolder(
  folders: FilesWorkspaces | undefined,
  step: PlanStep,
): MountedFolder | undefined {
  if (step.kind !== "action" || step.workspace === undefined) return undefined;
  const folderId = folders?.[step.workspace.name];
  return folderId === undefined
    ? undefined
    : { folderId, access: step.workspace.access };
}

export function filesWritersOf(
  steps: readonly PlanStep[],
  folders: FilesWorkspaces,
): Readonly<Record<string, string>> {
  return Object.fromEntries(steps.flatMap((step) => {
    const mount = mountedFolder(folders, step);
    return mount?.access === "write"
      ? [[step.qualifiedId, mount.folderId]]
      : [];
  }));
}

export async function resolveProjectWorkspaces(
  tx: PgTransactionClient,
  input: Readonly<{
    organizationId: string;
    applicationId: string | null;
    normalizedSpec: unknown;
  }>,
): Promise<
  Readonly<
    { folders: ReadonlyMap<string, string>; requirement: WorkspaceRequirement }
  >
> {
  const folders = await projectWorkspaceFolders(tx, {
    organizationId: input.organizationId,
    applicationId: input.applicationId,
    names: deriveRunWorkspaceRequirement(input.normalizedSpec).workspaces.map(
      (workspace) => workspace.name,
    ),
  });
  return {
    folders,
    requirement: deriveRunWorkspaceRequirement(
      input.normalizedSpec,
      new Set(folders.keys()),
    ),
  };
}

export async function admitFilesWorkspaces(
  tx: PgTransactionClient,
  input: Readonly<{
    organizationId: string;
    principalId: string;
    declared: readonly WorkspaceDeclaration[];
    folders: ReadonlyMap<string, string>;
  }>,
): Promise<FilesWorkspaces> {
  for (const { name, access } of input.declared) {
    const folderId = input.folders.get(name);
    if (folderId === undefined) continue;
    const permitted = await everyFolderPermits(tx, {
      organizationId: input.organizationId,
      principalId: input.principalId,
      folderId,
      need: access === "write" ? "edit" : "view",
    });
    if (!permitted) {
      throw new StandardError({
        code: "STATE_CONFLICT",
        params: { reason: "workspace_folder_not_permitted" },
      });
    }
  }
  return Object.fromEntries(input.folders);
}

const LEVEL_RANK = { view: 1, edit: 2, manage: 3 } as const;

async function everyFolderPermits(
  tx: PgTransactionClient,
  input: Readonly<{
    organizationId: string;
    principalId: string;
    folderId: string;
    need: "view" | "edit";
  }>,
): Promise<boolean> {
  if (
    await isOrganizationAdmin(tx, input.organizationId, input.principalId)
  ) {
    return true;
  }
  const top = await accessAt(
    tx,
    input.organizationId,
    input.principalId,
    input.folderId,
    false,
  );
  const denied = await tx.query<{ denied: number }>(
    `with recursive tree as (
       select id, $4::boolean as restricted, $5::integer as rank, 0 as depth
         from bakery.storage_entries
        where organization_id = $1 and id = $2 and trashed_at is null
       union all
       select child.id, tree.restricted or child.restricted,
              greatest(
                case when child.restricted then 0 else tree.rank end,
                coalesce((select max(case grant_row.level
                                       when 'view' then 1 when 'edit' then 2
                                       when 'manage' then 3 end)
                            from bakery.storage_folder_grants grant_row
                           where grant_row.organization_id = $1
                             and grant_row.folder_id = child.id
                             and grant_row.principal_id = $3
                             and grant_row.revoked_at is null), 0)),
              tree.depth + 1
         from bakery.storage_entries child
         join tree on child.organization_id = $1 and child.parent_id = tree.id
        where child.kind = 'folder' and child.trashed_at is null
          and tree.depth < 64)
     select count(*)::integer as denied from tree
      where restricted and rank < $6`,
    [
      input.organizationId,
      input.folderId,
      input.principalId,
      top.restricted,
      top.level === null ? 0 : LEVEL_RANK[top.level],
      LEVEL_RANK[input.need],
    ],
  );
  return denied.rows[0]?.denied === 0;
}

async function folderIsLive(
  tx: PgTransactionClient,
  organizationId: string,
  folderId: string,
): Promise<boolean> {
  const found = await tx.query(
    `select 1 from bakery.storage_entries
      where organization_id = $1 and id = $2 and trashed_at is null`,
    [organizationId, folderId],
  );
  return found.rows.length === 1;
}

export async function startFilesWorkspaces(
  tx: PgTransactionClient,
  input: Readonly<{
    organizationId: string;
    runId: string;
    principalId: string;
    declared: readonly WorkspaceDeclaration[];
    workspaces: FilesWorkspaces;
  }>,
): Promise<void> {
  for (const [workspace, folderId] of Object.entries(input.workspaces)) {
    const access = input.declared.find((entry) => entry.name === workspace)
      ?.access;
    const revision = await snapshotFolder(tx, {
      organizationId: input.organizationId,
      folderId,
      permitted: () =>
        everyFolderPermits(tx, {
          organizationId: input.organizationId,
          principalId: input.principalId,
          folderId,
          need: access === "write" ? "edit" : "view",
        }),
    });
    if (revision === null) {
      throw new StandardError({
        code: "STATE_CONFLICT",
        params: { reason: "workspace_folder_not_permitted" },
      });
    }
    const started = await startWorkspaceChain(tx, {
      organizationId: input.organizationId,
      runId: input.runId,
      workspace,
      kind: "files",
      revision,
    });
    if (!started.ok) throw new Error(started.code);
  }
}

export type WorkspaceRefusal =
  | "workspace_folder_trashed"
  | "workspace_folder_not_permitted";

export type StepWorkspaceCapture =
  | { readonly kind: "captured" }
  | { readonly kind: "unchanged" }
  | { readonly kind: "refused"; readonly code: WorkspaceRefusal };

const UNCHANGED: StepWorkspaceCapture = { kind: "unchanged" };

const WORKSPACE_REFUSAL_MESSAGE: Readonly<Record<WorkspaceRefusal, string>> = {
  workspace_folder_trashed:
    "The step's workspace folder was moved to the trash, so its changes cannot be kept.",
  workspace_folder_not_permitted:
    "The person who started the run can no longer open every folder in the workspace.",
};

export function workspaceRefusalError(
  code: WorkspaceRefusal,
): { code: string; message: string; retryable: false } {
  return {
    code: code.toUpperCase(),
    message: WORKSPACE_REFUSAL_MESSAGE[code],
    retryable: false,
  };
}

export async function captureStepWorkspace(
  tx: PgTransactionClient,
  input: Readonly<{ organizationId: string; runStepId: string }>,
): Promise<StepWorkspaceCapture> {
  const found = await tx.query<
    {
      run_id: string;
      step_key: string;
      requested_by: string;
      snapshot: { filesWorkspaces?: FilesWorkspaces };
    }
  >(
    `select step.run_id, step.step_key, run.requested_by, run.snapshot
       from bakery.run_steps step
       join bakery.workflow_runs run
         on run.organization_id = step.organization_id and run.id = step.run_id
      where step.organization_id = $1 and step.id = $2`,
    [input.organizationId, input.runStepId],
  );
  const row = found.rows[0];
  if (!row?.snapshot.filesWorkspaces) return UNCHANGED;
  const runtime = await planRuntimeFromSnapshot(row.snapshot);
  if (runtime === null) return UNCHANGED;
  const { qualifiedId } = parseStepKey(row.step_key);
  const declared = buildWorkflowPlan(runtime.document).steps.find((step) =>
    step.qualifiedId === qualifiedId
  );
  if (declared?.kind !== "action" || declared.workspace?.access !== "write") {
    return UNCHANGED;
  }
  const folderId = row.snapshot.filesWorkspaces[declared.workspace.name];
  if (folderId === undefined) return UNCHANGED;
  if (!await folderIsLive(tx, input.organizationId, folderId)) {
    return { kind: "refused", code: "workspace_folder_trashed" };
  }
  if (
    await otherStepWritesFolders(tx, {
      organizationId: input.organizationId,
      folderIds: [folderId],
      runStepId: input.runStepId,
    })
  ) return UNCHANGED;
  const chain = {
    organizationId: input.organizationId,
    runId: row.run_id,
    workspace: declared.workspace.name,
  };
  const head = await workspaceHead(tx, chain);
  if (head === null) throw new Error("WORKSPACE_NOT_STARTED");
  const revision = await snapshotFolder(tx, {
    organizationId: input.organizationId,
    folderId,
    permitted: () =>
      everyFolderPermits(tx, {
        organizationId: input.organizationId,
        principalId: row.requested_by,
        folderId,
        need: "view",
      }),
  });
  if (revision === null) {
    return { kind: "refused", code: "workspace_folder_not_permitted" };
  }
  if (revision === head) return UNCHANGED;
  const appended = await appendWorkspaceRevision(tx, {
    ...chain,
    runStepId: input.runStepId,
    capture: { baseRevision: head, revision },
    access: "write",
  });
  if (!appended.ok) throw new Error(appended.code);
  return { kind: "captured" };
}
