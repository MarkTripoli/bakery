import type { ActionContext } from "@bakery/contracts/action-registry";
import { requireWorkTransaction } from "./work-transaction.ts";

export type RepositoryBaseRefresh = (
  context: ActionContext,
  repositoryId: string,
) => Promise<unknown>;

let configuredRefresh: RepositoryBaseRefresh | undefined;

export function setRepositoryBaseRefresh(
  refresh: RepositoryBaseRefresh | undefined,
): void {
  configuredRefresh = refresh;
}

export async function refreshRepositoryBase(
  context: ActionContext,
  repositoryId: string | null | undefined,
): Promise<void> {
  if (configuredRefresh === undefined || typeof repositoryId !== "string") {
    return;
  }
  await configuredRefresh(context, repositoryId);
}

export async function refreshStartedTaskBase(
  context: ActionContext,
  taskId: string,
): Promise<void> {
  if (configuredRefresh === undefined) return;
  const { transaction, organizationId } = requireWorkTransaction(context);
  const result = await transaction.query<{ repository_id: string | null }>(
    `select repository_id from bakery.tasks
      where organization_id = $1 and id = $2 and status = 'draft'`,
    [organizationId, taskId],
  );
  await refreshRepositoryBase(context, result.rows[0]?.repository_id);
}
