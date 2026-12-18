import { z } from "zod";
import { StandardError } from "@bakery/contracts/http";
import {
  GITHUB_API_ORIGIN,
  readJson,
  REQUEST_TIMEOUT_MS,
  type Transport,
} from "../../github-transport.ts";
import type { ConnectedBranchLister } from "../../../projects/connected-source.ts";

const MAX_RESPONSE_BYTES = 1_048_576;

const BRANCHES_QUERY =
  `query($owner: String!, $name: String!, $first: Int!, $query: String) {
  repository(owner: $owner, name: $name) {
    refs(refPrefix: "refs/heads/", first: $first, query: $query) {
      nodes { name target { ... on Commit { oid committedDate } } }
    }
  }
}`;

const BranchesResponseSchema = z.object({
  data: z.object({
    repository: z.object({
      refs: z.object({
        nodes: z.array(
          z.object({
            name: z.string().describe("Branch name without refs/heads/."),
            target: z.object({
              oid: z.string().optional().describe(
                "Commit id the branch points to.",
              ),
              committedDate: z.string().optional().describe(
                "When the newest commit of the branch was made.",
              ),
            }).nullable().describe("The commit the branch points to."),
          }).describe("One branch."),
        ).describe("Branches matching the search."),
      }).describe("The repository's branch references."),
    }).nullable().describe("The repository; null when it cannot be read."),
  }).describe("The GraphQL data."),
}).describe("GitHub's answer to the branch search.");

export function createGitHubBranchLister(
  fetcher: typeof fetch = fetch,
): ConnectedBranchLister {
  const transport: Transport = {
    fetch: fetcher,
    timeoutMs: REQUEST_TIMEOUT_MS,
  };
  return async (repository, search, signal) => {
    const { body } = await readJson(
      transport,
      `${GITHUB_API_ORIGIN}/graphql`,
      {
        method: "POST",
        expectedStatus: 200,
        classify: "token",
        authorization: `Bearer ${repository.token}`,
        maxBytes: MAX_RESPONSE_BYTES,
        body: {
          query: BRANCHES_QUERY,
          variables: {
            owner: repository.owner,
            name: repository.name,
            first: search.limit,
            query: search.query === "" ? null : search.query,
          },
        },
      },
      signal,
    );
    const parsed = BranchesResponseSchema.safeParse(body);
    if (!parsed.success) {
      throw new StandardError({ code: "DEPENDENCY_UNAVAILABLE" });
    }
    return (parsed.data.data.repository?.refs.nodes ?? []).map((node) => ({
      name: node.name,
      committedAt: node.target?.committedDate ?? null,
      headSha: node.target?.oid ?? null,
    }));
  };
}
