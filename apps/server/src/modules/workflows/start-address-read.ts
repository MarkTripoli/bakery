import type { z } from "zod";
import type { ActionContext } from "@bakery/contracts/action-registry";
import type { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import { WorkflowStartsSchema } from "@bakery/contracts/workflow-starts";
import { requireWorkTransaction } from "../work/work-transaction.ts";
import {
  startAddressPaths,
  startAddressToken,
  startSigningSecret,
} from "./start-address.ts";

type AddressInput = z.output<typeof contractSchemas.WorkflowStartAddressGet>;
type Address = z.output<typeof contractSchemas.WorkflowStartAddress>;

export function createStartAddressHandler(
  secret: string,
  publicBaseUrl: string,
): (context: ActionContext, input: AddressInput) => Promise<Address> {
  const origin = publicBaseUrl.replace(/\/+$/, "");
  return async (context, input) => {
    const { transaction, organizationId } = requireWorkTransaction(context);
    const found = await transaction.query<
      { enabled: boolean; starts: unknown }
    >(
      `select definition.enabled, version.starts
         from bakery.workflow_definitions definition
         left join bakery.workflow_versions version
           on version.organization_id = definition.organization_id
          and version.id = definition.active_version_id
        where definition.organization_id = $1 and definition.id = $2`,
      [organizationId, input.id],
    );
    const row = found.rows[0];
    if (row === undefined) {
      throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
    }
    const named = {
      organizationId,
      workflowId: input.id,
      startId: input.startId,
      key: input.key,
    };
    const paths = startAddressPaths(
      input.id,
      input.startId,
      startAddressToken(secret, named),
    );
    const live = row.enabled &&
      WorkflowStartsSchema.catch([]).parse(row.starts ?? []).some((start) =>
        start.id === input.startId &&
        (start.on.kind === "webhook" || start.on.kind === "form") &&
        start.on.key === input.key
      );
    return {
      webhookUrl: origin + paths.hook,
      formUrl: origin + paths.formPage,
      signingSecret: startSigningSecret(secret, named),
      live,
    };
  };
}
