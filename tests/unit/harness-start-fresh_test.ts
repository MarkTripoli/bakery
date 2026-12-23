import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  claimCopyForRun,
  markRunSettled,
  releaseRunClaim,
  REPLACED_REFS_KEPT,
  startFreshFromPinnedBase,
} from "../../apps/worker/src/harness-common.ts";
import {
  jobAssignmentPayloadSchema,
  unfundedJobAssignmentPayloadSchema,
} from "../../packages/contracts/src/contracts.ts";
import { withRunIdentity } from "../../apps/server/src/modules/workflow-adapter/run-identity.ts";
import { runIdMatchesRun } from "../../packages/persistence/src/repository-admission.ts";
import { gitText, prepareScratchRepository } from "../helpers/harness.ts";
import { WorkerRequestError } from "../../apps/worker/src/client.ts";

const PREFIX = "TEST_HARNESS";
const ATTEMPT = "attempt-start-fresh";

const inputWith = (baseSha: unknown, startFresh: unknown = true) => ({
  startFresh,
  repositoryProfile: { baseSha },
});

async function commitEarlierChange(dir: string, notesPath: string) {
  await writeFile(notesPath, "an earlier Bakery-built change\n");
  await writeFile(`${dir}/built.txt`, "built by an earlier run\n");
  await gitText(dir, ["add", "-A"]);
  await gitText(dir, ["commit", "-m", "earlier run"]);
  return await gitText(dir, ["rev-parse", "HEAD"]);
}

function faultCode(
  outcome: Awaited<ReturnType<typeof startFreshFromPinnedBase>>,
) {
  return outcome !== null && outcome.status === "failed"
    ? outcome.fault.code
    : undefined;
}

test("a run that does not ask to start fresh leaves the copy alone", async () => {
  const repo = await prepareScratchRepository("start-fresh-off-");
  try {
    const earlier = await commitEarlierChange(repo.dir, repo.notesPath);
    const outcome = await startFreshFromPinnedBase(
      repo.dir,
      inputWith(repo.baseSha, false),
      ATTEMPT,
      PREFIX,
    );
    assertEquals(outcome, null);
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), earlier);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("starting fresh resets the copy to the pinned commit and keeps the earlier head under a ref", async () => {
  const repo = await prepareScratchRepository("start-fresh-reset-");
  try {
    const earlier = await commitEarlierChange(repo.dir, repo.notesPath);
    const outcome = await startFreshFromPinnedBase(
      repo.dir,
      inputWith(repo.baseSha),
      ATTEMPT,
      PREFIX,
    );
    assertEquals(outcome, null);
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), repo.baseSha);
    assertEquals(await gitText(repo.dir, ["status", "--porcelain"]), "");
    assertEquals(
      await gitText(repo.dir, ["ls-files", "built.txt"]),
      "",
    );
    assertEquals(
      await gitText(repo.dir, [
        "rev-parse",
        `refs/bakery/replaced/${ATTEMPT}`,
      ]),
      earlier,
    );
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("starting fresh keeps only the newest replaced refs and always the one it just wrote", async () => {
  const repo = await prepareScratchRepository("start-fresh-prune-");
  try {
    for (let index = 0; index < REPLACED_REFS_KEPT + 5; index += 1) {
      await gitText(repo.dir, [
        "update-ref",
        `refs/bakery/replaced/older-${index}`,
        repo.baseSha,
      ]);
    }
    await commitEarlierChange(repo.dir, repo.notesPath);
    await gitText(repo.dir, ["reset", "--hard", repo.baseSha]);
    const outcome = await startFreshFromPinnedBase(
      repo.dir,
      inputWith(repo.baseSha),
      ATTEMPT,
      PREFIX,
    );
    assertEquals(outcome, null);
    const kept = (await gitText(repo.dir, [
      "for-each-ref",
      "--format=%(refname)",
      "refs/bakery/replaced/",
    ])).split("\n").filter((ref) => ref !== "");
    assertEquals(kept.length, REPLACED_REFS_KEPT);
    assertEquals(kept.includes(`refs/bakery/replaced/${ATTEMPT}`), true);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("a pinned commit the copy does not have is refused and nothing changes", async () => {
  const repo = await prepareScratchRepository("start-fresh-missing-");
  try {
    const earlier = await commitEarlierChange(repo.dir, repo.notesPath);
    const outcome = await startFreshFromPinnedBase(
      repo.dir,
      inputWith("f".repeat(40)),
      ATTEMPT,
      PREFIX,
    );
    assertEquals(faultCode(outcome), "TEST_HARNESS_START_FRESH_BASE_MISSING");
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), earlier);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("a run that pins no commit is refused and nothing changes", async () => {
  const repo = await prepareScratchRepository("start-fresh-unpinned-");
  try {
    const earlier = await commitEarlierChange(repo.dir, repo.notesPath);
    const outcome = await startFreshFromPinnedBase(
      repo.dir,
      inputWith(null),
      ATTEMPT,
      PREFIX,
    );
    assertEquals(faultCode(outcome), "TEST_HARNESS_START_FRESH_NO_BASE");
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), earlier);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

const RUN = "6f1c2f1e-5b7a-4d47-9b8e-2a0c3d4e5f60";
const THIRD_RUN = "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f";
const OTHER_RUN = "0b9a8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";

const runInput = (baseSha: string, runId: string) => ({
  bakeryRunId: runId,
  repositoryProfile: { baseSha },
});

test("a run's first build starts from its pinned commit even when the copy holds another run's work", async () => {
  const repo = await prepareScratchRepository("start-fresh-first-build-");
  try {
    const earlier = await commitEarlierChange(repo.dir, repo.notesPath);
    const outcome = await startFreshFromPinnedBase(
      repo.dir,
      runInput(repo.baseSha, RUN),
      ATTEMPT,
      PREFIX,
    );
    assertEquals(outcome, null);
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), repo.baseSha);
    assertEquals(
      await gitText(repo.dir, ["rev-parse", `refs/bakery/replaced/${ATTEMPT}`]),
      earlier,
    );
    assertEquals(
      await gitText(repo.dir, ["rev-parse", `refs/bakery/owner/${RUN}^1`]),
      repo.baseSha,
    );
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("later steps of the same run keep building on that run's own work", async () => {
  const repo = await prepareScratchRepository("start-fresh-same-run-");
  try {
    await startFreshFromPinnedBase(
      repo.dir,
      runInput(repo.baseSha, RUN),
      ATTEMPT,
      PREFIX,
    );
    const own = await commitEarlierChange(repo.dir, repo.notesPath);
    const outcome = await startFreshFromPinnedBase(
      repo.dir,
      { ...runInput(repo.baseSha, RUN), startFresh: true },
      "attempt-later-phase",
      PREFIX,
    );
    assertEquals(outcome, null);
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), own);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("another run takes the copy back to its own pinned commit and the first run loses ownership", async () => {
  const repo = await prepareScratchRepository("start-fresh-other-run-");
  try {
    await startFreshFromPinnedBase(
      repo.dir,
      runInput(repo.baseSha, RUN),
      ATTEMPT,
      PREFIX,
    );
    const firstRunWork = await commitEarlierChange(repo.dir, repo.notesPath);
    const outcome = await startFreshFromPinnedBase(
      repo.dir,
      runInput(repo.baseSha, OTHER_RUN),
      "attempt-other-run",
      PREFIX,
    );
    assertEquals(outcome, null);
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), repo.baseSha);
    assertEquals(
      await gitText(repo.dir, [
        "rev-parse",
        "refs/bakery/replaced/attempt-other-run",
      ]),
      firstRunWork,
    );
    assertEquals(
      await gitText(repo.dir, [
        "for-each-ref",
        "--format=%(refname)",
        "refs/bakery/owner/",
      ]),
      `refs/bakery/owner/${OTHER_RUN}`,
    );
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("a pinned commit the copy lacks is not fetched from the copy's remote; the refusal names the command", async () => {
  const repo = await prepareScratchRepository("start-fresh-no-fetch-");
  const upstream = await mkdtemp(join(tmpdir(), "start-fresh-upstream-"));
  try {
    await gitText(upstream, ["clone", "--quiet", repo.dir, "."]);
    await gitText(upstream, [
      "config",
      "user.email",
      "bakery-test@bakery.local",
    ]);
    await gitText(upstream, ["config", "user.name", "Bakery Test"]);
    await writeFile(join(upstream, "later.txt"), "merged upstream later\n");
    await gitText(upstream, ["add", "later.txt"]);
    await gitText(upstream, ["commit", "--quiet", "-m", "later upstream"]);
    const later = await gitText(upstream, ["rev-parse", "HEAD"]);
    await gitText(repo.dir, ["remote", "add", "origin", upstream]);
    const outcome = await startFreshFromPinnedBase(
      repo.dir,
      runInput(later, RUN),
      ATTEMPT,
      PREFIX,
    );
    assertEquals(faultCode(outcome), "TEST_HARNESS_START_FRESH_BASE_MISSING");
    assertEquals(
      outcome !== null && outcome.status === "failed" &&
        outcome.fault.detail.includes(`fetch origin ${later}`),
      true,
    );
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), repo.baseSha);
    assertEquals(
      await gitText(repo.dir, ["cat-file", "-t", later]).catch(() => "absent"),
      "absent",
    );
  } finally {
    await rm(repo.dir, { recursive: true });
    await rm(upstream, { recursive: true });
  }
});

test("a run whose copy was taken over resumes from its own parked work", async () => {
  const repo = await prepareScratchRepository("start-fresh-parked-");
  try {
    await startFreshFromPinnedBase(
      repo.dir,
      runInput(repo.baseSha, RUN),
      ATTEMPT,
      PREFIX,
    );
    const firstRunWork = await commitEarlierChange(repo.dir, repo.notesPath);
    assertEquals(
      await startFreshFromPinnedBase(
        repo.dir,
        runInput(repo.baseSha, OTHER_RUN),
        "attempt-b",
        PREFIX,
      ),
      null,
    );
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), repo.baseSha);
    await writeFile(join(repo.dir, "other.txt"), "other run\n");
    await gitText(repo.dir, ["add", "other.txt"]);
    await gitText(repo.dir, ["commit", "--quiet", "-m", "other run"]);
    const otherRunWork = await gitText(repo.dir, ["rev-parse", "HEAD"]);
    assertEquals(
      await startFreshFromPinnedBase(
        repo.dir,
        runInput(repo.baseSha, RUN),
        "attempt-a-resumed",
        PREFIX,
      ),
      null,
    );
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), firstRunWork);
    assertEquals(
      await gitText(repo.dir, ["rev-parse", `refs/bakery/parked/${OTHER_RUN}`]),
      otherRunWork,
    );
    assertEquals(
      await gitText(repo.dir, [
        "for-each-ref",
        "--format=%(refname)",
        `refs/bakery/parked/${RUN}`,
      ]),
      "",
    );
    assertEquals(
      await startFreshFromPinnedBase(
        repo.dir,
        runInput(repo.baseSha, OTHER_RUN),
        "attempt-b-resumed",
        PREFIX,
      ),
      null,
    );
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), otherRunWork);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("releasing a claim leaves a newer claim of the same run in place", async () => {
  const repo = await prepareScratchRepository("start-fresh-claims-");
  try {
    const first = await claimCopyForRun(
      repo.dir,
      RUN,
      repo.baseSha,
      "attempt-1",
    );
    const second = await claimCopyForRun(
      repo.dir,
      RUN,
      repo.baseSha,
      "attempt-2",
    );
    assertEquals(first !== null && second !== null && first !== second, true);
    await releaseRunClaim(repo.dir, RUN, first!);
    assertEquals(
      await gitText(repo.dir, ["rev-parse", `refs/bakery/owner/${RUN}`]),
      second,
    );
    await releaseRunClaim(repo.dir, RUN, second!);
    assertEquals(
      await gitText(repo.dir, [
        "for-each-ref",
        "--format=%(refname)",
        "refs/bakery/owner/",
      ]),
      "",
    );
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("a copy with uncommitted or untracked work is refused and the work stays", async () => {
  const repo = await prepareScratchRepository("start-fresh-dirty-");
  try {
    const earlier = await commitEarlierChange(repo.dir, repo.notesPath);
    await writeFile(join(repo.dir, "built.txt"), "edited by hand\n");
    await writeFile(join(repo.dir, "untracked.txt"), "new by hand\n");
    const outcome = await startFreshFromPinnedBase(
      repo.dir,
      runInput(repo.baseSha, RUN),
      ATTEMPT,
      PREFIX,
    );
    assertEquals(faultCode(outcome), "TEST_HARNESS_START_FRESH_DIRTY");
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), earlier);
    assertEquals(
      await gitText(repo.dir, ["status", "--porcelain"]),
      "M built.txt\n?? untracked.txt",
    );
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("when the run cannot be recorded as the copy's owner the copy is left as it is", async () => {
  const repo = await prepareScratchRepository("start-fresh-unclaimed-");
  try {
    const earlier = await commitEarlierChange(repo.dir, repo.notesPath);
    await mkdir(join(repo.dir, ".git", "refs", "bakery"), { recursive: true });
    await writeFile(
      join(repo.dir, ".git", "refs", "bakery", "owner"),
      "not a ref directory\n",
    );
    const outcome = await startFreshFromPinnedBase(
      repo.dir,
      runInput(repo.baseSha, RUN),
      ATTEMPT,
      PREFIX,
    );
    assertEquals(faultCode(outcome), "TEST_HARNESS_START_FRESH_FAILED");
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), earlier);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("admission accepts only the job's own run id", () => {
  assertEquals(runIdMatchesRun({ bakeryRunId: RUN }, RUN), true);
  assertEquals(runIdMatchesRun({}, RUN), true);
  assertEquals(runIdMatchesRun({ bakeryRunId: OTHER_RUN }, RUN), false);
  assertEquals(runIdMatchesRun({ bakeryRunId: 7 }, RUN), false);
});

test("only repository harness jobs carry the run id", () => {
  const run = { startFresh: true, repository: true, runId: RUN };
  assertEquals(
    withRunIdentity({ a: 1 }, { ...run, action: "harness.implement" }),
    {
      a: 1,
      startFresh: true,
      bakeryRunId: RUN,
    },
  );
  assertEquals(
    withRunIdentity({ a: 1 }, { ...run, action: "harness.repair" }),
    {
      a: 1,
      bakeryRunId: RUN,
    },
  );
  assertEquals(
    withRunIdentity({ a: 1 }, { ...run, action: "quality.check" }),
    { a: 1 },
  );
  assertEquals(
    withRunIdentity({ a: 1 }, { ...run, action: "review.independent" }),
    { a: 1 },
  );
  assertEquals(
    withRunIdentity({ a: 1 }, {
      ...run,
      repository: false,
      action: "harness.implement",
    }),
    { a: 1, startFresh: true },
  );
});

test("a reset that fails leaves no owner ref, so the retry still starts from the pinned commit", async () => {
  const repo = await prepareScratchRepository("start-fresh-reset-fails-");
  const lock = join(repo.dir, ".git", "index.lock");
  try {
    await commitEarlierChange(repo.dir, repo.notesPath);
    await writeFile(lock, "");
    const failed = await startFreshFromPinnedBase(
      repo.dir,
      runInput(repo.baseSha, RUN),
      ATTEMPT,
      PREFIX,
    );
    assertEquals(faultCode(failed), "TEST_HARNESS_START_FRESH_FAILED");
    assertEquals(
      await gitText(repo.dir, [
        "for-each-ref",
        "--format=%(refname)",
        "refs/bakery/owner/",
      ]),
      "",
    );
    await rm(lock);
    const retried = await startFreshFromPinnedBase(
      repo.dir,
      runInput(repo.baseSha, RUN),
      "attempt-retry",
      PREFIX,
    );
    assertEquals(retried, null);
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), repo.baseSha);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("a claim that never reached its reset does not replace the run's parked work", async () => {
  const repo = await prepareScratchRepository("start-fresh-dead-claim-");
  try {
    await startFreshFromPinnedBase(
      repo.dir,
      runInput(repo.baseSha, RUN),
      ATTEMPT,
      PREFIX,
    );
    const firstRunWork = await commitEarlierChange(repo.dir, repo.notesPath);
    await startFreshFromPinnedBase(
      repo.dir,
      runInput(repo.baseSha, OTHER_RUN),
      "attempt-b",
      PREFIX,
    );
    await writeFile(join(repo.dir, "other.txt"), "other run\n");
    await gitText(repo.dir, ["add", "other.txt"]);
    await gitText(repo.dir, ["commit", "--quiet", "-m", "other run"]);
    const otherRunWork = await gitText(repo.dir, ["rev-parse", "HEAD"]);
    assertEquals(
      (await claimCopyForRun(repo.dir, RUN, repo.baseSha, "attempt-a-died")) !==
        null,
      true,
    );
    assertEquals(
      await startFreshFromPinnedBase(
        repo.dir,
        runInput(repo.baseSha, THIRD_RUN),
        "attempt-c",
        PREFIX,
      ),
      null,
    );
    assertEquals(
      await gitText(repo.dir, ["rev-parse", `refs/bakery/parked/${RUN}`]),
      firstRunWork,
    );
    assertEquals(
      await gitText(repo.dir, ["rev-parse", `refs/bakery/parked/${OTHER_RUN}`]),
      otherRunWork,
    );
    assertEquals(
      await startFreshFromPinnedBase(
        repo.dir,
        runInput(repo.baseSha, RUN),
        "attempt-a-resumed",
        PREFIX,
      ),
      null,
    );
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), firstRunWork);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("a paused older attempt cannot mark the run settled after a newer attempt reclaimed it", async () => {
  const repo = await prepareScratchRepository("start-fresh-stale-settle-");
  try {
    const older = await claimCopyForRun(
      repo.dir,
      RUN,
      repo.baseSha,
      "attempt-older",
    );
    const newer = await claimCopyForRun(
      repo.dir,
      RUN,
      repo.baseSha,
      "attempt-newer",
    );
    assertEquals(older !== null && newer !== null, true);
    assertEquals(await markRunSettled(repo.dir, RUN, newer ?? ""), true);
    const newerWork = await commitEarlierChange(repo.dir, repo.notesPath);
    assertEquals(await markRunSettled(repo.dir, RUN, older ?? ""), false);
    assertEquals(
      await gitText(repo.dir, ["rev-parse", `refs/bakery/settled/${RUN}`]),
      newer ?? "",
    );
    assertEquals(
      await startFreshFromPinnedBase(
        repo.dir,
        runInput(repo.baseSha, OTHER_RUN),
        "attempt-other",
        PREFIX,
      ),
      null,
    );
    assertEquals(
      await gitText(repo.dir, ["rev-parse", `refs/bakery/parked/${RUN}`]),
      newerWork,
    );
    assertEquals(
      await gitText(repo.dir, [
        "rev-parse",
        "refs/bakery/replaced/attempt-other",
      ]),
      newerWork,
    );
    assertEquals(
      await startFreshFromPinnedBase(
        repo.dir,
        runInput(repo.baseSha, RUN),
        "attempt-resumed",
        PREFIX,
      ),
      null,
    );
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), newerWork);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

const RUN_ID = "88888888-8888-4888-8888-888888888888";

function queuedAssignment(action: string, input: Record<string, unknown>) {
  return {
    action,
    requirements: {},
    input: withRunIdentity(input, {
      action,
      startFresh: action === "harness.implement",
      repository: true,
      runId: RUN_ID,
    }),
    currentCheckpoints: [],
    agentConfig: {},
    skillRefs: [],
    agentVersionId: "44444444-4444-4444-8444-444444444444",
    billing: null,
    installationReservationId: null,
  };
}

test("a queued repository harness job that carries its run id passes the assignment schema", () => {
  const assignments = [
    queuedAssignment("harness.implement", {
      repositoryId: "77777777-7777-4777-8777-777777777777",
      planArtifact: "66666666-6666-4666-8666-666666666666",
      instructions: "Build the phase.",
      phase: { number: 1, total: 1, title: "Add a shell option" },
    }),
    queuedAssignment("harness.repair", {
      repositoryId: "77777777-7777-4777-8777-777777777777",
      revision: "a".repeat(40),
      findings: [],
      failedChecks: [],
    }),
  ];
  for (const assignment of assignments) {
    assertEquals(assignment.input.bakeryRunId, RUN_ID);
    const parsed = unfundedJobAssignmentPayloadSchema.safeParse(assignment);
    assertEquals(parsed.success, true, JSON.stringify(parsed.error?.issues));
  }
});

test("a queued build job that carries its step time limit passes the assignment schema", () => {
  const assignment = {
    ...queuedAssignment("harness.implement", {}),
    input: withRunIdentity({
      repositoryId: "77777777-7777-4777-8777-777777777777",
      planArtifact: "66666666-6666-4666-8666-666666666666",
    }, {
      action: "harness.implement",
      startFresh: false,
      stepTimeLimitMs: 1_800_000,
      repository: true,
      runId: RUN_ID,
    }),
  };
  assertEquals(assignment.input.stepTimeLimitMs, 1_800_000);
  const parsed = unfundedJobAssignmentPayloadSchema.safeParse(assignment);
  assertEquals(parsed.success, true, JSON.stringify(parsed.error?.issues));
});

test("the assignment schema refuses a run id that is not a uuid", () => {
  const assignment = queuedAssignment("harness.implement", {
    repositoryId: "77777777-7777-4777-8777-777777777777",
    planArtifact: "66666666-6666-4666-8666-666666666666",
  });
  const parsed = jobAssignmentPayloadSchema.safeParse({
    ...assignment,
    input: { ...assignment.input, bakeryRunId: "not-a-run" },
  });
  assertEquals(parsed.success, false);
});

async function upstreamAhead(dir: string, commits: number) {
  const upstream = await mkdtemp(join(tmpdir(), "start-fresh-bundle-up-"));
  await gitText(upstream, ["clone", "--quiet", dir, "."]);
  await gitText(upstream, ["config", "user.email", "bakery-test@bakery.local"]);
  await gitText(upstream, ["config", "user.name", "Bakery Test"]);
  for (let index = 0; index < commits; index += 1) {
    await writeFile(join(upstream, `later-${index}.txt`), `later ${index}\n`);
    await gitText(upstream, ["add", "-A"]);
    await gitText(upstream, ["commit", "--quiet", "-m", `later ${index}`]);
  }
  return { upstream, later: await gitText(upstream, ["rev-parse", "HEAD"]) };
}

async function serverStyleBundle(upstream: string, sha: string, to: string) {
  const bare = await mkdtemp(join(tmpdir(), "start-fresh-bundle-srv-"));
  try {
    await gitText(bare, ["init", "--quiet", "--bare"]);
    await gitText(bare, [
      "fetch",
      "--quiet",
      "--no-tags",
      "--depth=1",
      `file://${upstream}`,
      sha,
    ]);
    await gitText(bare, ["bundle", "create", "--quiet", to, "FETCH_HEAD"]);
  } finally {
    await rm(bare, { recursive: true });
  }
}

test("a missing pinned commit is taken from the server's bundle and the reset goes ahead", async () => {
  const repo = await prepareScratchRepository("start-fresh-bundle-");
  const { upstream, later } = await upstreamAhead(repo.dir, 1);
  try {
    const asked: string[] = [];
    const outcome = await startFreshFromPinnedBase(
      repo.dir,
      runInput(later, RUN),
      ATTEMPT,
      PREFIX,
      async (sha, destination) => {
        asked.push(sha);
        await serverStyleBundle(upstream, sha, destination);
        return true;
      },
    );
    assertEquals(outcome, null);
    assertEquals(asked, [later]);
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), later);
    assertEquals(await gitText(repo.dir, ["status", "--porcelain"]), "");
    assertEquals(
      await gitText(repo.dir, ["rev-parse", "--is-shallow-repository"]),
      "false",
    );
    assertEquals(
      await gitText(repo.dir, ["rev-list", "--count", "HEAD"]),
      String(
        Number(await gitText(repo.dir, ["rev-list", "--count", "HEAD~1"])) + 1,
      ),
    );
  } finally {
    await rm(repo.dir, { recursive: true });
    await rm(upstream, { recursive: true });
  }
});

test("a bundled commit whose parent the copy lacks lands as a shallow boundary the copy can build on", async () => {
  const repo = await prepareScratchRepository("start-fresh-bundle-shallow-");
  const { upstream, later } = await upstreamAhead(repo.dir, 2);
  try {
    const outcome = await startFreshFromPinnedBase(
      repo.dir,
      runInput(later, RUN),
      ATTEMPT,
      PREFIX,
      async (sha, destination) => {
        await serverStyleBundle(upstream, sha, destination);
        return true;
      },
    );
    assertEquals(outcome, null);
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), later);
    assertEquals(
      await gitText(repo.dir, ["rev-parse", "--is-shallow-repository"]),
      "true",
    );
    await writeFile(join(repo.dir, "work.txt"), "built on the base\n");
    await gitText(repo.dir, ["add", "work.txt"]);
    await gitText(repo.dir, ["commit", "--quiet", "-m", "work"]);
    assertEquals(
      await gitText(repo.dir, ["rev-list", "--count", `${later}..HEAD`]),
      "1",
    );
    assertEquals(
      await gitText(repo.dir, ["diff", "--name-only", later, "HEAD"]),
      "work.txt",
    );
  } finally {
    await rm(repo.dir, { recursive: true });
    await rm(upstream, { recursive: true });
  }
});

test("when the server cannot supply the base the refusal stands and nothing changes", async () => {
  const repo = await prepareScratchRepository("start-fresh-bundle-refused-");
  const { upstream, later } = await upstreamAhead(repo.dir, 1);
  try {
    for (
      const supply of [
        () => Promise.resolve(false),
        () => Promise.reject(new Error("LEASE_FENCED")),
        async (_sha: string, destination: string) => {
          await writeFile(destination, "not a bundle\n");
          return true;
        },
        async (_sha: string, destination: string) => {
          await serverStyleBundle(upstream, repo.baseSha, destination);
          return true;
        },
      ]
    ) {
      const outcome = await startFreshFromPinnedBase(
        repo.dir,
        runInput(later, RUN),
        ATTEMPT,
        PREFIX,
        supply,
      );
      assertEquals(
        faultCode(outcome),
        "TEST_HARNESS_START_FRESH_BASE_MISSING",
      );
      assertEquals(
        outcome !== null && outcome.status === "failed" &&
          outcome.fault.detail.includes(`fetch origin ${later}`),
        true,
      );
      assertEquals(
        await gitText(repo.dir, ["rev-parse", "HEAD"]),
        repo.baseSha,
      );
      assertEquals(
        await gitText(repo.dir, ["cat-file", "-t", later]).catch(() =>
          "absent"
        ),
        "absent",
      );
    }
  } finally {
    await rm(repo.dir, { recursive: true });
    await rm(upstream, { recursive: true });
  }
});

test("a server refusal names its code and reason in the base-missing fault", async () => {
  const repo = await prepareScratchRepository("start-fresh-bundle-reason-");
  const { upstream, later } = await upstreamAhead(repo.dir, 1);
  try {
    const outcome = await startFreshFromPinnedBase(
      repo.dir,
      runInput(later, RUN),
      ATTEMPT,
      PREFIX,
      () =>
        Promise.reject(
          new WorkerRequestError("STATE_CONFLICT", 409, false, undefined, {
            serverProblem: true,
            reason: "source_unreadable",
          }),
        ),
    );
    assertEquals(faultCode(outcome), "TEST_HARNESS_START_FRESH_BASE_MISSING");
    const detail = outcome !== null && outcome.status === "failed"
      ? outcome.fault.detail
      : "";
    assertEquals(
      detail.includes(
        "server did not supply it (STATE_CONFLICT: source_unreadable)",
      ),
      true,
      detail,
    );
    assertEquals(detail.includes(`fetch origin ${later}`), true);
  } finally {
    await rm(repo.dir, { recursive: true });
    await rm(upstream, { recursive: true });
  }
});

test("a server that is briefly unavailable is asked again and the reset goes ahead", async () => {
  const repo = await prepareScratchRepository("start-fresh-bundle-retry-");
  const { upstream, later } = await upstreamAhead(repo.dir, 1);
  try {
    let asks = 0;
    const outcome = await startFreshFromPinnedBase(
      repo.dir,
      runInput(later, RUN),
      ATTEMPT,
      PREFIX,
      async (sha, destination) => {
        asks += 1;
        if (asks === 1) {
          await writeFile(destination, "partial");
          throw new WorkerRequestError("DEPENDENCY_UNAVAILABLE", 503, true);
        }
        await serverStyleBundle(upstream, sha, destination);
        return true;
      },
    );
    assertEquals(outcome, null);
    assertEquals(asks, 2);
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), later);
  } finally {
    await rm(repo.dir, { recursive: true });
    await rm(upstream, { recursive: true });
  }
});

test("a refusal the server marks final is not asked again", async () => {
  const repo = await prepareScratchRepository("start-fresh-bundle-final-");
  const { upstream, later } = await upstreamAhead(repo.dir, 1);
  try {
    let asks = 0;
    const outcome = await startFreshFromPinnedBase(
      repo.dir,
      runInput(later, RUN),
      ATTEMPT,
      PREFIX,
      () => {
        asks += 1;
        return Promise.reject(
          new WorkerRequestError("STATE_CONFLICT", 409, false),
        );
      },
    );
    assertEquals(faultCode(outcome), "TEST_HARNESS_START_FRESH_BASE_MISSING");
    assertEquals(asks, 1);
  } finally {
    await rm(repo.dir, { recursive: true });
    await rm(upstream, { recursive: true });
  }
});
