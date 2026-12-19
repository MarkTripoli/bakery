import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertEquals } from "../helpers/assert.ts";
import { gitText, prepareScratchRepository } from "../helpers/harness.ts";
import { withFreeformWorkspace } from "../../apps/worker/src/freeform-checkout.ts";
import type { ExecutionOutcome } from "../../apps/worker/src/executor.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";
import {
  BASE_BUNDLE_MEDIA_TYPE,
  readPublishedRunRevision,
} from "../../apps/server/src/modules/projects/base-bundle-route.ts";
import type { PgTransactionClient } from "../../apps/server/src/modules/execution/shared.ts";

async function commitOn(dir: string, name: string): Promise<string> {
  await writeFile(join(dir, name), `${name}\n`);
  await gitText(dir, ["add", name]);
  await gitText(dir, ["commit", "--quiet", "-m", name]);
  return await gitText(dir, ["rev-parse", "HEAD"]);
}

async function runBundle(dir: string, head: string, base: string, to: string) {
  await gitText(dir, ["update-ref", "refs/bakery/candidate", head]);
  await gitText(dir, [
    "bundle",
    "create",
    "--quiet",
    to,
    "refs/bakery/candidate",
    `^${base}`,
  ]);
  await gitText(dir, ["update-ref", "-d", "refs/bakery/candidate"]);
}

async function baseBundle(dir: string, sha: string, to: string) {
  const bare = await mkdtemp(join(tmpdir(), "run-revision-base-"));
  try {
    await gitText(bare, ["init", "--quiet", "--bare"]);
    await gitText(bare, [
      "fetch",
      "--quiet",
      "--no-tags",
      "--depth=1",
      `file://${dir}`,
      sha,
    ]);
    await gitText(bare, ["bundle", "create", "--quiet", to, "FETCH_HEAD"]);
  } finally {
    await rm(bare, { recursive: true });
  }
}

test("a step on a machine without the run's commits takes them from the run's published bundles", async () => {
  const builder = await prepareScratchRepository("run-revision-builder-");
  const reader = await prepareScratchRepository("run-revision-reader-");
  const state = await mkdtemp(join(tmpdir(), "run-revision-state-"));
  try {
    const base = await commitOn(builder.dir, "pinned.txt");
    const first = await commitOn(builder.dir, "first-step.txt");
    const second = await commitOn(builder.dir, "second-step.txt");
    const asked: string[] = [];
    const supplyRevision = async (sha: string, destination: string) => {
      asked.push(sha);
      if (sha === second) {
        await runBundle(builder.dir, second, first, destination);
      } else if (sha === first) {
        await runBundle(builder.dir, first, base, destination);
      } else {
        await baseBundle(builder.dir, sha, destination);
      }
      return true;
    };
    const finished = { status: "succeeded" } as unknown as ExecutionOutcome;
    let checkedOut = "";
    const outcome = await withFreeformWorkspace(
      {
        attemptId: "attempt-run-revision",
        input: { repositoryId: "repository-1", revision: second },
      } as unknown as JobAssignment,
      {
        repository: () => Promise.resolve(reader.dir),
        stateDir: state,
        supplyRevision,
      },
      AbortSignal.timeout(60_000),
      async (workspace) => {
        checkedOut = await gitText(workspace!, ["rev-parse", "HEAD"]);
        return finished;
      },
    );
    assertEquals(outcome, finished);
    assertEquals(checkedOut, second);
    assertEquals(asked, [second, first, base]);
  } finally {
    await rm(builder.dir, { recursive: true });
    await rm(reader.dir, { recursive: true });
    await rm(state, { recursive: true });
  }
});

test("without a server to ask, a missing commit names why in the fault", async () => {
  const builder = await prepareScratchRepository("run-revision-alone-b-");
  const reader = await prepareScratchRepository("run-revision-alone-r-");
  const state = await mkdtemp(join(tmpdir(), "run-revision-alone-s-"));
  try {
    const missing = await commitOn(builder.dir, "only-here.txt");
    const outcome = await withFreeformWorkspace(
      {
        attemptId: "attempt-run-revision-alone",
        input: { repositoryId: "repository-1", revision: missing },
      } as unknown as JobAssignment,
      { repository: () => Promise.resolve(reader.dir), stateDir: state },
      AbortSignal.timeout(60_000),
      () => Promise.reject(new Error("no model should start")),
    );
    const reported = JSON.stringify(outcome);
    assertEquals(outcome.status, "failed");
    assertEquals(
      reported.includes("FREEFORM_CHECKOUT_REVISION_UNAVAILABLE"),
      true,
    );
    assertEquals(
      reported.includes("this worker cannot ask the server for it"),
      true,
    );
  } finally {
    await rm(builder.dir, { recursive: true });
    await rm(reader.dir, { recursive: true });
    await rm(state, { recursive: true });
  }
});

test("the server hands out only a bundle the reading job's own run published", async () => {
  const calls: { sql: string; params: unknown[] }[] = [];
  const row = {
    content: Buffer.from("bundle"),
    blob_id: null,
    sha256: "f".repeat(64),
    size_bytes: 6,
    subject_revision: "a".repeat(40),
  };
  const transaction = {
    query: (sql: string, params: unknown[]) => {
      calls.push({ sql, params });
      return Promise.resolve({ rows: calls.length === 1 ? [row] : [] });
    },
  } as unknown as PgTransactionClient;
  assertEquals(
    await readPublishedRunRevision(
      transaction,
      "org",
      "attempt",
      "a".repeat(40),
    ),
    row,
  );
  assertEquals(
    await readPublishedRunRevision(
      transaction,
      "org",
      "attempt",
      "b".repeat(40),
    ),
    null,
  );
  assertEquals(calls[0]!.params, [
    "org",
    "attempt",
    "a".repeat(40),
    BASE_BUNDLE_MEDIA_TYPE,
  ]);
  for (
    const clause of [
      "reader.organization_id = $1 and reader.id = $2",
      "step.run_id = version.run_id",
      "job.run_step_id = step.id",
      "producer.status = 'completed'",
      "version.publication_status = 'current'",
    ]
  ) assertEquals(calls[0]!.sql.includes(clause), true);
});

async function faultFor(
  missing: string,
  supplyRevision: (sha: string, destination: string) => Promise<boolean>,
): Promise<string> {
  const reader = await prepareScratchRepository("run-revision-fault-r-");
  const state = await mkdtemp(join(tmpdir(), "run-revision-fault-s-"));
  try {
    const outcome = await withFreeformWorkspace(
      {
        attemptId: "attempt-run-revision-fault",
        input: { repositoryId: "repository-1", revision: missing },
      } as unknown as JobAssignment,
      {
        repository: () => Promise.resolve(reader.dir),
        stateDir: state,
        supplyRevision,
      },
      AbortSignal.timeout(60_000),
      () => Promise.reject(new Error("no model should start")),
    );
    assertEquals(outcome.status, "failed");
    return JSON.stringify(outcome);
  } finally {
    await rm(reader.dir, { recursive: true });
    await rm(state, { recursive: true });
  }
}

test("a bundle that names a head besides the asked commit is refused", async () => {
  const builder = await prepareScratchRepository("run-revision-heads-b-");
  try {
    const base = await commitOn(builder.dir, "base.txt");
    const head = await commitOn(builder.dir, "head.txt");
    const reported = await faultFor(head, async (_sha, destination) => {
      await gitText(builder.dir, ["update-ref", "refs/bakery/candidate", head]);
      await gitText(builder.dir, ["update-ref", "refs/bakery/extra", base]);
      await gitText(builder.dir, [
        "bundle",
        "create",
        "--quiet",
        destination,
        "refs/bakery/candidate",
        "refs/bakery/extra",
      ]);
      return true;
    });
    assertEquals(reported.includes("its bundle did not hold the commit"), true);
  } finally {
    await rm(builder.dir, { recursive: true });
  }
});

test("a bundle header past 1 MiB names its size in the fault", async () => {
  const reported = await faultFor("c".repeat(40), async (_sha, destination) => {
    const prerequisite = `-${"d".repeat(40)}\n`;
    await writeFile(
      destination,
      "# v2 git bundle\n" + prerequisite.repeat(30_000),
    );
    return true;
  });
  assertEquals(reported.includes("its bundle header was larger than"), true);
});

test("a step stops asking the server after 16 bundles in one chain", async () => {
  const builder = await prepareScratchRepository("run-revision-wide-b-");
  try {
    const base = await commitOn(builder.dir, "base.txt");
    const sides: string[] = [];
    for (let index = 0; index < 20; index += 1) {
      await gitText(builder.dir, [
        "checkout",
        "--quiet",
        "-B",
        `side-${index}`,
        base,
      ]);
      sides.push(await commitOn(builder.dir, `side-${index}.txt`));
    }
    await gitText(builder.dir, [
      "checkout",
      "--quiet",
      "-B",
      "joined",
      sides[0]!,
    ]);
    await gitText(builder.dir, [
      "merge",
      "--quiet",
      "--no-edit",
      ...sides.slice(1),
    ]);
    const joined = await gitText(builder.dir, ["rev-parse", "HEAD"]);
    const asked: string[] = [];
    const reported = await faultFor(joined, async (sha, destination) => {
      asked.push(sha);
      const excluded = sha === joined ? sides : sha === base ? [] : [base];
      await runBundleExcluding(builder.dir, sha, excluded, destination);
      return true;
    });
    assertEquals(asked.length, 16);
    assertEquals(
      reported.includes("the run's commits came in too many bundles"),
      true,
    );
  } finally {
    await rm(builder.dir, { recursive: true });
  }
});

async function runBundleExcluding(
  dir: string,
  head: string,
  excluded: readonly string[],
  to: string,
) {
  await gitText(dir, ["update-ref", "refs/bakery/candidate", head]);
  await gitText(dir, [
    "bundle",
    "create",
    "--quiet",
    to,
    "refs/bakery/candidate",
    ...excluded.map((sha) => `^${sha}`),
  ]);
  await gitText(dir, ["update-ref", "-d", "refs/bakery/candidate"]);
}
