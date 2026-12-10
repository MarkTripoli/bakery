import type {
  ApiFailure,
  ApiResult,
  BakeryApiClient,
  RepositoryPreviewCommandResponse,
} from "../../api/client.ts";

const REPOSITORY_ID = "00000000-0000-4000-8000-0000000000c1";
const STAMP = "2026-12-01T12:00:00.000Z";

export type PreviewCommandStoryScenario =
  | "default"
  | "custom"
  | "none"
  | "unreadable"
  | "unseen"
  | "error"
  | "offline";

export type PreviewCommandStoryWrite = "saved" | "conflict" | "down";

export const storyPreviewCommand = (
  scenario: PreviewCommandStoryScenario,
): RepositoryPreviewCommandResponse => {
  const base = {
    repositoryId: REPOSITORY_ID,
    version: 1,
    command: null,
    commandSource: "default" as const,
    defaultCommand: "pnpm dev",
    defaultSource: "package.json" as const,
    defaultReadable: true,
    defaultObservedAt: STAMP as string | null,
    port: null,
    updatedAt: null,
    updatedByName: null,
  };
  switch (scenario) {
    case "custom":
      return {
        ...base,
        version: 2,
        command: "pnpm --filter web dev",
        commandSource: "custom",
        port: 5173,
        updatedAt: STAMP,
        updatedByName: "Ada Lovelace",
      };
    case "none":
    case "unreadable":
    case "unseen":
      return {
        ...base,
        commandSource: "none",
        defaultCommand: null,
        defaultSource: null,
        defaultReadable: scenario === "none",
        defaultObservedAt: scenario === "unseen" ? null : STAMP,
      };
    default:
      return base;
  }
};

const problem = (status: number): ApiFailure => ({
  kind: "problem",
  problem: {
    type: "https://bakery.example/problems/story",
    title: "Problem",
    detail: "Problem.",
    status,
    code: status >= 500 ? "INTERNAL" : "PRECONDITION_FAILED",
    retryable: status >= 500,
    requestId: "story-request",
    traceId: "story-trace",
  },
} as ApiFailure);

const readOf = (
  scenario: PreviewCommandStoryScenario,
): Promise<ApiResult<RepositoryPreviewCommandResponse>> => {
  switch (scenario) {
    case "error":
      return Promise.resolve({ ok: false, error: problem(500) });
    case "offline":
      return new Promise(() => undefined);
    default:
      return Promise.resolve({ ok: true, data: storyPreviewCommand(scenario) });
  }
};

export const previewCommandApi = (
  scenario: PreviewCommandStoryScenario,
  write: PreviewCommandStoryWrite = "saved",
): BakeryApiClient => {
  const api: Pick<
    BakeryApiClient,
    "getRepositoryPreviewCommand" | "putRepositoryPreviewCommand"
  > = {
    getRepositoryPreviewCommand: () => readOf(scenario),
    putRepositoryPreviewCommand: () =>
      Promise.resolve(
        write === "saved"
          ? { ok: true, data: storyPreviewCommand("custom") }
          : { ok: false, error: problem(write === "down" ? 500 : 412) },
      ),
  };
  return api as unknown as BakeryApiClient;
};
