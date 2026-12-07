/**
 * The nightly red signal decides three things: which jobs count as failing,
 * whether an open tracking issue is updated rather than duplicated, and whether
 * a green run closes it. Those decisions used to be inline shell inside the
 * workflow file, where the only way to exercise them was to wait for a
 * scheduled run that happened to be red - which is exactly why the signal
 * shipped with none of them proven.
 *
 * These tests drive the real decision function through a recording `GhRunner`,
 * so each assertion is about what the signal actually did, not about what it
 * would print.
 */
import { assert, assertEquals } from "@std/assert";
import { validateDescription } from "../../scripts/authoring/validate.ts";
import {
  failingJobs,
  type GhResult,
  type GhRunner,
  ghRunner,
  type GhSpawn,
  INFORMATIONAL_JOB_NAMES,
  type Job,
  jobsFromPages,
  redBody,
  runNightlySignal,
  SIGNAL_JOB_NAME,
  SIGNAL_TITLE,
} from "../../scripts/ci/nightly-signal.ts";
import { readFile } from "node:fs/promises";

type Call =
  | { readonly op: "create"; readonly title: string; readonly body: string }
  | { readonly op: "update"; readonly issue: number; readonly body: string }
  | { readonly op: "comment"; readonly issue: number; readonly body: string }
  | { readonly op: "close"; readonly issue: number; readonly comment: string };

/** A `gh` that answers from a fixture and records every write. */
function recordingGh(fixture: {
  readonly jobs?: readonly Job[];
  readonly openIssues?: readonly number[];
  readonly failJobs?: boolean;
  readonly failIssueList?: boolean;
}): { readonly gh: GhRunner; readonly calls: Call[] } {
  const calls: Call[] = [];
  const gh: GhRunner = {
    listJobs: () => {
      if (fixture.failJobs) return Promise.reject(new Error("api down"));
      return Promise.resolve(fixture.jobs ?? []);
    },
    findOpenIssues: () => {
      if (fixture.failIssueList) {
        return Promise.reject(new Error("issue list down"));
      }
      return Promise.resolve(fixture.openIssues ?? []);
    },
    createIssue: (title, body) => {
      calls.push({ op: "create", title, body });
      return Promise.resolve();
    },
    updateIssue: (issue, body) => {
      calls.push({ op: "update", issue, body });
      return Promise.resolve();
    },
    commentOnIssue: (issue, body) => {
      calls.push({ op: "comment", issue, body });
      return Promise.resolve();
    },
    closeIssue: (issue, comment) => {
      calls.push({ op: "close", issue, comment });
      return Promise.resolve();
    },
  };
  return { gh, calls };
}

const options = {
  runId: "123",
  runUrl: "https://github.com/o/r/actions/runs/123",
  trigger: "scheduled" as const,
  now: new Date("2026-11-18T05:23:00Z"),
};

const job = (name: string, conclusion: string | null): Job => ({
  name,
  conclusion,
});

Deno.test("a red run opens one tracking issue naming the failing jobs", async () => {
  const { gh, calls } = recordingGh({
    jobs: [
      job("fast / format", "success"),
      job("full / integration", "failure"),
      job("ui / storybook browser", "cancelled"),
      job("docs / validation", "skipped"),
    ],
  });

  const outcome = await runNightlySignal(gh, options);

  assertEquals(outcome.kind, "created");
  assertEquals(calls.length, 1);
  const created = calls[0];
  assertEquals(created?.op, "create");
  if (created?.op !== "create") throw new Error("unreachable");
  assertEquals(created.title, SIGNAL_TITLE);
  // The issue names the failing jobs and links the run that said so.
  assert(created.body.includes("`full / integration`"), created.body);
  assert(created.body.includes("`ui / storybook browser`"), created.body);
  // A skipped job is not a failure: reporting it would be a lie about the run.
  assert(!created.body.includes("docs / validation"), created.body);
  // A green job is not a failure either, however many there are.
  assert(!created.body.includes("fast / format"), created.body);
  assert(created.body.includes(options.runUrl), created.body);
});

Deno.test("the informational jobs are the three paper parity jobs of the policy", () => {
  assertEquals(INFORMATIONAL_JOB_NAMES, [
    "ui / paper parity artifacts",
    "ui / paper parity entitlements",
    "ui / paper parity runtime",
  ]);
});

Deno.test("a run red only on paper parity closes the issue instead of raising it", async () => {
  const { gh, calls } = recordingGh({
    jobs: [
      job("fast / format", "success"),
      job("ui / paper parity runtime", "failure"),
      job("ui / paper parity entitlements", "failure"),
      job("ui / paper parity artifacts", "failure"),
    ],
    openIssues: [42],
  });

  const outcome = await runNightlySignal(gh, options);

  assertEquals(outcome.kind, "closed");
  assertEquals(calls.map((call) => call.op), ["close"]);
});

Deno.test("a red run never lists a paper parity job beside a real failure", () => {
  assertEquals(
    failingJobs([
      job("full / integration", "failure"),
      job("ui / paper parity runtime", "failure"),
      job("ui / paper parity entitlements", "cancelled"),
      job("ui / paper parity artifacts", "failure"),
    ]),
    ["full / integration"],
  );
});

Deno.test("a second red run updates the open issue instead of duplicating it", async () => {
  const { gh, calls } = recordingGh({
    jobs: [job("full / integration", "failure")],
    openIssues: [42],
  });

  const outcome = await runNightlySignal(gh, options);

  assertEquals(outcome.kind, "updated");
  assertEquals(
    calls.some((call) => call.op === "create"),
    false,
    "a second red must not open a second issue",
  );
  const update = calls.find((call) => call.op === "update");
  assertEquals(update?.op === "update" ? update.issue : null, 42);
  // It also says the run is still red, so the issue is not silently stale.
  assert(calls.some((call) => call.op === "comment"));
});

Deno.test("a green run closes the open issue with a link to the green run", async () => {
  const { gh, calls } = recordingGh({
    jobs: [job("fast / format", "success")],
    openIssues: [42],
  });

  const outcome = await runNightlySignal(gh, options);

  assertEquals(outcome.kind, "closed");
  assertEquals(calls.length, 1);
  const closed = calls[0];
  assertEquals(closed?.op, "close");
  if (closed?.op !== "close") throw new Error("unreachable");
  assertEquals(closed.issue, 42);
  assert(closed.comment.includes(options.runUrl), closed.comment);
});

Deno.test("a green run with no open issue writes nothing", async () => {
  const { gh, calls } = recordingGh({
    jobs: [job("fast / format", "success")],
  });

  const outcome = await runNightlySignal(gh, options);

  assertEquals(outcome.kind, "nothing-to-do");
  assertEquals(calls, [], "a green run with nothing open must not write");
});

Deno.test("an unreadable issue list is never read as 'no issue exists'", async () => {
  // The fear this guards: a failed issue list would make the signal believe no
  // issue exists and open a duplicate on every red night.
  const { gh, calls } = recordingGh({
    jobs: [job("full / integration", "failure")],
    failIssueList: true,
  });

  const outcome = await runNightlySignal(gh, options);

  assertEquals(outcome.kind, "could-not-read");
  assertEquals(calls, [], "an unreadable issue list must write nothing");
});

Deno.test("an unreadable job list writes nothing", async () => {
  const { gh, calls } = recordingGh({
    failJobs: true,
    openIssues: [42],
  });

  const outcome = await runNightlySignal(gh, options);

  assertEquals(outcome.kind, "could-not-read");
  // In particular it must not close the issue on the assumption of green.
  assertEquals(calls, []);
});

Deno.test("a conclusion that never arrived counts as failing", async () => {
  // A cancelled or still-running job is not a success. Reading "not success" as
  // "green" would close the tracking issue while CI is actually broken.
  const { gh, calls } = recordingGh({
    jobs: [job("full / integration", null)],
  });

  const outcome = await runNightlySignal(gh, options);

  assertEquals(outcome.kind, "created");
  assert(
    calls.some((call) => call.op === "create" && call.body.includes("full")),
  );
});

Deno.test("the same failing set produces the same body", () => {
  // Two runs that fail the same way must not churn the issue body: a diff that
  // is only reordering makes a reader think something changed.
  const url = "https://github.com/o/r/actions/runs/1";
  const at = new Date("2026-11-18T05:23:00Z");
  // `failingJobs` is the boundary that sorts, so the guarantee is asserted on
  // the function that feeds the body - not on `redBody` itself, which renders
  // whatever order it is handed.
  assertEquals(
    failingJobs([job("w / z", "failure"), job("a / y", "failure")]),
    failingJobs([job("a / y", "failure"), job("w / z", "failure")]),
  );
  assertEquals(
    redBody(
      failingJobs([job("w / z", "failure"), job("a / y", "failure")]),
      url,
      "scheduled",
      at,
    ),
    redBody(
      failingJobs([job("a / y", "failure"), job("w / z", "failure")]),
      url,
      "scheduled",
      at,
    ),
  );
});

/**
 * The pagination contract, tested at the seam that parses pages.
 *
 * A run with more than 100 jobs makes `gh api --paginate` emit one JSON
 * document per page; concatenated, that is not parseable as one document, so
 * the whole read fails and the signal reports could-not-read and leaves the
 * issue untouched - a silent stop for exactly the busy CI the signal exists to
 * watch. `--slurp` makes gh emit an array of pages instead, and this seam is
 * where that shape is insisted on. It is tested apart from the command that
 * spawns `gh` because the unit lane grants no `--allow-run=gh`; widening the
 * lane to fit a test is the thing we do not do.
 */
const PAGE_ONE = {
  total_count: 2,
  jobs: [{ name: "fast / unit", status: "completed", conclusion: "success" }],
};
const PAGE_TWO = {
  total_count: 2,
  jobs: [{ name: "fast / rails", status: "completed", conclusion: "failure" }],
};

Deno.test("every page of jobs is read, not only the first", () => {
  const jobs = jobsFromPages([PAGE_ONE, PAGE_TWO]);
  assertEquals(jobs.map((job) => job.name), [
    "fast / unit",
    "fast / rails",
  ]);
});

Deno.test("concatenated pages are refused, not read as one page", () => {
  // The shape `--paginate` produces without `--slurp`: two documents, parsed as
  // one value. If this were accepted the second page's failure would be dropped
  // and a red run reported as green.
  let threw = false;
  try {
    // A single object where an array of pages is required: the parse must not
    // quietly take the first page and stop.
    jobsFromPages(PAGE_ONE);
  } catch {
    threw = true;
  }
  assertEquals(threw, true);
});

Deno.test("an empty page list is no jobs, not a failure", () => {
  assertEquals(jobsFromPages([]), []);
});

Deno.test("the body says which kind of run failed", () => {
  // The same code path serves a schedule and a maintainer dispatch. A body that
  // calls a dispatch "the scheduled run" records something that did not happen,
  // and the tracking issue outlives the run that wrote it.
  const at = new Date("2026-11-18T05:23:00Z");
  const url = "https://github.com/o/r/actions/runs/123";
  const failing = failingJobs([job("a / y", "failure")]);
  assertEquals(
    redBody(failing, url, "scheduled", at).split("\n")[2],
    `The scheduled CI run on 2026-11-18T05:23:00Z failed (run ${url}). Outcome: the failing lanes are green again, or each red lane is fixed by a PR that links this issue. Out of scope: lanes that are green.`,
  );
  assert(
    redBody(failing, url, "dispatched", at).includes(
      "The dispatched CI run on 2026-11-18T05:23:00Z failed",
    ),
  );
});

Deno.test("the body is a valid work item, so a PR that fixes the lane can link it", () => {
  // The description check validates the issue a PR links. A body without the
  // work-item sections made every such PR fail it.
  const body = redBody(
    ["full / integration", "ui / storybook browser"],
    "https://github.com/o/r/actions/runs/123",
    "scheduled",
    new Date("2026-11-18T05:23:00Z"),
  );
  assertEquals(validateDescription("issue", body), []);
  assert(body.includes("`full / integration`, `ui / storybook browser`"));
});

Deno.test("a green dispatched run closes the issue as a dispatched run", async () => {
  const { gh, calls } = recordingGh({ jobs: [], openIssues: [42] });
  const outcome = await runNightlySignal(gh, {
    ...options,
    trigger: "dispatched",
  });
  assertEquals(outcome.kind, "closed");
  const close = calls.find((call) => call.op === "close");
  assert(
    String(close?.comment).includes("dispatched run went green"),
    `expected the close comment to name a dispatched run, got ${close?.comment}`,
  );
});

Deno.test("the real runner never hands `gh api` a --repo flag it rejects", async () => {
  // A stand-in for `gh` that refuses `api ... --repo` the way the real one does
  // ("unknown flag: --repo"), prints a URL for create, edit and comment and
  // nothing for close, and records every argv it is given. It is injected, not
  // put on PATH: the unit lane may not run a process.
  const encoder = new TextEncoder();
  const argv: string[][] = [];
  const spawn: GhSpawn = (args) => {
    argv.push([...args]);
    const ok = (text: string): Promise<GhResult> =>
      Promise.resolve({
        success: true,
        stdout: encoder.encode(text),
        stderr: new Uint8Array(),
      });
    if (args[0] === "api") {
      if (args.includes("--repo")) {
        return Promise.resolve({
          success: false,
          stdout: new Uint8Array(),
          stderr: encoder.encode("unknown flag: --repo"),
        });
      }
      return ok('[{"jobs":[{"name":"x","conclusion":"success"}]}]');
    }
    if (args[0] === "issue" && args[1] === "list") return ok("[]");
    if (args[0] === "issue" && args[1] === "close") return ok("");
    return ok("https://github.com/owner/repo/issues/7\n");
  };
  const gh = ghRunner("owner/repo", "token", spawn);
  const jobs = await gh.listJobs("42");
  assertEquals(jobs.length, 1);
  await gh.findOpenIssues(SIGNAL_TITLE);
  assert(argv[0]![1]!.startsWith("repos/owner/repo/actions/runs/42/jobs"));
  assert(!argv[0]!.includes("--repo"));
  assertEquals(argv[1]!.slice(0, 2), ["issue", "list"]);
  assertEquals(argv[1]!.slice(-2), ["--repo", "owner/repo"]);
  // The writes: create, edit and comment print an issue URL, close prints
  // nothing. None of them answers in JSON, and none may throw once gh succeeded.
  await gh.createIssue("title", "body");
  await gh.updateIssue(7, "body");
  await gh.commentOnIssue(7, "still red");
  await gh.closeIssue(7, "green");
  const writes = argv.slice(2);
  assertEquals(
    writes.map((call) => call.slice(0, 2).join(" ")),
    ["issue create", "issue edit", "issue comment", "issue close"],
  );
  for (const call of writes) {
    assertEquals(call.slice(-2), ["--repo", "owner/repo"]);
  }
});

Deno.test("the signal's own job is never one of the run's failures, so a green run can close the issue", async () => {
  // While the signal runs its own conclusion has not arrived; read as "never
  // arrived counts as failing" it would be listed, and no run could ever be green.
  const own = job(SIGNAL_JOB_NAME, null);
  assertEquals(failingJobs([own, job("a / x", "success")]), []);
  assertEquals(failingJobs([own, job("a / y", "failure")]), ["a / y"]);
  const { gh, calls } = recordingGh({
    jobs: [own, job("a / x", "success")],
    openIssues: [42],
  });
  const outcome = await runNightlySignal(gh, {
    runId: "1",
    runUrl: "https://github.com/o/r/actions/runs/1",
    trigger: "scheduled",
    now: new Date("2026-11-18T05:23:00Z"),
  });
  assertEquals(outcome.kind, "closed");
  assert(calls.some((call) => call.op === "close"));
});

Deno.test("the signal job is named in the workflow exactly as the script excludes it", async () => {
  const workflow = await readFile(".github/workflows/ci.yml", "utf8");
  assert(
    workflow.split("\n").some((line) =>
      line.trim() === `name: ${SIGNAL_JOB_NAME}`
    ),
    "ci.yml must declare the signal job under the name the script excludes",
  );
});
