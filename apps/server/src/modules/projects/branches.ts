import type { ActionContext } from "@bakery/contracts/action-registry";
import type { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import type { z } from "zod";
import { requireWorkTransaction } from "../work/work-transaction.ts";
import {
  type ConnectedBranch,
  type ConnectedRepositoryDependencies,
  type ConnectedTokenMint,
  findConnectedRepository,
} from "./connected-source.ts";
import { fetchedByNetworkStage, type NetworkStage } from "./network-stage.ts";

type BranchListInput = z.output<typeof contractSchemas.RepositoryBranchList>;

type BranchSource = {
  mint: ConnectedTokenMint;
  owner: string;
  name: string;
  query: string;
};

type BranchPage = z.output<typeof contractSchemas["Page<RepositoryBranch>"]>;

const DEFAULT_LIMIT = 50;
const BRANCH_WINDOW = 100;

function branchQuery(input: BranchListInput): string {
  return input.query?.trim() ?? "";
}

export function createRepositoryBranchesStage(
  dependencies: ConnectedRepositoryDependencies,
): NetworkStage<BranchSource | null, ConnectedBranch[]> {
  return {
    async prepare(context, input) {
      const { transaction, organizationId } = requireWorkTransaction(context);
      const listed = input as BranchListInput;
      const source = await findConnectedRepository(
        transaction,
        organizationId,
        listed.id,
      );
      if (
        !source || !dependencies.prepareToken || !dependencies.listBranches
      ) return null;
      return {
        mint: await dependencies.prepareToken(transaction, source),
        owner: source.owner,
        name: source.name,
        query: branchQuery(listed),
      };
    },
    async fetch(source, context) {
      const listBranches = dependencies.listBranches;
      if (source === null || listBranches === undefined) return [];
      const token = await source.mint(context.signal);
      return await listBranches(
        { token, owner: source.owner, name: source.name },
        { query: source.query, limit: BRANCH_WINDOW },
        context.signal,
      );
    },
  };
}

export function createListRepositoryBranches() {
  return async (
    context: ActionContext,
    input: BranchListInput,
  ): Promise<BranchPage> => {
    const { transaction, organizationId } = requireWorkTransaction(context);
    const repository = (await transaction.query<{ defaultBranch: string }>(
      `select default_branch as "defaultBranch" from bakery.repositories
        where organization_id = $1 and id = $2`,
      [organizationId, input.id],
    )).rows[0];
    if (!repository) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
    const query = branchQuery(input);
    const found = fetchedByNetworkStage<ConnectedBranch[]>(context);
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
