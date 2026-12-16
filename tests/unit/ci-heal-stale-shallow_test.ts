import { test } from "node:test";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type GitRunner,
  healFailureMessage,
  healStaleShallow,
  runGit,
} from "../../scripts/ci/heal-stale-shallow.ts";

// Real throwaway repositories: the failure was a property of git's own state
// (a leftover .git/shallow entry), so a mock of git would prove nothing.

const GIT_ENV = {
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.test",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.test",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  LC_ALL: "C",
};

function git(cwd: string, ...args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      { cwd, env: GIT_ENV, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error !== null) {
          reject(new Error(`git ${args.join(" ")} failed: ${stderr}`));
        } else {
          resolve(String(stdout).trim());
        }
      },
    );
  });
}

async function withDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "bakery-shallow-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A repository on `main` with three commits. */
async function makeRepo(dir: string): Promise<string> {
  const repo = join(dir, "repo");
  await mkdir(repo);
  await git(repo, "init", "-q", "-b", "main");
  for (const n of ["1", "2", "3"]) {
    await writeFile(join(repo, "f"), n);
    await git(repo, "add", "f");
    await git(repo, "commit", "-q", "-m", `c${n}`);
  }
  return repo;
}

/** A commit no ref reaches, like the leftover from a recreated repository. */
async function danglingCommit(repo: string, message: string): Promise<string> {
  const tree = await git(repo, "rev-parse", "HEAD^{tree}");
  return await git(repo, "commit-tree", tree, "-m", message);
}

const shallowFile = (repo: string) => join(repo, ".git", "shallow");

async function readShallow(repo: string): Promise<string | null> {
  return await readFile(shallowFile(repo), "utf8").catch(() => null);
}

const isShallow = async (repo: string) =>
  await git(repo, "rev-parse", "--is-shallow-repository") === "true";

test("a complete repository is left alone", async () => {
  await withDir(async (dir) => {
    const repo = await makeRepo(dir);
    const result = await healStaleShallow(repo);
    assertEquals(result.shallowBefore, false);
    assertEquals(result.shallowAfter, false);
    assertEquals(result.dropped, []);
    assertEquals(await readShallow(repo), null);
  });
});

test("a stale entry whose commit no ref reaches is dropped and the repository becomes complete", async () => {
  await withDir(async (dir) => {
    const repo = await makeRepo(dir);
    const stale = await danglingCommit(repo, "docs: from the old repository");
    await writeFile(shallowFile(repo), `${stale}\n`);
    assert(await isShallow(repo), "precondition: the entry makes it shallow");

    const result = await healStaleShallow(repo);

    assertEquals(result.shallowBefore, true);
    assertEquals(result.shallowAfter, false);
    assertEquals(result.dropped.map((d) => d.sha), [stale]);
    assertEquals(result.dropped[0].reason, "no-ref-contains-it");
    assertEquals(result.dropped[0].subject, "docs: from the old repository");
    assertEquals(await readShallow(repo), null);
    assertEquals(await isShallow(repo), false);
    assertEquals(await git(repo, "rev-list", "--count", "HEAD"), "3");
  });
});

test("a stale entry whose commit is not in the repository at all is dropped", async () => {
  await withDir(async (dir) => {
    const repo = await makeRepo(dir);
    const absent = "38f398e8c80cd54ffe9a19f6b3807e076c8d2724";
    await writeFile(shallowFile(repo), `${absent}\n`);
    const result = await healStaleShallow(repo);
    assertEquals(result.dropped.map((d) => [d.sha, d.reason]), [
      [absent, "object-absent"],
    ]);
    assertEquals(result.dropped[0].subject, null);
    assertEquals(result.shallowAfter, false);
  });
});

test("a real boundary of a shallow clone is kept byte for byte and the repository stays shallow", async () => {
  await withDir(async (dir) => {
    const origin = await makeRepo(dir);
    const clone = join(dir, "clone");
    await git(dir, "clone", "-q", "--depth", "1", `file://${origin}`, clone);
    const before = await readShallow(clone);
    assert(before !== null && before.trim().length === 40);

    const result = await healStaleShallow(clone);

    assertEquals(result.dropped, []);
    assertEquals(result.kept, [before.trim()]);
    assertEquals(result.shallowAfter, true);
    assertEquals(await readShallow(clone), before);
  });
});

test("only the stale entry goes when a real boundary sits beside it", async () => {
  await withDir(async (dir) => {
    const origin = await makeRepo(dir);
    const clone = join(dir, "clone");
    await git(dir, "clone", "-q", "--depth", "1", `file://${origin}`, clone);
    const real = (await readShallow(clone))!.trim();
    const stale = await danglingCommit(clone, "leftover");
    await writeFile(shallowFile(clone), `${real}\n${stale}\n`);

    const result = await healStaleShallow(clone);

    assertEquals(result.dropped.map((d) => d.sha), [stale]);
    assertEquals(result.kept, [real]);
    assertEquals(result.shallowAfter, true);
    assertEquals(await readShallow(clone), `${real}\n`);
    assertEquals(await git(clone, "rev-list", "--count", "HEAD"), "1");
  });
});

test("a boundary that is an ancestor of a ref, not its tip, is real and kept", async () => {
  await withDir(async (dir) => {
    const repo = await makeRepo(dir);
    const middle = await git(repo, "rev-parse", "HEAD~1");
    await writeFile(shallowFile(repo), `${middle}\n`);
    const result = await healStaleShallow(repo);
    assertEquals(result.dropped, []);
    assertEquals(result.kept, [middle]);
    assertEquals(await readShallow(repo), `${middle}\n`);
  });
});

test("an entry reached only through a tag or a remote-tracking ref is kept", async () => {
  await withDir(async (dir) => {
    const repo = await makeRepo(dir);
    const side = await danglingCommit(repo, "only a tag reaches this");
    await git(repo, "tag", "keep-me", side);
    const remote = await danglingCommit(repo, "only a remote ref reaches this");
    await git(repo, "update-ref", "refs/remotes/origin/feature", remote);
    await writeFile(shallowFile(repo), `${side}\n${remote}\n`);
    const result = await healStaleShallow(repo);
    assertEquals(result.dropped, []);
    assertEquals([...result.kept].sort(), [side, remote].sort());
  });
});

test("a boundary reachable only from a detached HEAD is real and kept", async () => {
  await withDir(async (dir) => {
    const repo = await makeRepo(dir);
    // No branch, remote-tracking ref or tag has these two commits: only the
    // detached HEAD does, as in a shallow checkout of a bare commit. `for-each-ref`
    // alone would call the boundary stale and drop it.
    await git(repo, "checkout", "-q", "--detach");
    for (const n of ["4", "5"]) {
      await writeFile(join(repo, "f"), n);
      await git(repo, "add", "f");
      await git(repo, "commit", "-q", "-m", `c${n}`);
    }
    const boundary = await git(repo, "rev-parse", "HEAD~1");
    assertEquals(
      await git(repo, "for-each-ref", "--contains", boundary, "refs/heads"),
      "",
      "precondition: no branch holds the boundary",
    );
    await writeFile(shallowFile(repo), `${boundary}\n`);
    const before = await readShallow(repo);
    const visible = await git(repo, "rev-list", "--count", "HEAD");

    const result = await healStaleShallow(repo);

    assertEquals(result.kept, [boundary]);
    assertEquals(result.dropped, []);
    assertEquals(result.shallowAfter, true);
    assertEquals(await readShallow(repo), before);
    // Nothing was truncated by the heal: the visible history is unchanged.
    assertEquals(await git(repo, "rev-list", "--count", "HEAD"), visible);
  });
});

test("an entry outside the history of HEAD and of every ref is still dropped", async () => {
  await withDir(async (dir) => {
    const repo = await makeRepo(dir);
    await git(repo, "checkout", "-q", "--detach");
    const stale = await danglingCommit(repo, "from the old repository");
    await writeFile(shallowFile(repo), `${stale}\n`);

    const result = await healStaleShallow(repo);

    assertEquals(result.dropped.map((d) => d.sha), [stale]);
    assertEquals(result.kept, []);
    assertEquals(result.shallowAfter, false);
  });
});

// Runs 43166064823 and 43183997740 failed on bakery-hetzner-5 this way: the
// entry 50f687bac8b5 (a commit of the archived repository) was held only by
// `refs/remotes/pull/546/merge` and `refs/remotes/pull/552/merge`, the PR-merge
// tracking refs actions/checkout writes for pull_request runs. `fetch --prune`
// of the branch and tag refspecs never touches them, so they outlive their PRs
// and, here, the repository itself.

test("an entry held only by leftover PR-merge refs is dropped and those refs are removed", async () => {
  await withDir(async (dir) => {
    const repo = await makeRepo(dir);
    const old = await danglingCommit(repo, "chore(ui): from the archived repo");
    await git(repo, "update-ref", "refs/remotes/pull/546/merge", old);
    await git(repo, "update-ref", "refs/remotes/pull/552/merge", old);
    const unrelated = await git(repo, "rev-parse", "HEAD");
    await git(repo, "update-ref", "refs/remotes/pull/7/merge", unrelated);
    await writeFile(shallowFile(repo), `${old}\n`);
    assert(await isShallow(repo), "precondition: the entry makes it shallow");

    const result = await healStaleShallow(repo);

    assertEquals(result.shallowAfter, false);
    assertEquals(result.kept, []);
    assertEquals(result.dropped.length, 1);
    assertEquals(result.dropped[0].sha, old);
    assertEquals(result.dropped[0].reason, "only-pull-refs-contain-it");
    assertEquals(
      [...result.dropped[0].removedRefs].sort(),
      ["refs/remotes/pull/546/merge", "refs/remotes/pull/552/merge"],
    );
    assertEquals(await readShallow(repo), null);
    assertEquals(await isShallow(repo), false);
    // Only the two refs that held the entry went; every other ref is intact.
    const refs = await git(repo, "for-each-ref", "--format=%(refname)");
    assertEquals(
      refs.split("\n").sort(),
      ["refs/heads/main", "refs/remotes/pull/7/merge"],
    );
    assertEquals(await git(repo, "rev-list", "--count", "HEAD"), "3");
  });
});

test("an entry a local branch holds is kept even when a PR-merge ref holds it too", async () => {
  await withDir(async (dir) => {
    const repo = await makeRepo(dir);
    const shared = await danglingCommit(repo, "held by a branch");
    await git(repo, "update-ref", "refs/heads/keep-me", shared);
    await git(repo, "update-ref", "refs/remotes/pull/9/merge", shared);
    await writeFile(shallowFile(repo), `${shared}\n`);
    const before = await readShallow(repo);

    const result = await healStaleShallow(repo);

    assertEquals(result.dropped, []);
    assertEquals(result.kept, [shared]);
    assertEquals(await readShallow(repo), before);
    assertEquals(
      await git(repo, "rev-parse", "refs/remotes/pull/9/merge"),
      shared,
    );
  });
});

test("a removal that fails part-way leaves the shallow file unchanged and a rerun finishes the repair", async () => {
  await withDir(async (dir) => {
    const repo = await makeRepo(dir);
    const old = await danglingCommit(repo, "from the archived repo");
    await git(repo, "update-ref", "refs/remotes/pull/546/merge", old);
    await git(repo, "update-ref", "refs/remotes/pull/552/merge", old);
    await writeFile(shallowFile(repo), `${old}\n`);
    const before = await readShallow(repo);
    // The first removal succeeds, the second hits a lock: a consistent
    // partial state (one ref gone, the entry still listed), not a corrupt one.
    let removals = 0;
    const lockOnSecond: GitRunner = async (cwd, args) => {
      if (args[0] === "update-ref" && args[1] === "-d") {
        removals += 1;
        if (removals === 2) return { code: 128, stdout: "", stderr: "lock" };
      }
      return await runGit(cwd, args);
    };

    await assertRejects(
      () => healStaleShallow(repo, { git: lockOnSecond }),
      Error,
      "GIT_COMMAND_FAILED",
    );
    assertEquals(await readShallow(repo), before);
    const left = (await git(
      repo,
      "for-each-ref",
      "--format=%(refname)",
      "refs/remotes/pull",
    )).split("\n").filter(Boolean);
    assertEquals(left.length, 1);

    const rerun = await healStaleShallow(repo);
    assertEquals(rerun.shallowAfter, false);
    assertEquals(rerun.dropped.map((d) => d.sha), [old]);
    assertEquals(rerun.dropped[0].removedRefs, left);
    assertEquals(await readShallow(repo), null);
  });
});

test("an entry a PR-merge ref and a real remote-tracking ref both hold is kept and no ref is removed", async () => {
  await withDir(async (dir) => {
    const repo = await makeRepo(dir);
    const shared = await danglingCommit(repo, "reachable from origin");
    await git(repo, "update-ref", "refs/remotes/origin/feature", shared);
    await git(repo, "update-ref", "refs/remotes/pull/9/merge", shared);
    await writeFile(shallowFile(repo), `${shared}\n`);
    const before = await readShallow(repo);

    const result = await healStaleShallow(repo);

    assertEquals(result.dropped, []);
    assertEquals(result.kept, [shared]);
    assertEquals(result.shallowAfter, true);
    assertEquals(await readShallow(repo), before);
    assertEquals(
      await git(repo, "rev-parse", "refs/remotes/pull/9/merge"),
      shared,
    );
  });
});

test("a boundary the checked-out PR-merge commit reaches is real even when only PR-merge refs hold it", async () => {
  await withDir(async (dir) => {
    const repo = await makeRepo(dir);
    // A pull_request run: the merge commit is fetched into
    // refs/remotes/pull/N/merge and checked out detached. Its history ends at
    // the shallow boundary, and no branch or tag has any of it.
    await git(repo, "checkout", "-q", "--detach");
    for (const n of ["4", "5"]) {
      await writeFile(join(repo, "f"), n);
      await git(repo, "add", "f");
      await git(repo, "commit", "-q", "-m", `c${n}`);
    }
    const boundary = await git(repo, "rev-parse", "HEAD~1");
    await git(repo, "update-ref", "refs/remotes/pull/12/merge", "HEAD");
    await writeFile(shallowFile(repo), `${boundary}\n`);
    const before = await readShallow(repo);

    const result = await healStaleShallow(repo);

    assertEquals(result.dropped, []);
    assertEquals(result.kept, [boundary]);
    assertEquals(result.shallowAfter, true);
    assertEquals(await readShallow(repo), before);
    assertEquals(
      await git(repo, "rev-parse", "refs/remotes/pull/12/merge"),
      await git(repo, "rev-parse", "HEAD"),
    );
  });
});

test("only the exact PR-merge namespace is treated as a leftover cache", async () => {
  await withDir(async (dir) => {
    const repo = await makeRepo(dir);
    const held = await danglingCommit(repo, "a branch named pull/5 on origin");
    await git(repo, "update-ref", "refs/remotes/origin/pull/5", held);
    const lookalike = await danglingCommit(repo, "a different remote");
    await git(repo, "update-ref", "refs/remotes/pullover/1/merge", lookalike);
    await writeFile(shallowFile(repo), `${held}\n${lookalike}\n`);

    const result = await healStaleShallow(repo);

    assertEquals(result.dropped, []);
    assertEquals([...result.kept].sort(), [held, lookalike].sort());
    assertEquals(result.shallowAfter, true);
  });
});

test("a PR-merge ref that cannot be removed leaves the shallow file and every ref untouched", async () => {
  await withDir(async (dir) => {
    const repo = await makeRepo(dir);
    const old = await danglingCommit(repo, "from the archived repo");
    await git(repo, "update-ref", "refs/remotes/pull/546/merge", old);
    await writeFile(shallowFile(repo), `${old}\n`);
    const before = await readShallow(repo);
    const failing: GitRunner = async (cwd, args) =>
      args[0] === "update-ref"
        ? { code: 128, stdout: "", stderr: "boom" }
        : await runGit(cwd, args);

    await assertRejects(
      () => healStaleShallow(repo, { git: failing }),
      Error,
      "GIT_COMMAND_FAILED",
    );

    assertEquals(await readShallow(repo), before);
    assertEquals(await isShallow(repo), true);
    assertEquals(
      await git(repo, "rev-parse", "refs/remotes/pull/546/merge"),
      old,
    );
  });
});

test("healing an entry held only by PR-merge refs twice changes nothing the second time", async () => {
  await withDir(async (dir) => {
    const repo = await makeRepo(dir);
    const old = await danglingCommit(repo, "from the archived repo");
    await git(repo, "update-ref", "refs/remotes/pull/546/merge", old);
    await writeFile(shallowFile(repo), `${old}\n`);
    await healStaleShallow(repo);
    const second = await healStaleShallow(repo);
    assertEquals(second, {
      shallowBefore: false,
      shallowAfter: false,
      dropped: [],
      kept: [],
    });
  });
});

test("when git cannot answer whether HEAD reaches an entry nothing is dropped", async () => {
  await withDir(async (dir) => {
    const repo = await makeRepo(dir);
    const stale = await danglingCommit(repo, "leftover");
    await writeFile(shallowFile(repo), `${stale}\n`);
    const before = await readShallow(repo);
    // `merge-base --is-ancestor` exits 1 for "no" and 0 for "yes"; any other
    // exit is git failing, which is not a "no".
    const failing: GitRunner = async (cwd, args) =>
      args[0] === "merge-base"
        ? { code: 128, stdout: "", stderr: "boom" }
        : await runGit(cwd, args);
    await assertRejects(
      () => healStaleShallow(repo, { git: failing }),
      Error,
      "GIT_COMMAND_FAILED",
    );
    assertEquals(await readShallow(repo), before);
    assertEquals(await isShallow(repo), true);
  });
});

test("a shallow file with nothing to drop is not rewritten at all", async () => {
  await withDir(async (dir) => {
    const repo = await makeRepo(dir);
    const middle = await git(repo, "rev-parse", "HEAD~1");
    // No trailing newline: git accepts it, and a rewrite would add one.
    await writeFile(shallowFile(repo), middle);
    const result = await healStaleShallow(repo);
    assertEquals(result.dropped, []);
    assertEquals(await readShallow(repo), middle);
  });
});

test("healing twice changes nothing the second time", async () => {
  await withDir(async (dir) => {
    const repo = await makeRepo(dir);
    await writeFile(
      shallowFile(repo),
      `${await danglingCommit(repo, "leftover")}\n`,
    );
    assertEquals((await healStaleShallow(repo)).dropped.length, 1);
    const again = await healStaleShallow(repo);
    assertEquals(again.shallowBefore, false);
    assertEquals(again.dropped, []);
  });
});

test("a shallow file git itself rejects is refused and left untouched", async () => {
  await withDir(async (dir) => {
    const repo = await makeRepo(dir);
    const garbage = "not-a-sha\n";
    await writeFile(shallowFile(repo), garbage);
    await assertRejects(
      () => healStaleShallow(repo),
      Error,
      "GIT_COMMAND_FAILED",
    );
    assertEquals(await readShallow(repo), garbage);
  });
});

test("an entry git accepts but this parser does not fully understand is refused, not rewritten", async () => {
  await withDir(async (dir) => {
    const repo = await makeRepo(dir);
    // git reads hex case-insensitively; this tool only rewrites what it can
    // account for exactly.
    const upper = `${await git(repo, "rev-parse", "HEAD~1")}\n`.toUpperCase();
    await writeFile(shallowFile(repo), upper);
    assert(await isShallow(repo), "precondition: git accepts the entry");
    await assertRejects(
      () => healStaleShallow(repo),
      Error,
      "SHALLOW_FILE_MALFORMED",
    );
    assertEquals(await readShallow(repo), upper);
  });
});

test("a directory that is not a repository is an error, never a repair", async () => {
  await withDir(async (dir) => {
    const empty = join(dir, "empty");
    await mkdir(empty);
    await assertRejects(
      () => healStaleShallow(empty),
      Error,
      "GIT_COMMAND_FAILED",
    );
    assertEquals(await readdir(empty), []);
  });
});

test("when git cannot answer the reachability question nothing is dropped", async () => {
  await withDir(async (dir) => {
    const repo = await makeRepo(dir);
    const stale = await danglingCommit(repo, "leftover");
    await writeFile(shallowFile(repo), `${stale}\n`);
    const before = await readShallow(repo);
    // `for-each-ref` fails (exit 129) instead of answering "no ref has it":
    // an unknown answer is not a "no", so the file must not be rewritten.
    const failing: GitRunner = async (cwd, args) =>
      args[0] === "for-each-ref"
        ? { code: 129, stdout: "", stderr: "boom" }
        : await runGit(cwd, args);
    await assertRejects(
      () => healStaleShallow(repo, { git: failing }),
      Error,
      "GIT_COMMAND_FAILED",
    );
    assertEquals(await readShallow(repo), before);
    assertEquals(await isShallow(repo), true);
  });
});

test("runGit reports git's own exit code, including a non-zero answer", async () => {
  await withDir(async (dir) => {
    const repo = await makeRepo(dir);
    const ok = await runGit(repo, ["rev-parse", "HEAD"]);
    assertEquals(ok.code, 0);
    assertEquals(ok.stdout.trim().length, 40);
    // `cat-file -e` exits 1 for a well-formed id that is not in the repository:
    // an answer, not a failure, and the heal logic depends on telling them apart.
    const absent = await runGit(repo, ["cat-file", "-e", "0".repeat(40)]);
    assertEquals(absent.code, 1);
    const notARepo = await runGit(dir, ["rev-parse", "HEAD"]);
    assertEquals(notARepo.code, 128);
  });
});

test("runGit reports a failure to start git as non-zero, never as success", async () => {
  await withDir(async (dir) => {
    const missing = join(dir, "no-such-directory");
    const result = await runGit(missing, ["--version"]);
    assert(
      result.code !== 0,
      "a git that could not start must not read as success",
    );
    assert(
      result.code !== 1,
      "and must not read as the 'absent object' answer",
    );
  });
});

test("a repository git calls shallow but with no shallow file is reported unchanged", async () => {
  await withDir(async (dir) => {
    const repo = await makeRepo(dir);
    // git says shallow, yet there is nothing to read: a race with another
    // process, or a file removed in between. Nothing to heal, and not an error.
    const saysShallow: GitRunner = async (cwd, args) =>
      args[0] === "rev-parse" && args[1] === "--is-shallow-repository"
        ? { code: 0, stdout: "true\n", stderr: "" }
        : await runGit(cwd, args);
    const result = await healStaleShallow(repo, { git: saysShallow });
    assertEquals(result, {
      shallowBefore: true,
      shallowAfter: true,
      dropped: [],
      kept: [],
    });
    assertEquals(await readShallow(repo), null);
  });
});

test("the error text never carries a path or a git message", async () => {
  await withDir(async (dir) => {
    const empty = join(dir, "SECRET-DIR-NAME");
    await mkdir(empty);
    try {
      await healStaleShallow(empty);
    } catch (error) {
      assert(error instanceof Error);
      assert(!error.message.includes("SECRET-DIR-NAME"), error.message);
      return;
    }
    throw new Error("expected a refusal");
  });
});

const UNCHANGED = "the shallow file was not changed";
const REWRITTEN = "the stale shallow entries were already dropped";

async function failureMessageWhenStepFails(
  failingStep: (args: readonly string[], call: number) => boolean,
): Promise<string> {
  let message = "";
  await withDir(async (dir) => {
    const repo = await makeRepo(dir);
    const old = await danglingCommit(repo, "from the archived repo");
    await git(repo, "update-ref", "refs/remotes/pull/546/merge", old);
    await writeFile(shallowFile(repo), `${old}\n`);
    let call = 0;
    const failing: GitRunner = async (cwd, args) => {
      call += 1;
      return failingStep(args, call)
        ? { code: 128, stdout: "", stderr: "injected" }
        : await runGit(cwd, args);
    };
    try {
      await healStaleShallow(repo, { git: failing });
      throw new Error("expected the heal to fail");
    } catch (error) {
      message = healFailureMessage("r", "git", error);
    }
    const shallowAfter = await readShallow(repo);
    assertEquals(
      message.includes(REWRITTEN),
      shallowAfter === null,
      message,
    );
  });
  return message;
}

for (
  const [step, matches] of [
    [
      "the first shallow check",
      (_: readonly string[], call: number) => call === 1,
    ],
    [
      "the git dir lookup",
      (a: readonly string[]) => a[1] === "--absolute-git-dir",
    ],
    ["the object check", (a: readonly string[]) => a[0] === "cat-file"],
    [
      "the ref containment query",
      (a: readonly string[]) => a[0] === "for-each-ref",
    ],
    [
      "the HEAD ancestry check",
      (a: readonly string[]) => a[0] === "merge-base",
    ],
    [
      "the PR-merge ref removal",
      (a: readonly string[]) => a[0] === "update-ref",
    ],
  ] as const
) {
  test(`a failure at ${step} says the shallow file was not changed`, async () => {
    const message = await failureMessageWhenStepFails(matches);
    assert(message.includes(UNCHANGED), message);
    assert(!message.includes(REWRITTEN), message);
    assert(message.includes("GIT_COMMAND_FAILED"), message);
  });
}

test("a failure at the final shallow check after the rewrite says the entries were already dropped", async () => {
  let shallowChecks = 0;
  const message = await failureMessageWhenStepFails((args) => {
    if (args[0] === "rev-parse" && args[1] === "--is-shallow-repository") {
      shallowChecks += 1;
      return shallowChecks === 2;
    }
    return false;
  });
  assert(message.includes(REWRITTEN), message);
  assert(!message.includes(UNCHANGED), message);
});

test("a failure that is not a refusal still reports the shallow file unchanged", () => {
  const message = healFailureMessage("r", "git", "boom");
  assert(message.includes("(unknown)"), message);
  assert(message.includes(UNCHANGED), message);
});
