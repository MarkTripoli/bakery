import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import type {
  ApiFailure,
  RepositoryResponse,
  RunCreate,
  SafeProblem,
} from "../../apps/web/src/api/client.ts";
import {
  type CurrentProfileApi,
  refusedForStaleProfile,
  runOnCurrentProfile,
} from "../../apps/web/src/pages/stale-profile-start.ts";

const organizationId = "00000000-0000-4000-8000-000000000001";
const repositoryId = "00000000-0000-4000-8000-0000000000b1";
const cachedProfileId = "00000000-0000-4000-8000-000000000021";
const currentProfileId = "00000000-0000-4000-8000-000000000022";

const startOnCachedProfile: RunCreate = {
  presetId: "fixed-coding",
  repositoryProfileId: cachedProfileId,
  executionMode: "repository",
  request: "Keep the request.",
};

function conflict(reason: string): ApiFailure {
  const problem: SafeProblem = {
    type: "about:blank",
    title: "State conflict",
    status: 409,
    code: "STATE_CONFLICT",
    retryable: false,
    detail: "",
    requestId: "request",
    traceId: "trace",
    reason,
  };
  return { kind: "problem", problem };
}

const staleProfileRefusal = conflict("repository_profile_mismatch");

type RepositoryRead = Awaited<ReturnType<CurrentProfileApi["getRepository"]>>;

function repositoryApi(
  answer: ApiFailure | { activeProfileId: string | null },
) {
  const reads: unknown[] = [];
  const api: CurrentProfileApi = {
    getRepository: (options) => {
      reads.push(options);
      const read: RepositoryRead = "kind" in answer
        ? { ok: false, error: answer }
        : { ok: true, data: answer as unknown as RepositoryResponse };
      return Promise.resolve(read);
    },
  };
  return { api, reads };
}

test("a start refused for a cached profile that is no longer current starts again on the current profile", async () => {
  const { api, reads } = repositoryApi({ activeProfileId: currentProfileId });
  const again = await runOnCurrentProfile(api, {
    organizationId,
    repositoryId,
    run: startOnCachedProfile,
    failure: staleProfileRefusal,
  });
  assertEquals(again, {
    ...startOnCachedProfile,
    repositoryProfileId: currentProfileId,
  });
  assertEquals(reads, [{ organizationId, id: repositoryId }]);
});

test("a stale profile whose current profile cannot be read leaves the refusal for the person to answer", async () => {
  for (
    const answer of [
      { kind: "network" } as const,
      { activeProfileId: null },
    ]
  ) {
    const { api } = repositoryApi(answer);
    assertEquals(
      await runOnCurrentProfile(api, {
        organizationId,
        repositoryId,
        run: startOnCachedProfile,
        failure: staleProfileRefusal,
      }),
      null,
    );
  }
});

test("a refusal for the profile that is already current is not sent again", async () => {
  const { api } = repositoryApi({
    activeProfileId: cachedProfileId.toUpperCase(),
  });
  assertEquals(
    await runOnCurrentProfile(api, {
      organizationId,
      repositoryId,
      run: startOnCachedProfile,
      failure: staleProfileRefusal,
    }),
    null,
  );
});

test("other refusals and runs without a profile never read the repository", async () => {
  const cloudRun: RunCreate = {
    presetId: "fixed-coding",
    executionMode: "cloud_only",
  };
  for (
    const [run, failure, repository] of [
      [
        startOnCachedProfile,
        conflict("repository_profile_not_current"),
        repositoryId,
      ],
      [startOnCachedProfile, { kind: "network" } as const, repositoryId],
      [cloudRun, staleProfileRefusal, repositoryId],
      [startOnCachedProfile, staleProfileRefusal, null],
    ] as const
  ) {
    const { api, reads } = repositoryApi({ activeProfileId: currentProfileId });
    assertEquals(
      await runOnCurrentProfile(api, {
        organizationId,
        repositoryId: repository,
        run,
        failure,
      }),
      null,
    );
    assertEquals(reads.length, 0);
  }
});

test("only a profile mismatch conflict counts as a stale profile", () => {
  assertEquals(refusedForStaleProfile(staleProfileRefusal), true);
  assertEquals(
    refusedForStaleProfile(conflict("source_policy_changed")),
    false,
  );
  assertEquals(
    refusedForStaleProfile({ kind: "invalid-response", status: 409 }),
    false,
  );
});
