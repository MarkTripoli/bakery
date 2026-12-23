import { assertEquals } from "../helpers/assert.ts";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../helpers/temp.ts";

const RUN_WORKER = new URL(
  "../../apps/worker/scripts/run-worker.sh",
  import.meta.url,
).pathname;

const RUN_SCRIPT_FROM_NODE =
  'process.exit(require("node:child_process").spawnSync(process.argv[1],[],{stdio:"inherit"}).status??1)';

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

async function writeExecutable(path: string, body: string) {
  await writeFile(path, body);
  chmodSync(path, 0o755);
}

async function withFakeLauncher(
  work: (setup: {
    request: string;
    log: string;
    run: () => ReturnType<typeof spawnSync>;
    lines: () => string[];
  }) => void | Promise<void>,
) {
  const directory = await makeTempDir({ prefix: "bakery-run-worker-" });
  try {
    const root = join(directory, "repository");
    const scripts = join(root, "apps", "worker", "scripts");
    const boundary = join(root, "infra", "exec-boundary");
    const state = join(directory, "state");
    const log = join(directory, "calls.log");
    const request = join(state, "update-request.json");
    await mkdir(scripts, { recursive: true });
    await mkdir(boundary, { recursive: true });
    await mkdir(state);
    await writeFile(join(root, "README.md"), "fake checkout\n");
    git(directory, "init", "--quiet", "-b", "main", root);
    git(root, "add", "README.md");
    git(root, "commit", "--quiet", "-m", "initial");
    const script = join(scripts, "run-worker.sh");
    await writeExecutable(script, readFileSync(RUN_WORKER, "utf8"));
    await writeFile(
      join(scripts, "worker-sandbox.sh"),
      "worker_sandbox_problem() { return 0; }\n",
    );
    await writeFile(
      join(scripts, "worker-permissions.ts"),
      `console.log(${
        JSON.stringify(
          [root, state, "net", "run", "unused", "egress"].join("\n"),
        )
      });\n`,
    );
    await writeExecutable(
      join(scripts, "update-checkout.sh"),
      '#!/usr/bin/env bash\necho update >>"${STUB_LOG}"\nrm -f -- "$2"\n',
    );
    await writeExecutable(
      join(boundary, "launch.sh"),
      "#!/usr/bin/env bash\nexit 0\n",
    );
    await writeExecutable(
      join(boundary, "egress.sh"),
      [
        "#!/usr/bin/env bash",
        'echo start >>"${STUB_LOG}"',
        'starts=$(grep -c start "${STUB_LOG}")',
        '[[ "${starts}" -eq 1 ]] && exit 75',
        "exit 0",
        "",
      ].join("\n"),
    );
    const run = () =>
      spawnSync("node", ["-e", RUN_SCRIPT_FROM_NODE, script], {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH ?? "",
          HOME: directory,
          BAKERY_NODE: process.execPath,
          STUB_LOG: log,
        },
      });
    const lines = () =>
      existsSync(log)
        ? readFileSync(log, "utf8").split("\n").filter(Boolean)
        : [];
    await work({ request, log, run, lines });
  } finally {
    await rm(directory, { recursive: true }).catch(() => undefined);
  }
}

test("a worker that exits 75 with an update request updates the checkout and starts again", () =>
  withFakeLauncher(({ request, run, lines }) => {
    writeFileSync(request, '{"checkout":"abcdef123456"}\n');
    const result = run();
    assertEquals(result.status, 0);
    assertEquals(lines(), ["start", "update", "start"]);
    assertEquals(existsSync(request), false);
  }));

test("a worker that exits 75 without an update request does not run the update", () =>
  withFakeLauncher(({ run, lines }) => {
    const result = run();
    assertEquals(result.status, 75);
    assertEquals(lines(), ["start"]);
  }));
