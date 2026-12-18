import { test } from "node:test";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import { createGitHubBranchLister } from "../../apps/server/src/modules/integrations/providers/github/branch-list.ts";

const repository = { token: "ghs_branch_token", owner: "acme", name: "shop" };

function answering(body: unknown, requests: Request[] = []): typeof fetch {
  return (input, init) => {
    requests.push(new Request(input, init));
    return Promise.resolve(Response.json(body));
  };
}

test("the branch search asks GitHub's GraphQL API with the installation token and returns each branch with its newest commit and its date", async () => {
  const requests: Request[] = [];
  const lister = createGitHubBranchLister(answering({
    data: {
      repository: {
        refs: {
          nodes: [
            {
              name: "main",
              target: {
                oid: "a".repeat(40),
                committedDate: "2026-02-01T10:00:00Z",
              },
            },
            { name: "empty", target: null },
          ],
        },
      },
    },
  }, requests));
  const branches = await lister(
    repository,
    { query: "ma", limit: 100 },
    new AbortController().signal,
  );
  assertEquals(branches, [
    {
      name: "main",
      committedAt: "2026-02-01T10:00:00Z",
      headSha: "a".repeat(40),
    },
    { name: "empty", committedAt: null, headSha: null },
  ]);
  assertEquals(requests.length, 1);
  assertEquals(requests[0].method, "POST");
  assertEquals(requests[0].url, "https://api.github.com/graphql");
  assertEquals(
    requests[0].headers.get("authorization"),
    "Bearer ghs_branch_token",
  );
  const sent = await requests[0].json();
  assertEquals(sent.variables, {
    owner: "acme",
    name: "shop",
    first: 100,
    query: "ma",
  });
});

test("an empty search text is sent as no search and an unreadable repository lists nothing", async () => {
  const requests: Request[] = [];
  const lister = createGitHubBranchLister(
    answering({ data: { repository: null } }, requests),
  );
  assertEquals(
    await lister(
      repository,
      { query: "", limit: 50 },
      new AbortController().signal,
    ),
    [],
  );
  assertEquals((await requests[0].json()).variables.query, null);
});

test("an answer that is not the expected shape is a dependency outage", async () => {
  const lister = createGitHubBranchLister(answering({ errors: [{}] }));
  const error = await assertRejects(
    () =>
      lister(
        repository,
        { query: "", limit: 50 },
        new AbortController().signal,
      ),
    StandardError,
  );
  assertEquals(error.code, "DEPENDENCY_UNAVAILABLE");
});
