import { z } from "zod";
import {
  type DataMigration,
  runDataMigrationBatch,
} from "../../../../platform/data-migrate.ts";

const BATCH_SIZE = 1_000;

const UnownedAccountSchema = z.object({
  id: z.string().uuid().describe(
    "Provider account that predates owner_principal_id or kind.",
  ),
  owner: z.string().uuid().nullable().describe(
    "Person who owns the account: the requester of the earliest completed sign-in that names it, else the organization's longest-standing Admin; null when neither exists.",
  ),
  kind: z.enum(["subscription", "api_key"]).describe(
    "api_key when a placement of the account signs in with a key held in Bakery's secrets store, subscription for any sign-in kept on a machine.",
  ),
}).strict().describe(
  "Provider account row with the owner and kind its existing records name.",
);

type UnownedAccount = z.infer<typeof UnownedAccountSchema>;

async function ownBatch(
  connection: Parameters<DataMigration["run"]>[0],
  beforeCommit?: () => Promise<void>,
): Promise<number> {
  return await runDataMigrationBatch(
    connection,
    async (transaction) => {
      const rawRows = await transaction<UnownedAccount[]>`
        select account.id,
               coalesce(
                 account.owner_principal_id,
                 (select attempt.requesting_principal_id
                    from bakery.worker_provider_auth_attempts as attempt
                   where attempt.organization_id = account.organization_id
                     and attempt.state = 'completed'
                     and attempt.result ->> 'accountId' = account.id::text
                   order by attempt.completed_at, attempt.created_at, attempt.id
                   limit 1),
                 (select membership.principal_id
                    from bakery.organization_memberships as membership
                   where membership.organization_id = account.organization_id
                     and membership.role = 'admin'
                   order by (membership.status = 'active') desc,
                            membership.joined_at, membership.principal_id
                   limit 1)
               ) as owner,
               coalesce(
                 account.kind,
                 case when exists (
                   select 1 from bakery.worker_provider_bindings as binding
                    where binding.organization_id = account.organization_id
                      and binding.model_provider_account_id = account.id
                      and binding.auth_mode = 'api_secret'
                 ) then 'api_key' else 'subscription' end
               ) as kind
        from bakery.model_provider_accounts as account
        where account.owner_principal_id is null or account.kind is null
        order by account.id
        for update of account
        limit ${BATCH_SIZE}
      `;
      for (const rawRow of rawRows) {
        const row = UnownedAccountSchema.parse(rawRow);
        if (row.owner === null) {
          throw new Error(`MODEL_PROVIDER_ACCOUNT_OWNER_UNRESOLVED:${row.id}`);
        }
        await transaction`
          update bakery.model_provider_accounts
          set owner_principal_id = ${row.owner}, kind = ${row.kind}
          where id = ${row.id}
            and (owner_principal_id is null or kind is null)
        `;
      }
      return rawRows.length;
    },
    beforeCommit,
  );
}

export const modelProviderAccountOwnerBackfill: DataMigration = {
  version: "0387_model_provider_account_owner",
  source: new URL(import.meta.url),
  async run(connection, options): Promise<boolean> {
    for (let batch = 0; batch < options.maxBatches; batch += 1) {
      if (await ownBatch(connection, options.beforeCommit) === 0) {
        return true;
      }
    }
    return false;
  },
};
