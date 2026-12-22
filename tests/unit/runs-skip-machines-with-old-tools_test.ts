import { test } from "node:test";
import {
  assert,
  assertEquals,
  assertFalse,
  assertRejects,
  assertStringIncludes,
} from "../helpers/assert.ts";
import type { PgTransactionClient } from "@bakery/persistence";
import {
  reportedToolVersion,
  RepositoryProfileConfigSchema,
  toolVersionShortfalls,
  versionIsAtLeast,
} from "../../packages/contracts/src/repository-profile-config.ts";
import { RepositoryObservedProfileConfigSchema } from "../../packages/contracts/src/repository-inspection.ts";
import { createClaimsRepository } from "../../packages/persistence/src/claims.ts";
import {
  jobToolShortfalls,
  loadRepositoryToolRequirements,
  REPOSITORY_REQUIREMENT_PAGE_SIZE,
  TOOL_VERSION_CHECK_PREFIX,
  toolVersionBlockers,
} from "../../packages/persistence/src/tool-versions.ts";
import { checkRows } from "../../apps/web/src/pages/machine-checks.ts";

const HOST_ID = "00000000-0000-4000-8000-0000000000a1";
const ORGANIZATION_ID = "00000000-0000-4000-8000-0000000000b1";
const JOB_ID = "00000000-0000-4000-8000-0000000000c1";
const ADMISSION_REACHED = "ADMISSION_REACHED";

const NEEDS_GIT_2_40 = [{ tool: "git", minimumVersion: "2.40" }];

const BASE_PROFILE = {
  schemaVersion: 1,
  workflow: { kind: "fixed" },
  branches: { base: "main", allowedPatterns: ["bakery/*"] },
  worktree: { root: "work" },
};

function jobInputNeeding(toolRequirements: unknown) {
  return {
    instructions: "Fix the bug.",
    repositoryProfile: { config: { ...BASE_PROFILE, toolRequirements } },
  };
}

test("a repository profile can state the minimum tool versions it needs", () => {
  const parsed = RepositoryProfileConfigSchema.parse({
    ...BASE_PROFILE,
    toolRequirements: NEEDS_GIT_2_40,
  });
  assertEquals(parsed.toolRequirements, NEEDS_GIT_2_40);
  assertEquals(
    RepositoryProfileConfigSchema.parse(BASE_PROFILE).toolRequirements,
    undefined,
  );
});

test("an observed profile keeps the repository's minimum tool versions", () => {
  const shape = RepositoryObservedProfileConfigSchema.shape;
  assert("toolRequirements" in shape);
});

test("a profile refuses a tool listed twice or a version that is not dotted numbers", () => {
  assertFalse(
    RepositoryProfileConfigSchema.safeParse({
      ...BASE_PROFILE,
      toolRequirements: [...NEEDS_GIT_2_40, ...NEEDS_GIT_2_40],
    }).success,
  );
  assertFalse(
    RepositoryProfileConfigSchema.safeParse({
      ...BASE_PROFILE,
      toolRequirements: [{ tool: "git", minimumVersion: "latest" }],
    }).success,
  );
  assertFalse(
    RepositoryProfileConfigSchema.safeParse({
      ...BASE_PROFILE,
      toolRequirements: [],
    }).success,
  );
});

test("versions compare by number, part by part", () => {
  assertFalse(versionIsAtLeast("2.34.1", "2.40"));
  assert(versionIsAtLeast("2.55", "2.40"));
  assert(versionIsAtLeast("2.40", "2.40.0"));
  assert(versionIsAtLeast("2.40.1", "2.40"));
  assert(versionIsAtLeast("10.0", "9.9"));
  assertEquals(reportedToolVersion("git version 2.34.1"), "2.34.1");
  assertEquals(
    reportedToolVersion("git version 2.39.3 (Apple Git-146)"),
    "2.39.3",
  );
  assertEquals(reportedToolVersion("no version here"), null);
});

test("git 2.34 falls short of a repository that needs git 2.40, git 2.55 does not", () => {
  const oldGit = [{ tool: "git", version: "2.34.1" }];
  const newGit = [{ tool: "git", version: "2.55" }];
  assertEquals(toolVersionShortfalls(NEEDS_GIT_2_40, oldGit), [
    { tool: "git", minimumVersion: "2.40", reportedVersion: "2.34.1" },
  ]);
  assertEquals(toolVersionShortfalls(NEEDS_GIT_2_40, newGit), []);
  assertEquals(toolVersionShortfalls(NEEDS_GIT_2_40, []), []);
});

test("a job's frozen repository profile decides which machines fall short", () => {
  const input = jobInputNeeding(NEEDS_GIT_2_40);
  assertEquals(
    jobToolShortfalls(input, [{ tool: "git", version: "2.34.1" }]).length,
    1,
  );
  assertEquals(
    jobToolShortfalls(input, [{ tool: "git", version: "2.55" }]),
    [],
  );
  assertEquals(
    jobToolShortfalls({ instructions: "No profile." }, [
      { tool: "git", version: "2.34.1" },
    ]),
    [],
  );
});

function claimTransaction(reportedGit: string | null, jobInput: unknown) {
  const issued: string[] = [];
  let fetched = false;
  const answer = (rows: unknown[]) => Promise.resolve({ rows });
  const transaction = {
    query: (sql: string) => {
      issued.push(sql);
      if (sql.includes("bakery.worker_components")) {
        return answer(
          reportedGit === null
            ? []
            : [{ component_key: "git", actual_version: reportedGit }],
        );
      }
      if (sql.includes("fetch forward 1 from claim_candidates")) {
        if (fetched) return answer([]);
        fetched = true;
        return answer([{
          id: JOB_ID,
          action: "harness.implement",
          requirements: { capabilities: [] },
          input: jobInput,
          current_checkpoints: [],
          agent_config: {},
          skill_refs: [],
          context_inputs: [],
          agent_version_id: null,
          billing: null,
          installation_reservation_id: null,
          current_fence: "0",
          agent_session_id: null,
          acts_for_principal_id: null,
          acts_for_principal_type: null,
          original_traceparent: null,
          run_step_id: null,
          written_folder_id: null,
          run_holder_host_id: null,
        }]);
      }
      if (
        [
          "declare claim_candidates",
          "pg_advisory_xact_lock_shared",
          "organization_spend_settings",
          "savepoint claim_candidate",
          "close claim_candidates",
        ].some((known) => sql.includes(known))
      ) {
        return answer([]);
      }
      return Promise.reject(new Error(ADMISSION_REACHED));
    },
  } as unknown as PgTransactionClient;
  return { transaction, issued };
}

function dispatchTo(reportedGit: string | null, jobInput: unknown) {
  const { transaction, issued } = claimTransaction(reportedGit, jobInput);
  const repository = createClaimsRepository(
    transaction,
    {
      host: {
        id: HOST_ID,
        organizationId: ORGANIZATION_ID,
        capabilities: ["git"],
        os: "linux",
      },
    } as unknown as Parameters<typeof createClaimsRepository>[1],
  );
  const found = repository.findClaimableJob({
    organizationId: ORGANIZATION_ID,
    requestedCapabilities: ["git"],
    supportedActions: undefined,
    metadata: { requestId: "request", traceId: "trace" },
    principalId: null,
  });
  return { found, issued };
}

test("dispatch does not choose a machine with git 2.34 for a repository that needs git 2.40", async () => {
  const { found, issued } = dispatchTo(
    "2.34.1",
    jobInputNeeding(NEEDS_GIT_2_40),
  );
  assertEquals(await found, null);
  assert(issued.some((sql) => sql.includes("close claim_candidates")));
});

test("dispatch carries on to admission on a machine with git 2.55", async () => {
  const { found } = dispatchTo("2.55", jobInputNeeding(NEEDS_GIT_2_40));
  await assertRejects(() => found, Error, ADMISSION_REACHED);
});

test("dispatch is not held back for a repository that states no minimum", async () => {
  const { found } = dispatchTo("2.34.1", { instructions: "Fix the bug." });
  await assertRejects(() => found, Error, ADMISSION_REACHED);
});

test("the machine page names the tool and both versions when runs skip it", () => {
  const web = {
    repository: "acme/web",
    config: { toolRequirements: NEEDS_GIT_2_40 },
  };
  const blockers = toolVersionBlockers(
    [web, { repository: "acme/docs", config: {} }],
    [{ tool: "git", version: "2.34.1" }],
  );
  assertEquals(blockers, [{
    checkId: `${TOOL_VERSION_CHECK_PREFIX}git:acme/web`,
    reason:
      "Runs for acme/web skip this machine: it has git 2.34.1, but the repository needs git 2.40 or newer.",
  }]);
  const rows = checkRows([], blockers);
  assertEquals(rows.length, 1);
  assertEquals(rows[0]?.result, "fail");
  assertStringIncludes(rows[0]?.reason ?? "", "git 2.34.1");
  assertStringIncludes(rows[0]?.reason ?? "", "git 2.40 or newer");
  assertEquals(
    toolVersionBlockers([web], [{ tool: "git", version: "2.55" }]),
    [],
  );
});

type StoredRepository = { owner: string; name: string; config: unknown };

function repositoryStore(repositories: readonly StoredRepository[]) {
  const pageQueries: unknown[][] = [];
  const isAfter = (
    repository: StoredRepository,
    owner: string,
    name: string,
  ) =>
    repository.owner > owner ||
    (repository.owner === owner && repository.name > name);
  const transaction = {
    query: (_sql: string, params: unknown[]) => {
      pageQueries.push(params);
      const [organizationId, afterOwner, afterName, limit] = params as [
        string,
        string | null,
        string | null,
        number,
      ];
      const rows = organizationId !== ORGANIZATION_ID ? [] : repositories
        .filter((repository) =>
          afterOwner === null ||
          isAfter(repository, afterOwner, afterName ?? "")
        )
        .slice(0, limit);
      return Promise.resolve({ rows });
    },
  } as unknown as PgTransactionClient;
  return { transaction, pageQueries };
}

test("the machine page names every repository that states a minimum, past the first page", async () => {
  const count = REPOSITORY_REQUIREMENT_PAGE_SIZE * 2 + 22;
  const repositories = Array.from({ length: count }, (_, index) => ({
    owner: "acme",
    name: `repo-${String(index).padStart(3, "0")}`,
    config: { toolRequirements: NEEDS_GIT_2_40 },
  }));
  const { transaction, pageQueries } = repositoryStore(repositories);
  const loaded = await loadRepositoryToolRequirements(
    transaction,
    ORGANIZATION_ID,
  );
  assertEquals(loaded.length, count);
  assertEquals(
    loaded.map((entry) => entry.repository),
    repositories.map((repository) => `acme/${repository.name}`),
  );
  assertEquals(pageQueries.length, 3);
  assertEquals(pageQueries[1]?.slice(1, 3), [
    "acme",
    `repo-${String(REPOSITORY_REQUIREMENT_PAGE_SIZE - 1).padStart(3, "0")}`,
  ]);
  const blockers = toolVersionBlockers(loaded, [
    { tool: "git", version: "2.34.1" },
  ]);
  assertEquals(blockers.length, count);
  assertEquals(
    blockers.at(-1)?.checkId,
    `${TOOL_VERSION_CHECK_PREFIX}git:acme/repo-${
      String(count - 1).padStart(3, "0")
    }`,
  );
});
