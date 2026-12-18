import type { ActionContext } from "@bakery/contracts/action-registry";
import { requireWorkTransaction } from "./work-transaction.ts";

export type RepositoryBaseRefresh = (
  context: ActionContext,
  repositoryId: string,
) => Promise<unknown>;

export function createdTaskRepository(
  _context: ActionContext,
  input: unknown,
): Promise<string | null> {
  const repositoryId = input !== null && typeof input === "object"
    ? (input as { repositoryId?: unknown }).repositoryId
    : undefined;
  return Promise.resolve(
    typeof repositoryId === "string" ? repositoryId : null,
  );
}

export async function startedTaskRepository(
  context: ActionContext,
): Promise<string | null> {
  const taskId = context.params.id;
  if (!taskId) return null;
  const { transaction, organizationId } = requireWorkTransaction(context);
  const result = await transaction.query<{ repository_id: string | null }>(
    `select repository_id from bakery.tasks
      where organization_id = $1 and id = $2 and status = 'draft'`,
    [organizationId, taskId],
  );
  return result.rows[0]?.repository_id ?? null;
}

export function withBaseRefresh<Input, Output>(
  handler: (context: ActionContext, input: Input) => Promise<Output>,
  refresh: RepositoryBaseRefresh | undefined,
  repositoryOf: (
    context: ActionContext,
    input: Input,
  ) => Promise<string | null>,
): (context: ActionContext, input: Input) => Promise<Output> {
  if (refresh === undefined) return handler;
  return async (context, input) => {
    const repositoryId = await repositoryOf(context, input);
    if (repositoryId !== null) await refresh(context, repositoryId);
    return await handler(context, input);
  };
}
