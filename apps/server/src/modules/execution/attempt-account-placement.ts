import type { Context } from "hono";
import {
  CODING_AGENT_COMPONENT_KEYS,
  isCodingAgentKey,
} from "@bakery/contracts/coding-agents";
import { contractSchemas } from "@bakery/contracts/contracts";
import { readJobKeyScope } from "@bakery/persistence/model-key-coverage";
import { jsonResponse } from "./http.ts";
import { withLiveAttemptLease } from "./model-key.ts";
import { SIGNED_OUT_PROBLEM } from "./provider-placements.ts";
import type { ExecutionRouteOptions } from "./shared.ts";

export async function workerAttemptAccountPlacementRoute(
  context: Context,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const placementId = await withLiveAttemptLease(
    context,
    options,
    async (transaction, identity, attempt) => {
      const job = await readJobKeyScope(
        transaction,
        attempt.organization_id,
        attempt.job_id,
      );
      if (
        job === null || !job.requesterActive || job.harness === null ||
        !isCodingAgentKey(job.harness)
      ) return null;
      const rows = await transaction.query<{ id: string }>(
        `select binding.id
           from bakery.worker_provider_bindings binding
           join bakery.model_provider_accounts account
             on account.organization_id = binding.organization_id
            and account.id = binding.model_provider_account_id
          where binding.organization_id = $1
            and binding.worker_host_id = $2
            and binding.component_key = $3
            and binding.enabled
            and binding.safe_problem is distinct from $4
            and account.owner_principal_id = $5
          order by binding.id asc
          limit 1`,
        [
          attempt.organization_id,
          identity.host.id,
          CODING_AGENT_COMPONENT_KEYS[job.harness],
          SIGNED_OUT_PROBLEM,
          job.requestedBy,
        ],
      );
      return rows.rows[0]?.id ?? null;
    },
  );
  const response = jsonResponse(
    contractSchemas.WorkerAttemptAccountPlacement.parse({ placementId }),
    200,
  );
  response.headers.set("Cache-Control", "no-store");
  return response;
}
