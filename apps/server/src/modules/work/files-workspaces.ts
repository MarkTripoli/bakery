import {
  buildWorkflowPlan,
  parseStepKey,
} from "@bakery/contracts/workflow-compiler";
import type { WorkspaceRequirement } from "@bakery/contracts/scope-profiles";
import type { WorkspaceDeclaration } from "@bakery/contracts/workspace-contract";
import { StandardError } from "@bakery/contracts/http";
import type { PgTransactionClient } from "../../platform/database.ts";
import { mayEditAt, mayViewAt } from "../knowledge/folder-access-store.ts";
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

export type FilesWorkspaces = Readonly<Record<string, string>>;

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
    const permitted = access === "write" ? mayEditAt : mayViewAt;
    for (
      const entryId of await folderTree(tx, input.organizationId, folderId)
    ) {
      if (
        !await permitted(tx, input.organizationId, input.principalId, entryId)
      ) {
        throw new StandardError({
          code: "STATE_CONFLICT",
          params: { reason: "workspace_folder_not_permitted" },
        });
      }
    }
  }
  return Object.fromEntries(input.folders);
}

async function folderTree(
  tx: PgTransactionClient,
  organizationId: string,
  folderId: string,
): Promise<readonly string[]> {
  const found = await tx.query<{ id: string }>(
    `with recursive tree as (
       select id, 0 as depth from bakery.storage_entries
        where organization_id = $1 and id = $2 and trashed_at is null
       union all
       select child.id, tree.depth + 1
         from bakery.storage_entries child
         join tree on child.organization_id = $1 and child.parent_id = tree.id
        where child.kind = 'folder' and child.trashed_at is null
          and tree.depth < 64)
     select id from tree`,
    [organizationId, folderId],
  );
  return found.rows.map((row) => row.id);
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
    workspaces: FilesWorkspaces;
  }>,
): Promise<void> {
  for (const [workspace, folderId] of Object.entries(input.workspaces)) {
    const revision = await snapshotFolder(tx, {
      organizationId: input.organizationId,
      folderId,
    });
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

export async function captureStepWorkspace(
  tx: PgTransactionClient,
  input: Readonly<{ organizationId: string; runStepId: string }>,
): Promise<void> {
  const found = await tx.query<
    {
      run_id: string;
      step_key: string;
      snapshot: { filesWorkspaces?: FilesWorkspaces };
    }
  >(
    `select step.run_id, step.step_key, run.snapshot
       from bakery.run_steps step
       join bakery.workflow_runs run
         on run.organization_id = step.organization_id and run.id = step.run_id
      where step.organization_id = $1 and step.id = $2`,
    [input.organizationId, input.runStepId],
  );
  const row = found.rows[0];
  if (!row?.snapshot.filesWorkspaces) return;
  const runtime = await planRuntimeFromSnapshot(row.snapshot);
  if (runtime === null) return;
  const { qualifiedId } = parseStepKey(row.step_key);
  const declared = buildWorkflowPlan(runtime.document).steps.find((step) =>
    step.qualifiedId === qualifiedId
  );
  if (declared?.kind !== "action" || declared.workspace?.access !== "write") {
    return;
  }
  const folderId = row.snapshot.filesWorkspaces[declared.workspace.name];
  if (folderId === undefined) return;
  if (!await folderIsLive(tx, input.organizationId, folderId)) return;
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
  });
  if (revision === head) return;
  const appended = await appendWorkspaceRevision(tx, {
    ...chain,
    runStepId: input.runStepId,
    capture: { baseRevision: head, revision },
    access: "write",
  });
  if (!appended.ok) throw new Error(appended.code);
}
