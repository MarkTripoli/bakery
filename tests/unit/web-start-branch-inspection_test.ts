import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { inspectStartBranch } from "../../apps/web/src/pages/start-branch-inspection.ts";

const record = (status: string, profileId: string | null) => ({
  id: "onboarding-1",
  repositoryId: "repository-1",
  jobId: "job-1",
  status,
  profileId,
  observationId: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const problem = (reason: string, code = "STATE_CONFLICT") => ({
  ok: false as const,
  error: {
    kind: "problem" as const,
    problem: { code, reason, title: code },
  },
});

function fakeApi(
  start: unknown,
  reads: readonly unknown[],
) {
  const sent: unknown[] = [];
  let read = 0;
  return {
    sent,
    api: {
      startRepositoryOnboarding: (options: unknown) => {
        sent.push(options);
        return Promise.resolve(start);
      },
      getRepositoryOnboarding: () => Promise.resolve(reads[read++]),
    } as unknown as Parameters<typeof inspectStartBranch>[0],
  };
}

const input = {
  organizationId: "organization-1",
  repositoryId: "repository-1",
  branch: "feature/start-here",
  alive: () => true,
  wait: () => Promise.resolve(),
};

test("a branch check polls until the profile is published and returns it", async () => {
  const { api, sent } = fakeApi(
    { ok: true, data: record("queued", null) },
    [
      { ok: true, data: record("running", null) },
      { ok: true, data: record("completed", "profile-9") },
    ],
  );
  assertEquals(await inspectStartBranch(api, input), {
    ok: true,
    profileId: "profile-9",
  });
  assertEquals(
    (sent[0] as { branch: string }).branch,
    "feature/start-here",
  );
});

test("a refusal the server names reaches the form as that reason", async () => {
  const { api } = fakeApi(problem("branch_not_found"), []);
  assertEquals(await inspectStartBranch(api, input), {
    ok: false,
    refusal: "branch_not_found",
  });
});

test("a non-admin is told only an admin can start from a branch", async () => {
  const { api } = fakeApi(problem("denied", "AUTH_FORBIDDEN"), []);
  assertEquals(await inspectStartBranch(api, input), {
    ok: false,
    refusal: "forbidden",
  });
});

test("a failed or canceled inspection is a plain failure", async () => {
  for (const status of ["failed", "canceled"]) {
    const { api } = fakeApi({ ok: true, data: record(status, null) }, []);
    assertEquals(await inspectStartBranch(api, input), {
      ok: false,
      refusal: "failed",
    });
  }
});

test("a check that never finishes gives up", async () => {
  const running = { ok: true, data: record("running", null) };
  const { api } = fakeApi(running, Array.from({ length: 200 }, () => running));
  assertEquals(await inspectStartBranch(api, input), {
    ok: false,
    refusal: "timeout",
  });
});
