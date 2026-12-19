import { z } from "zod";
import {
  GITHUB_API_ORIGIN,
  readJson,
  REQUEST_TIMEOUT_MS,
  type Transport,
} from "../../github-transport.ts";
import type { ConnectedMergeBaseReader } from "../../../projects/connected-source.ts";

const MAX_COMPARE_BYTES = 33_554_432;

const CompareResponseSchema = z.object({
  merge_base_commit: z.object({
    sha: z.string().regex(/^[0-9a-f]{40}$/).describe(
      "Full commit id of the newest commit both compared commits share.",
    ),
  }).describe("The newest commit both compared commits share."),
}).describe(
  "The part of GitHub's commit comparison that names the merge base.",
);

export function createGitHubMergeBaseReader(
  fetcher: typeof fetch = fetch,
): ConnectedMergeBaseReader {
  const transport: Transport = {
    fetch: fetcher,
    timeoutMs: REQUEST_TIMEOUT_MS,
  };
  return async (repository, commits, signal) => {
    const { body } = await readJson(
      transport,
      `${GITHUB_API_ORIGIN}/repos/${encodeURIComponent(repository.owner)}/${
        encodeURIComponent(repository.name)
      }/compare/${commits.base}...${commits.head}?per_page=1`,
      {
        method: "GET",
        expectedStatus: 200,
        absentStatuses: [404],
        classify: "token",
        authorization: `Bearer ${repository.token}`,
        maxBytes: MAX_COMPARE_BYTES,
      },
      signal,
    );
    const parsed = CompareResponseSchema.safeParse(body);
    return parsed.success ? parsed.data.merge_base_commit.sha : null;
  };
}
