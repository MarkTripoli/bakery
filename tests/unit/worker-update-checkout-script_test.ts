import { assertEquals } from "../helpers/assert.ts";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../helpers/temp.ts";

const SCRIPT = new URL(
  "../../apps/worker/scripts/update-checkout.sh",
  import.meta.url,
).pathname;

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.test",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, encoding: "utf8" },
  ).trim();
}

async function commitFile(cwd: string, name: string, body: string) {
  await writeFile(join(cwd, name), body);
  git(cwd, "add", name);
  git(cwd, "commit", "--quiet", "-m", `change ${name}`);
  return git(cwd, "rev-parse", "HEAD");
}

async function withFakeCheckout(
  work: (setup: {
    checkout: string;
    state: string;
    request: string;
    first: string;
    second: string;
    run: (prefix: string) => ReturnType<typeof spawnSync>;
  }) => Promise<void>,
) {
  const directory = await makeTempDir({ prefix: "bakery-checkout-script-" });
  try {
    const upstream = join(directory, "origin");
    const checkout = join(directory, "checkout");
    const state = join(directory, "state");
    await mkdir(state);
    git(directory, "init", "--quiet", "-b", "main", upstream);
    const first = await commitFile(upstream, "a.txt", "one");
    git(directory, "clone", "--quiet", upstream, checkout);
    const second = await commitFile(upstream, "b.txt", "two");
    const request = join(state, "update-request.json");
    const run = (prefix: string) => {
      execFileSync("bash", [
        "-c",
        `printf '{"checkout":"%s"}\\n' "$1" > "$2"`,
        "write",
        prefix,
        request,
      ]);
      return spawnSync("bash", [SCRIPT, checkout, request], {
        encoding: "utf8",
      });
    };
    await work({ checkout, state, request, first, second, run });
  } finally {
    await rm(directory, { recursive: true }).catch(() => undefined);
  }
}

test("the checkout moves to the server's build and the request is removed", () =>
  withFakeCheckout(async ({ checkout, request, second, run }) => {
    const result = run(second.slice(0, 12));
    assertEquals(result.status, 0);
    assertEquals(git(checkout, "rev-parse", "HEAD"), second);
    assertEquals(existsSync(request), false);
  }));

test("a dirty checkout is refused and keeps its commit", () =>
  withFakeCheckout(async ({ checkout, state, request, first, second, run }) => {
    await writeFile(join(checkout, "a.txt"), "changed locally");
    const result = run(second.slice(0, 12));
    assertEquals(result.status, 1);
    assertEquals(git(checkout, "rev-parse", "HEAD"), first);
    assertEquals(existsSync(request), false);
    assertEquals(existsSync(join(state, "update-refused.json")), true);
  }));

test("a build the repository does not have is refused and keeps its commit", () =>
  withFakeCheckout(async ({ checkout, request, first, run }) => {
    const result = run("0123456789ab");
    assertEquals(result.status, 1);
    assertEquals(git(checkout, "rev-parse", "HEAD"), first);
    assertEquals(existsSync(request), false);
  }));
