import type { PgTransactionClient } from "../../platform/database.ts";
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
import {
  connectionIdFor,
  readRegistrationAuthority,
  tokenAuthorityOf,
} from "./pull-request-registration.ts";

const READ_DEADLINE_MS = 20_000;
const ACTIONS_PERMISSIONS = { metadata: "read", actions: "read" } as const;

/**
 * Text for the plan step's input about the failing GitHub Actions run the
 * task links, or undefined when it links none this run can read. Never throws
 * for a GitHub refusal or outage: those become a plain statement in the text.
 */
export type FailingRunContextReader = (
  transaction: PgTransactionClient,
  input: { organizationId: string; runId: string },
) => Promise<string | undefined>;

export function createFailingRunContextReader(
  registration: ReconcileDependencies,
): FailingRunContextReader {
  return async (transaction, input) => {
    const run = (await transaction.query<{
      task_id: string;
      repository_id: string | null;
      title: string;
      description: string;
    }>(
      `select run.task_id, run.repository_id, task.title, task.description
         from bakery.workflow_runs run
         join bakery.tasks task
           on task.organization_id = run.organization_id
          and task.id = run.task_id
        where run.organization_id = $1 and run.id = $2`,
      [input.organizationId, input.runId],
    )).rows[0];
    if (run === undefined || run.repository_id === null) return undefined;
    const links = linkedActionsRuns(`${run.title}\n${run.description}`);
    if (links.length === 0) return undefined;
    const signal = AbortSignal.timeout(READ_DEADLINE_MS);
    try {
      const connectionId = await connectionIdFor(
        transaction,
        input.organizationId,
        run.repository_id,
      );
      const generation = registration.broker.generation(connectionId);
      const authority = await readRegistrationAuthority(
        transaction,
        input.organizationId,
        run.task_id,
        { repositoryId: run.repository_id, runId: input.runId },
        connectionId,
        false,
      );
      const credentials = await readAppCredentials(transaction);
      // The token is narrowed to the run's repository, so only its runs are read.
      const own = links.filter((link) =>
        link.fullName.toLowerCase() === authority.displayName.toLowerCase()
      );
      if (own.length === 0) return undefined;
      const token = await mintInstallationToken(
        registration,
        tokenAuthorityOf(authority, generation, credentials),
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
            connectionId,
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
      return `GitHub Actions run ${links[0]!.fullName}#${links[0]!.runId}: ` +
        "the logs could not be read. Continuing without them.";
    }
  };
}
