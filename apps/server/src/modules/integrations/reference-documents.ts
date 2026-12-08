import { boundImplementInstructions } from "@bakery/contracts/workflow-presets";
import {
  type GitHubReferenceClient,
  type GitHubReferenceItem,
  type GitHubReferenceRepository,
  REFERENCE_PAGE_SIZE,
} from "./github-reference-client.ts";
import { GitHubReadFailure } from "./github-transport.ts";

export const REFERENCE_BODY_MAX = 40_000;
export const REFERENCE_COMMENT_MAX = 4_000;
export const REFERENCE_PATCH_MAX = 8_000;
export const REFERENCE_PATCHES_MAX = 80_000;
export const REFERENCE_README_MAX = 20_000;
export const REFERENCE_DOCUMENT_MAX = 200_000;
const TITLE_MAX = 500;

export type ReferenceDocument = Readonly<
  { title: string; state: string | null; document: string }
>;

type Comments = NonNullable<
  Awaited<ReturnType<GitHubReferenceClient["issueComments"]>>
>;

const cut = boundImplementInstructions;

const oneLine = (value: string, max: number) =>
  cut(value.replace(/\s+/g, " ").trim(), max);

const author = (user: { login: string } | null) => user?.login ?? "ghost";

const NAME_MAX = 500;

function fenced(language: string, text: string): string[] {
  const longest = Math.max(
    3,
    ...Array.from(text.matchAll(/~+/g), ([run]) => run.length),
  );
  const fence = "~".repeat(longest + 1);
  return [`${fence}${language}`, text, fence];
}

const section = (
  heading: string,
  text: string,
) => [`## ${heading}`, "", text, ""];

async function optional<T>(
  read: Promise<T | null>,
  signal: AbortSignal,
): Promise<T | null> {
  try {
    return await read;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof GitHubReadFailure && error.kind === "rate_limited") {
      throw error;
    }
    return null;
  }
}

function comments(heading: string, found: Comments | null): string[] {
  if (found === null) return section(heading, "These could not be read.");
  if (found.length === 0) return section(heading, "None.");
  const lines = [`## ${heading}`, ""];
  if (found.length === REFERENCE_PAGE_SIZE) {
    lines.push(`Only the first ${REFERENCE_PAGE_SIZE} are included.`, "");
  }
  for (const comment of found) {
    const place = comment.path === undefined
      ? ""
      : ` on ${oneLine(comment.path, NAME_MAX)}${
        comment.line ? ` line ${comment.line}` : ""
      }`;
    lines.push(
      `### ${author(comment.user)}, ${comment.created_at}${place}`,
      "",
      cut(comment.body ?? "", REFERENCE_COMMENT_MAX),
      "",
    );
  }
  return lines;
}

const finished = (
  title: string,
  state: string | null,
  lines: readonly string[],
): ReferenceDocument => ({
  title: oneLine(title, TITLE_MAX),
  state,
  document: cut(lines.join("\n"), REFERENCE_DOCUMENT_MAX),
});

export async function issueDocument(
  client: GitHubReferenceClient,
  item: GitHubReferenceItem,
  issue: NonNullable<Awaited<ReturnType<GitHubReferenceClient["issue"]>>>,
  withContent: boolean,
  signal: AbortSignal,
): Promise<ReferenceDocument> {
  if (!withContent) return finished(issue.title, issue.state, []);
  const found = issue.comments === 0
    ? []
    : await optional(client.issueComments(item, signal), signal);
  const labels = issue.labels.map((label) =>
    oneLine(typeof label === "string" ? label : label.name, NAME_MAX)
  );
  return finished(issue.title, issue.state, [
    `Title: ${oneLine(issue.title, TITLE_MAX)}`,
    `State: ${issue.state}`,
    `Opened by: ${author(issue.user)}`,
    `Labels: ${labels.length === 0 ? "none" : labels.join(", ")}`,
    "",
    ...section("Body", cut(issue.body ?? "", REFERENCE_BODY_MAX)),
    ...comments("Comments", found),
  ]);
}

function changedFiles(
  files: Awaited<ReturnType<GitHubReferenceClient["pullRequestFiles"]>>,
  total: number | undefined,
): string[] {
  if (files === null) {
    return section("Changed files", "These could not be read.");
  }
  const lines = ["## Changed files", ""];
  if (total !== undefined && total > files.length) {
    lines.push(`${files.length} of ${total} files are included.`, "");
  }
  let room = REFERENCE_PATCHES_MAX;
  for (const file of files) {
    lines.push(
      `### ${
        oneLine(file.filename, NAME_MAX)
      } (${file.status}, +${file.additions} -${file.deletions})`,
      "",
    );
    if (file.patch === undefined) {
      lines.push("No diff is available for this file.", "");
      continue;
    }
    const size = Math.min(file.patch.length, REFERENCE_PATCH_MAX);
    if (size > room) {
      lines.push("Diff left out to keep this file readable.", "");
      continue;
    }
    room -= size;
    lines.push(...fenced("diff", cut(file.patch, REFERENCE_PATCH_MAX)), "");
  }
  return lines;
}

export async function pullRequestDocument(
  client: GitHubReferenceClient,
  item: GitHubReferenceItem,
  withContent: boolean,
  signal: AbortSignal,
): Promise<ReferenceDocument | null> {
  const pull = await client.pullRequest(item, signal);
  if (pull === null) return null;
  const state = pull.merged ? "merged" : pull.draft ? "draft" : pull.state;
  if (!withContent) return finished(pull.title, state, []);
  const [files, reviews, conversation] = await Promise.all([
    optional(client.pullRequestFiles(item, signal), signal),
    optional(client.reviewComments(item, signal), signal),
    optional(client.issueComments(item, signal), signal),
  ]);
  return finished(pull.title, state, [
    `Title: ${oneLine(pull.title, TITLE_MAX)}`,
    `State: ${state}`,
    `Opened by: ${author(pull.user)}`,
    `Branches: ${pull.head.ref} into ${pull.base.ref}`,
    `Head commit: ${pull.head.sha}`,
    "",
    ...section("Description", cut(pull.body ?? "", REFERENCE_BODY_MAX)),
    ...changedFiles(files, pull.changed_files),
    ...comments("Review comments", reviews),
    ...comments("Conversation", conversation),
  ]);
}

export async function repositoryDocument(
  client: GitHubReferenceClient,
  repository: GitHubReferenceRepository,
  withContent: boolean,
  signal: AbortSignal,
): Promise<ReferenceDocument | null> {
  const found = await client.repository(repository, signal);
  if (found === null) return null;
  const state = found.archived ? "archived" : null;
  const title = found.description || repository.fullName;
  if (!withContent) return finished(title, state, []);
  const [readme, entries] = await Promise.all([
    optional(client.readme(repository, signal), signal),
    optional(client.rootEntries(repository, signal), signal),
  ]);
  return finished(title, state, [
    `Repository: ${repository.fullName}`,
    `Description: ${oneLine(found.description ?? "none", TITLE_MAX)}`,
    `Default branch: ${found.default_branch}`,
    `Main language: ${found.language ?? "unknown"}`,
    "",
    "This is a summary. The repository itself is not checked out in this step.",
    "",
    ...section(
      "Top level",
      entries === null ? "This could not be read." : entries.map((entry) => {
        const name = oneLine(entry.name, NAME_MAX);
        return entry.type === "dir" ? `${name}/` : name;
      }).join("\n"),
    ),
    ...section(
      "README",
      readme === null
        ? "None could be read."
        : cut(decodeText(readme.content), REFERENCE_README_MAX),
    ),
  ]);
}

function decodeText(base64: string): string {
  const binary = atob(base64.replace(/\s+/g, ""));
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
