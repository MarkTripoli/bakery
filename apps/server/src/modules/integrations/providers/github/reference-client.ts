import { z } from "zod";
import { StandardError } from "@bakery/contracts/http";
import {
  GITHUB_API_ORIGIN,
  readJson,
  REQUEST_TIMEOUT_MS,
  type Transport,
} from "../../github-transport.ts";
import { RepositoryFullNameSchema } from "../../github-app.ts";

export const REFERENCE_PAGE_SIZE = 100;
const MAX_ITEM_BYTES = 1_048_576;
const MAX_PAGE_BYTES = 8_388_608;
const ABSENT_STATUSES = [301, 308, 404, 410] as const;

const Login = z.object({
  login: z.string().describe("Login of the GitHub account."),
}).nullable().describe("Author of a GitHub item.");

const Labels = z.array(
  z.union([
    z.string().describe("Label name."),
    z.object({ name: z.string().describe("Label name.") }).describe(
      "One label.",
    ),
  ]).describe("A label, by name or as an object."),
).describe("Labels on the item.");

const Body = z.string().nullish().describe(
  "Markdown text; null or absent when empty.",
);

const IssueSchema = z.object({
  title: z.string().describe("Title of the issue."),
  state: z.string().describe("Open or closed."),
  body: Body,
  user: Login.describe("Who opened it; null for a deleted account."),
  labels: Labels,
  comments: z.number().int().nonnegative().describe("Number of comments."),
  pull_request: z.object({}).nullish().describe(
    "Present when the number belongs to a pull request.",
  ),
}).describe("The part of one GitHub issue a task reference reads.");

const PullRequestSchema = z.object({
  title: z.string().describe("Title of the pull request."),
  state: z.string().describe("Open or closed."),
  merged: z.boolean().optional().describe("Whether it was merged."),
  draft: z.boolean().optional().describe("Whether it is a draft."),
  body: Body,
  user: Login.describe("Who opened it; null for a deleted account."),
  base: z.object({ ref: z.string().describe("Target branch.") }).describe(
    "Target of the pull request.",
  ),
  head: z.object({
    ref: z.string().describe("Source branch."),
    sha: z.string().describe("Newest commit of the source branch."),
  }).describe("Source of the pull request."),
  changed_files: z.number().int().nonnegative().optional().describe(
    "Number of changed files.",
  ),
}).describe("The part of one GitHub pull request a task reference reads.");

const CommentsSchema = z.array(
  z.object({
    body: Body,
    user: Login.describe("Who wrote it; null for a deleted account."),
    created_at: z.string().describe("When it was written."),
    path: z.string().optional().describe(
      "File a review comment is on; absent on a conversation comment.",
    ),
    line: z.number().int().nullish().describe(
      "Line a review comment is on, when GitHub still places it.",
    ),
  }).describe("One comment."),
).describe("One page of comments, oldest first.");

const FilesSchema = z.array(
  z.object({
    filename: z.string().describe("Path of the changed file."),
    status: z.string().describe("How the file changed."),
    additions: z.number().int().describe("Added lines."),
    deletions: z.number().int().describe("Removed lines."),
    patch: z.string().optional().describe(
      "Unified diff; absent for a binary or very large file.",
    ),
  }).describe("One changed file."),
).describe("One page of a pull request's changed files.");

const RepositorySchema = z.object({
  id: z.number().int().positive().describe("Numeric repository id."),
  description: z.string().nullish().describe("Short description."),
  default_branch: z.string().describe("Default branch name."),
  archived: z.boolean().optional().describe("Whether it is archived."),
  language: z.string().nullish().describe("Main programming language."),
}).describe("The part of one GitHub repository a task reference reads.");

const ReadmeSchema = z.object({
  content: z.string().describe("File bytes as base64."),
  encoding: z.literal("base64").describe("How content is encoded."),
}).describe("The repository's README file.");

const EntriesSchema = z.array(
  z.object({
    name: z.string().describe("Entry name."),
    type: z.string().describe("File, directory, symlink or submodule."),
  }).describe("One entry of the repository root."),
).describe("The repository root listing.");

export type GitHubReferenceItem = Readonly<
  { token: string; fullName: string; number: number }
>;

export type GitHubReferenceRepository = Readonly<
  { token: string; fullName: string }
>;

export function createGitHubReferenceClient(
  fetcher: typeof fetch = fetch,
  options: { requestTimeoutMs?: number } = {},
) {
  const transport: Transport = {
    fetch: fetcher,
    timeoutMs: options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS,
  };

  async function get<T extends z.ZodTypeAny>(
    repository: GitHubReferenceRepository,
    suffix: string,
    schema: T,
    maxBytes: number,
    signal: AbortSignal,
  ): Promise<z.output<T> | null> {
    const [owner, name] = RepositoryFullNameSchema.parse(repository.fullName)
      .split("/");
    const { body, status } = await readJson(
      transport,
      `${GITHUB_API_ORIGIN}/repos/${encodeURIComponent(owner)}/${
        encodeURIComponent(name)
      }${suffix}`,
      {
        method: "GET",
        expectedStatus: 200,
        absentStatuses: ABSENT_STATUSES,
        classify: "token",
        authorization: `Bearer ${repository.token}`,
        maxBytes,
      },
      signal,
    );
    if (status !== 200) return null;
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new StandardError({ code: "DEPENDENCY_UNAVAILABLE" });
    }
    return parsed.data;
  }

  const page = `?per_page=${REFERENCE_PAGE_SIZE}`;

  return {
    issue: (item: GitHubReferenceItem, signal: AbortSignal) =>
      get(
        item,
        `/issues/${item.number}`,
        IssueSchema,
        MAX_ITEM_BYTES,
        signal,
      ),
    issueComments: (item: GitHubReferenceItem, signal: AbortSignal) =>
      get(
        item,
        `/issues/${item.number}/comments${page}`,
        CommentsSchema,
        MAX_PAGE_BYTES,
        signal,
      ),
    pullRequest: (item: GitHubReferenceItem, signal: AbortSignal) =>
      get(
        item,
        `/pulls/${item.number}`,
        PullRequestSchema,
        MAX_ITEM_BYTES,
        signal,
      ),
    pullRequestFiles: (item: GitHubReferenceItem, signal: AbortSignal) =>
      get(
        item,
        `/pulls/${item.number}/files${page}`,
        FilesSchema,
        MAX_PAGE_BYTES,
        signal,
      ),
    reviewComments: (item: GitHubReferenceItem, signal: AbortSignal) =>
      get(
        item,
        `/pulls/${item.number}/comments${page}`,
        CommentsSchema,
        MAX_PAGE_BYTES,
        signal,
      ),
    repository: (
      repository: GitHubReferenceRepository,
      signal: AbortSignal,
    ) => get(repository, "", RepositorySchema, MAX_ITEM_BYTES, signal),
    readme: (repository: GitHubReferenceRepository, signal: AbortSignal) =>
      get(repository, "/readme", ReadmeSchema, MAX_PAGE_BYTES, signal),
    rootEntries: (
      repository: GitHubReferenceRepository,
      signal: AbortSignal,
    ) => get(repository, "/contents", EntriesSchema, MAX_PAGE_BYTES, signal),
  };
}

export type GitHubReferenceClient = ReturnType<
  typeof createGitHubReferenceClient
>;
