import type { ActionContext } from "@bakery/contracts/action-registry";
import { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import type { z } from "zod";
import {
  type CursorBinding,
  decodeCursor,
  encodeCursor,
} from "../../platform/cursor.ts";
import { accessScopeClause } from "../auth/application/bindings.ts";
import {
  CURRENT_TASK_STATUS,
  TASK_COLUMNS,
  type TaskRow,
  toTask,
} from "./postgres.ts";
import { requireWorkTransaction } from "./work-transaction.ts";
import type { PgTransactionClient } from "../../platform/database.ts";
import { resolveExecutableBinding } from "../projects/binding.ts";
import { escapeIlikePattern } from "../../platform/like-pattern.ts";

const TASK_ORDERING = "createdAt:desc,id:desc";

type TaskCursorQuery = z.output<typeof contractSchemas.TaskCursorQuery>;

type KeysetTaskRow = TaskRow & {
  cursor_created_at: string;
  created_by_name: string;
};

const VIEW_STATUSES = {
  needs_you: ["draft", "waiting_input", "blocked", "failed"],
  working: ["queued", "active"],
  done: ["completed", "canceled"],
} as const;

function taskBinding(
  organizationId: string,
  principalId: string,
  filters: Pick<
    TaskCursorQuery,
    "status" | "repositoryId" | "search" | "view" | "creator"
  >,
): CursorBinding {
  return {
    action: "tasks.list",
    principalId,
    organizationId,
    ordering: TASK_ORDERING,
    filters: JSON.stringify(filters),
    schemaVersion: 1,
  };
}

const SHORT_TASK_ID = /^[0-9a-f]{8}$/i;

export function createTaskQueryHandlers(
  secret: string,
  resolveBinding: typeof resolveExecutableBinding = resolveExecutableBinding,
) {
  return {
    async list(context: ActionContext, input: unknown) {
      const { transaction, organizationId, principalId, accessScope } =
        requireWorkTransaction(context);
      const query = input as TaskCursorQuery;
      const filters = {
        ...(query.status === undefined ? {} : { status: query.status }),
        ...(query.repositoryId === undefined
          ? {}
          : { repositoryId: query.repositoryId }),
        ...(query.search === undefined ? {} : { search: query.search }),
        ...(query.view === undefined ? {} : { view: query.view }),
        ...(query.creator === undefined ? {} : { creator: query.creator }),
      };
      const binding = taskBinding(organizationId, principalId, filters);
      const position = await decodeCursor(secret, query.cursor, binding);
      const limit = query.limit ?? 25;
      const values: unknown[] = [organizationId];
      const where = ["organization_id = $1"];
      const add = (clause: string, value: unknown) => {
        values.push(value);
        where.push(clause.replace("?", `$${values.length}`));
      };
      if (accessScope !== undefined) {
        // Listing through resource bindings: only tasks they reach.
        const scoped = accessScopeClause(
          accessScope,
          { application: "application_id", repository: "repository_id" },
          values.length + 1,
        );
        values.push(...scoped.values);
        where.push(scoped.sql);
      }
      if (query.status !== undefined) {
        add(`${CURRENT_TASK_STATUS} = ?`, query.status);
      }
      if (query.repositoryId !== undefined) {
        add("repository_id = ?::uuid", query.repositoryId);
      }
      if (query.view !== undefined) {
        add(
          `${CURRENT_TASK_STATUS} = any(?::text[])`,
          VIEW_STATUSES[query.view],
        );
      }
      if (query.creator === "me") add("created_by = ?::uuid", principalId);
      if (query.search !== undefined && SHORT_TASK_ID.test(query.search)) {
        add("id::text like ? || '%'", query.search.toLowerCase());
      } else if (query.search !== undefined) {
        const searchPattern = escapeIlikePattern(query.search);
        values.push(searchPattern);
        const matches = (column: string) =>
          `${column} ilike '%' || $${values.length} || '%' escape E'\\\\'`;
        where.push(
          `(${matches("title")} or ${matches("description")} or exists (
             select 1 from bakery.repositories as repository
              where repository.organization_id = tasks.organization_id
                and repository.id = tasks.repository_id
                and ${matches("repository.owner || '/' || repository.name")}
           ))`,
        );
      }
      values.push(position?.createdAt ?? null, position?.id ?? null);
      where.push(
        `($${values.length - 1}::timestamptz is null or (created_at, id) < ($${
          values.length - 1
        }, $${values.length}::uuid))`,
      );
      values.push(limit + 1);
      const result = await transaction.query<KeysetTaskRow>(
        `select ${TASK_COLUMNS},
          (select author.display_name from bakery.principals as author
            where author.id = tasks.created_by) as created_by_name,
          to_char(
            created_at at time zone 'UTC',
            'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
          ) as cursor_created_at
         from bakery.tasks
         where ${where.join("\n           and ")}
         order by created_at desc, id desc
         limit $${values.length}`,
        values,
      );
      const visible = result.rows.slice(0, limit);
      const last = visible.at(-1);
      return {
        items: visible.map((row) => ({
          ...toTask(row),
          createdByName: row.created_by_name,
        })),
        nextCursor: result.rows.length > limit && last
          ? await encodeCursor(secret, binding, {
            createdAt: last.cursor_created_at,
            id: last.id,
          })
          : null,
      };
    },

    async get(context: ActionContext) {
      const { transaction, organizationId } = requireWorkTransaction(context);
      const taskId = context.params.id;
      if (!taskId) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
      const result = await transaction.query<TaskRow>(
        `select ${TASK_COLUMNS}
         from bakery.tasks
         where organization_id = $1 and id = $2`,
        [organizationId, taskId],
      );
      const row = result.rows[0];
      if (!row) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
      return await withProfileForNextRun(
        transaction,
        organizationId,
        toTask(row),
        resolveBinding,
      );
    },
  };
}

const STATUSES_WITH_LIVE_RUN: ReadonlySet<string> = new Set([
  "queued",
  "active",
  "waiting_input",
  "blocked",
]);

async function withProfileForNextRun(
  transaction: PgTransactionClient,
  organizationId: string,
  task: ReturnType<typeof toTask>,
  resolveBinding: typeof resolveExecutableBinding,
): Promise<ReturnType<typeof toTask>> {
  if (
    task.applicationId === null || task.repositoryId === null ||
    task.archivedAt !== null || STATUSES_WITH_LIVE_RUN.has(task.status)
  ) return task;
  try {
    const binding = await resolveBinding(
      transaction,
      organizationId,
      task.applicationId,
      task.repositoryId,
    );
    return {
      ...task,
      repositoryProfileId: binding.repositoryProfileId,
      repositoryProfileRevision: binding.repositoryProfileRevision,
      repositoryProfileDigest: binding.repositoryProfileDigest,
      observationId: binding.observationId,
      observationDigest: binding.observationDigest,
      baseSha: binding.baseSha,
    };
  } catch (error) {
    if (error instanceof StandardError && error.code === "STATE_CONFLICT") {
      return task;
    }
    throw error;
  }
}
