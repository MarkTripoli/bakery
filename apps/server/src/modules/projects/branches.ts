import type { ActionContext } from "@bakery/contracts/action-registry";
import type { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import type { z } from "zod";
import { requireWorkTransaction } from "../work/work-transaction.ts";
import {
  type ConnectedBranch,
  type ConnectedRepositoryDependencies,
  findConnectedRepository,
} from "./connected-source.ts";

type BranchPage = z.output<typeof contractSchemas["Page<RepositoryBranch>"]>;

const DEFAULT_LIMIT = 50;
const BRANCH_WINDOW = 100;

export function createListRepositoryBranches(
  dependencies: ConnectedRepositoryDependencies,
) {
  return async (
    context: ActionContext,
    input: z.output<typeof contractSchemas.RepositoryBranchList>,
  ): Promise<BranchPage> => {
    const { transaction, organizationId } = requireWorkTransaction(context);
    const repository = (await transaction.query<{ defaultBranch: string }>(
      `select default_branch as "defaultBranch" from bakery.repositories
        where organization_id = $1 and id = $2`,
      [organizationId, input.id],
    )).rows[0];
    if (!repository) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
    const query = input.query?.trim() ?? "";
    const source = await findConnectedRepository(
      transaction,
      organizationId,
      input.id,
    );
    const found: ConnectedBranch[] =
      source && dependencies.readToken && dependencies.listBranches
        ? await dependencies.listBranches(
          {
            token: await dependencies.readToken(
              transaction,
              source,
              context.signal,
            ),
            owner: source.owner,
            name: source.name,
          },
          { query, limit: BRANCH_WINDOW },
          context.signal,
        )
        : [];
    const defaultBranch = repository.defaultBranch;
    const head = found.find((branch) => branch.name === defaultBranch);
    const defaultMatches = defaultBranch.toLowerCase().includes(
      query.toLowerCase(),
    );
    const others = found.filter((branch) => branch.name !== defaultBranch)
      .sort((left, right) =>
        (right.committedAt ?? "").localeCompare(left.committedAt ?? "")
      )
      .slice(0, input.limit ?? DEFAULT_LIMIT);
    return {
      items: [
        ...(defaultMatches
          ? [{
            name: defaultBranch,
            isDefault: true,
            committedAt: head?.committedAt ?? null,
          }]
          : []),
        ...others.map((branch) => ({
          name: branch.name,
          isDefault: false,
          committedAt: branch.committedAt,
        })),
      ],
      nextCursor: null,
    };
  };
}
