import { type PgDatabase, withPgTransaction } from "../../platform/database.ts";
import { readAppCredentials } from "../integrations/callbacks.ts";
import {
  forgetFailedToken,
  mintInstallationToken,
} from "../integrations/fact-reads.ts";
import {
  linkedActionsRuns,
  readFailingJobsContext,
} from "../integrations/failing-actions-context.ts";
import type { ReconcileDependencies } from "../integrations/reconcile.ts";
import type { FailingRunContextReader } from "../workflow-adapter/bakery-postgres-store.ts";
import {
  connectionIdFor,
  readRegistrationAuthority,
  tokenAuthorityOf,
} from "./pull-request-registration.ts";

export type { FailingRunContextReader };

const READ_DEADLINE_MS = 20_000;
/** The permissions the token is minted with: read-only, Actions logs only. */
export const ACTIONS_PERMISSIONS = {
  metadata: "read",
  actions: "read",
} as const;

/**
 * Reads text for the plan step's input about the failing GitHub Actions run the
 * task links, or undefined when it links none this run can read. Never throws
 * for a GitHub refusal or outage: those become a plain statement in the text.
 * Database reads run in a short transaction that closes before any HTTP call.
 */
export function createFailingRunContextReader(
  registration: ReconcileDependencies,
  database: PgDatabase = registration.database,
): FailingRunContextReader {
  return async (input) => {
    const signal = AbortSignal.timeout(READ_DEADLINE_MS);
    const prepared = await withPgTransaction(database, async (transaction) => {
      const run = (await transaction.query<{
        organization_id: string;
        task_id: string;
        repository_id: string | null;
        title: string;
        description: string;
      }>(
        `select run.organization_id, run.task_id, run.repository_id,
                task.title, task.description
           from bakery.workflow_runs run
           join bakery.tasks task
             on task.organization_id = run.organization_id
            and task.id = run.task_id
          where run.id = $1`,
        [input.runId],
      )).rows[0];
      if (run === undefined || run.repository_id === null) return undefined;
      const links = linkedActionsRuns(`${run.title}\n${run.description}`);
      if (links.length === 0) return undefined;
      try {
        const connectionId = await connectionIdFor(
          transaction,
          run.organization_id,
          run.repository_id,
        );
        const generation = registration.broker.generation(connectionId);
        const authority = await readRegistrationAuthority(
          transaction,
          run.organization_id,
          run.task_id,
          { repositoryId: run.repository_id, runId: input.runId },
          connectionId,
          false,
        );
        const credentials = await readAppCredentials(transaction);
        return { links, connectionId, generation, authority, credentials };
      } catch {
        return { links, failed: true as const };
      }
    });
    if (prepared === undefined) return undefined;
    const { links } = prepared;
    const unread = `GitHub Actions run ${links[0]!.fullName}#${
      links[0]!.runId
    }: the logs could not be read. Continuing without them.`;
    if ("failed" in prepared) return unread;
    // The token is narrowed to the run's repository, so only its runs are read.
    const own = links.filter((link) =>
      link.fullName.toLowerCase() ===
        prepared.authority.displayName.toLowerCase()
    );
    if (own.length === 0) return undefined;
    try {
      const token = await mintInstallationToken(
        registration,
        tokenAuthorityOf(
          prepared.authority,
          prepared.generation,
          prepared.credentials,
        ),
        ACTIONS_PERMISSIONS,
        signal,
      );
      if (token.kind === "refused") {
        return `GitHub Actions run ${own[0]!.fullName}#${own[0]!.runId}: the ` +
          "logs were not read because the GitHub connection refused the " +
          "Actions read permission. Continuing without them.";
      }
      const texts: string[] = [];
      for (const link of own.slice(0, 2)) {
        const result = await readFailingJobsContext(registration.github, {
          token: token.token,
          run: link,
          signal,
        });
        if (result.kind === "refused") {
          forgetFailedToken(
            registration,
            prepared.connectionId,
            token.token,
            new Error("actions logs refused"),
            signal,
          );
        }
        texts.push(result.text);
      }
      return texts.join("\n\n");
    } catch (error) {
      if (signal.aborted) throw error;
      return unread;
    }
  };
}
