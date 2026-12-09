import type {
  ApiFailure,
  ApiResult,
  BakeryApiClient,
  RepositoryCheckHostsResponse,
  RepositoryResponse,
} from "../../api/client.ts";

export const STORY_ORGANIZATION_ID = "00000000-0000-4000-8000-0000000000a1";
const REPOSITORY_ID = "00000000-0000-4000-8000-0000000000c1";
const STAMP = "2026-12-01T12:00:00.000Z";

export const storyRepository = (archived = false): RepositoryResponse => ({
  id: REPOSITORY_ID,
  applicationId: "00000000-0000-4000-8000-0000000000d1",
  slug: "api-service",
  integrationConnectionId: "00000000-0000-4000-8000-0000000000e1",
  providerRepoId: "5001",
  owner: "acme",
  name: "api-service",
  defaultBranch: "main",
  activeProfileId: null,
  nextProfileRevision: 1,
  archivedAt: archived ? STAMP : null,
  createdAt: STAMP,
  updatedAt: STAMP,
  version: 1,
});

const entry = (
  host: string,
  foundIn: string | null,
): RepositoryCheckHostsResponse["hosts"][number] =>
  foundIn === null
    ? {
      host,
      source: "added",
      foundIn: null,
      addedByName: "Ada Lovelace",
      addedAt: STAMP,
    }
    : { host, source: "default", foundIn, addedByName: null, addedAt: null };

export const storyHosts = (
  overrides: Partial<RepositoryCheckHostsResponse> = {},
): RepositoryCheckHostsResponse => ({
  repositoryId: REPOSITORY_ID,
  version: 2,
  hosts: [
    entry("jsr.io", "deno.json"),
    entry("registry.npmjs.org", "package.json"),
    entry("cdn.example.com", null),
  ],
  removedDefaults: ["npm.jsr.io"],
  defaultsReadable: true,
  updatedAt: STAMP,
  ...overrides,
});

export const manyStoryHosts = (count: number): RepositoryCheckHostsResponse =>
  storyHosts({
    hosts: Array.from(
      { length: count },
      (_, index) => entry(`host-${index + 1}.example.com`, null),
    ),
    removedDefaults: [],
  });

export type HostsStoryScenario =
  | "ready"
  | "empty"
  | "unreadable"
  | "error"
  | "offline";

export type HostsStoryWrite = "saved" | "refused" | "conflict";

const problem = (
  status: number,
  extra: Partial<Extract<ApiFailure, { kind: "problem" }>["problem"]> = {},
): ApiFailure => ({
  kind: "problem",
  problem: {
    type: "about:blank",
    title: "Problem",
    status,
    code: "PROBLEM",
    retryable: false,
    detail: "Problem",
    requestId: "request",
    traceId: "trace",
    ...extra,
  },
});

const readOf = (
  scenario: HostsStoryScenario,
  hosts: RepositoryCheckHostsResponse,
): Promise<ApiResult<RepositoryCheckHostsResponse>> => {
  switch (scenario) {
    case "empty":
      return Promise.resolve({
        ok: true,
        data: storyHosts({
          version: 1,
          hosts: [],
          removedDefaults: [],
          updatedAt: null,
        }),
      });
    case "unreadable":
      return Promise.resolve({
        ok: true,
        data: storyHosts({
          version: 1,
          hosts: [],
          removedDefaults: [],
          defaultsReadable: false,
          updatedAt: null,
        }),
      });
    case "error":
      return Promise.resolve({ ok: false, error: problem(500) });
    case "offline":
      return new Promise(() => undefined);
    case "ready":
      return Promise.resolve({ ok: true, data: hosts });
  }
};

const writeOf = (
  write: HostsStoryWrite,
  hosts: readonly string[],
): ApiResult<RepositoryCheckHostsResponse> => {
  switch (write) {
    case "refused":
      return {
        ok: false,
        error: problem(422, {
          issueCodes: ["check_host_invalid"],
          issues: [{
            path: `/hosts/${Math.max(0, hosts.length - 1)}`,
            message: "Not a public host name.",
          }],
        }),
      };
    case "conflict":
      return { ok: false, error: problem(412) };
    case "saved":
      return { ok: true, data: storyHosts() };
  }
};

export const storyApi = (
  scenario: HostsStoryScenario,
  write: HostsStoryWrite = "saved",
  hosts: RepositoryCheckHostsResponse = storyHosts(),
): BakeryApiClient => {
  const api: Pick<
    BakeryApiClient,
    "getRepositoryCheckHosts" | "putRepositoryCheckHosts"
  > = {
    getRepositoryCheckHosts: () => readOf(scenario, hosts),
    putRepositoryCheckHosts: (options) =>
      Promise.resolve(writeOf(write, options.hosts)),
  };
  return api as unknown as BakeryApiClient;
};
