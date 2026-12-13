import { type Context } from "hono";
import {
  CODING_AGENT_COMPONENT_KEYS,
  type CodingAgentKey,
} from "@bakery/contracts/coding-agents";
import { contractSchemas } from "@bakery/contracts/contracts";
import { noStoreJsonResponse } from "./machines.ts";
import {
  HOLDS_BAKERY_SIGN_IN_SQL,
  SIGNED_OUT_PROBLEM,
} from "@bakery/persistence/model-key-coverage";
import type { ExecutionRouteOptions } from "./shared.ts";
import { workerTransaction } from "./shared.ts";

export const WORKER_PLACEMENTS_MAX = 500;

const AGENT_BY_COMPONENT: ReadonlyMap<string, CodingAgentKey> = new Map(
  Object.entries(CODING_AGENT_COMPONENT_KEYS).map(([agentKey, component]) => [
    component,
    agentKey as CodingAgentKey,
  ]),
);

type PlacementRow = {
  id: string;
  componentKey: string;
  authGeneration: number;
  enabled: boolean;
  signedOut: boolean;
};

export async function listWorkerProviderPlacements(
  context: Context,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const rows = await workerTransaction(
    options.database,
    context.req.raw.headers,
    async (transaction, identity) =>
      (await transaction.query<PlacementRow>(
        `select id, component_key as "componentKey",
                auth_generation as "authGeneration", enabled,
                coalesce(safe_problem = $4, false) and not exists (
                  select 1 from bakery.worker_provider_auth_attempts attempt
                  where attempt.worker_provider_binding_id = binding.id
                    and attempt.state in ('pending', 'challenge_issued')
                ) as "signedOut"
         from bakery.worker_provider_bindings binding
         where organization_id = $1 and worker_host_id = $2
           and component_key = any($3::text[])
           and ${HOLDS_BAKERY_SIGN_IN_SQL}
         order by id asc
         limit $5`,
        [
          identity.host.organization_id,
          identity.host.id,
          [...AGENT_BY_COMPONENT.keys()],
          SIGNED_OUT_PROBLEM,
          WORKER_PLACEMENTS_MAX,
        ],
      )).rows,
  );
  const list = contractSchemas.WorkerProviderPlacementList.parse({
    placements: rows.map((row) => ({
      id: row.id,
      agentKey: AGENT_BY_COMPONENT.get(row.componentKey),
      authGeneration: row.authGeneration,
      enabled: row.enabled,
      signedOut: row.signedOut,
    })),
  });
  return noStoreJsonResponse(list, 200);
}
