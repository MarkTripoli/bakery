import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";

const CHECKOUT_COMMIT_FUNCTION = /^checkout_commit\(\) \{\n[\s\S]*?^\}\n/m;

const runWorkerScript = readFileSync(
  new URL("../../apps/worker/scripts/run-worker.sh", import.meta.url),
  "utf8",
);

function checkoutCommitFunction(): string {
  const match = CHECKOUT_COMMIT_FUNCTION.exec(runWorkerScript);
  assert(match !== null, "run-worker.sh has no checkout_commit function");
  return match[0];
}

function checkoutCommitOf(directory: string): string | null {
  const script = `${checkoutCommitFunction()}checkout_commit "$1"`;
  try {
    return execFileSync("bash", ["-c", script, "_", directory], {
      encoding: "utf8",
    }).trim();
  } catch (error) {
    if ((error as { status?: unknown }).status === 1) return null;
    throw error;
  }
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", [
    "-c",
    "user.name=worker-build",
    "-c",
    "user.email=worker-build@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "-c",
    "core.hooksPath=/dev/null",
    ...args,
  ], { cwd, encoding: "utf8" }).trim();
}

function withTemporaryFolder(body: (folder: string) => void): void {
  const folder = realpathSync(
    mkdtempSync(join(tmpdir(), "bakery-worker-checkout-")),
  );
  try {
    body(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

test("run-worker.sh reads the commit of the checkout it starts from", () => {
  withTemporaryFolder((checkout) => {
    git(checkout, "init", "-q");
    git(checkout, "commit", "-q", "--allow-empty", "-m", "worker");
    assertEquals(
      checkoutCommitOf(checkout),
      git(checkout, "rev-parse", "HEAD"),
    );
  });
});

test("run-worker.sh reads no commit for a release folder inside another checkout", () => {
  withTemporaryFolder((checkout) => {
    git(checkout, "init", "-q");
    git(checkout, "commit", "-q", "--allow-empty", "-m", "outer");
    const release = join(checkout, "release");
    mkdirSync(release);
    assertEquals(checkoutCommitOf(release), null);
  });
});

test("run-worker.sh reads no commit outside a checkout", () => {
  withTemporaryFolder((folder) => {
    assertEquals(checkoutCommitOf(folder), null);
  });
});
