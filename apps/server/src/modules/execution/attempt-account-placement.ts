import type { Context } from "hono";
import { contractSchemas } from "@bakery/contracts/contracts";
import {
  permittedAccountPlacement,
  readJobKeyScope,
} from "@bakery/persistence/model-key-coverage";
import { jsonResponse } from "./http.ts";
import { withLiveAttemptLease } from "./model-key.ts";
import type { ExecutionRouteOptions } from "./shared.ts";

export async function workerAttemptAccountPlacementRoute(
  context: Context,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const placementId = await withLiveAttemptLease(
    context,
    options,
    async (transaction, identity, attempt) => {
      const choice = await permittedAccountPlacement(
        transaction,
        attempt.organization_id,
        identity.host.id,
        await readJobKeyScope(
          transaction,
          attempt.organization_id,
          attempt.job_id,
        ),
      );
      return choice.ok ? choice.placementId : null;
    },
  );
  const response = jsonResponse(
    contractSchemas.WorkerAttemptAccountPlacement.parse({ placementId }),
    200,
  );
  response.headers.set("Cache-Control", "no-store");
  return response;
}
