import { test } from "node:test";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { assert, assertEquals } from "../helpers/assert.ts";

const run = promisify(execFile);
const REPO = fileURLToPath(new URL("../..", import.meta.url));

const FAKE_DOCKER = `#!/usr/bin/env bash
case " $* " in
  *" port inngest 8288 "*) echo "0.0.0.0:48288" ;;
  *" port "*) exit 1 ;;
esac
`;

function composeDefault(compose: string, name: string): string {
  const match = compose.match(
    new RegExp(`\\$\\{${name}:-([^}]+)\\}`),
  );
  assert(match !== null, `compose.yaml must default ${name}`);
  return match[1]!;
}

async function composeUpEnv(
  extra: Record<string, string>,
): Promise<Map<string, string>> {
  const bin = await mkdtemp(join(tmpdir(), "compose-up-"));
  const project = `compose-up-test-${process.pid}-${Date.now()}`;
  const envFile = join(REPO, `.env.${project}`);
  try {
    await writeFile(join(bin, "docker"), FAKE_DOCKER);
    await chmod(join(bin, "docker"), 0o755);
    const environment: Record<string, string> = {
      PATH: `${bin}:/usr/bin:/bin`,
      ...extra,
    };
    await run("bash", [
      join(REPO, "scripts/dev/compose-up.sh"),
      project,
      "inngest",
    ], {
      env: environment,
      cwd: tmpdir(),
    });
    const lines = (await readFile(envFile, "utf8")).trim().split("\n");
    return new Map(lines.map((line) => {
      const at = line.indexOf("=");
      return [line.slice(0, at), line.slice(at + 1)] as const;
    }));
  } finally {
    await rm(envFile, { force: true });
    await rm(bin, { recursive: true, force: true });
  }
}

test("compose-up writes the compose Inngest keys so pnpm dev starts without exporting them", async () => {
  const compose = await readFile(join(REPO, "infra/compose.yaml"), "utf8");
  const values = await composeUpEnv({});
  assertEquals(values.get("INNGEST_URL"), "http://127.0.0.1:48288");
  assertEquals(
    values.get("INNGEST_SIGNING_KEY"),
    composeDefault(compose, "BAKERY_INNGEST_SIGNING_KEY"),
  );
  assertEquals(
    values.get("INNGEST_EVENT_KEY"),
    composeDefault(compose, "BAKERY_INNGEST_EVENT_KEY"),
  );
});

test("compose-up writes the keys the stack was started with when they are overridden", async () => {
  const values = await composeUpEnv({
    BAKERY_INNGEST_SIGNING_KEY: "ab".repeat(32),
    BAKERY_INNGEST_EVENT_KEY: "custom-event-key",
  });
  assertEquals(values.get("INNGEST_SIGNING_KEY"), "ab".repeat(32));
  assertEquals(values.get("INNGEST_EVENT_KEY"), "custom-event-key");
});

test("the README lists every local worker prerequisite", async () => {
  const readme = await readFile(join(REPO, "README.md"), "utf8");
  const section = readme.split("### Local worker")[1]?.split(/^## /m)[0] ?? "";
  assert(section.length > 0, "README must have a Local worker section");
  for (
    const needed of [
      "BAKERY_WORKER_PROFILE=worker",
      "Delegate=yes",
      "WORKER_CGROUP_DELEGATION_REQUIRED",
      "apparmor_restrict_unprivileged_userns",
      "bakery-worker-bwrap",
      "/usr/bin/node",
      "bwrap",
    ]
  ) {
    assert(
      section.includes(needed),
      `Local worker section must mention ${needed}`,
    );
  }
  assert(!readme.includes("export INNGEST_EVENT_KEY"));
});
