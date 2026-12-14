import { test } from "node:test";
import { commandOutput } from "../helpers/command-output.ts";
import { tmpdir } from "node:os";
import { lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import {
  assert,
  assertEquals,
  assertMatch,
  assertStringIncludes,
} from "../helpers/assert.ts";
import { dirname, join } from "node:path";
import process from "node:process";

function isNotFound(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

const root = process.cwd();
const serverRoot = `${root}/apps/server`;
const launcher = "scripts/run-main.sh";
const decoder = new TextDecoder();

type LaunchCapture = {
  execArgv: string[];
  main: string;
  skillRoot: string;
  unrelated: "absent" | "present";
};

const CAPTURE_MAIN = `import process from "node:process";
process.stdout.write(JSON.stringify({
  execArgv: process.execArgv,
  main: process.argv[1],
  skillRoot: process.env.BAKERY_SKILL_FILE_ROOT ?? "",
  unrelated: process.env.BAKERY_LAUNCHER_UNRELATED_SECRET === undefined ? "absent" : "present",
}));
`;

async function makeCaptureServer(): Promise<string> {
  const directory = await mkdtemp(`${root}/.skill-launcher-capture-`);
  await mkdir(`${directory}/src`);
  await writeFile(`${directory}/src/main.ts`, CAPTURE_MAIN);
  return directory;
}

async function launch(
  captureServer: string,
  environment: Record<string, string>,
): Promise<LaunchOutput> {
  return await commandOutput("/usr/bin/bash", {
    args: [`${serverRoot}/${launcher}`],
    cwd: captureServer,
    clearEnv: true,
    env: {
      PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
      ...environment,
    },
  });
}

type LaunchOutput = Awaited<ReturnType<typeof commandOutput>>;

function captured(output: LaunchOutput): LaunchCapture {
  return JSON.parse(decoder.decode(output.stdout)) as LaunchCapture;
}

test("production launcher preserves only validated scoped skill storage", async () => {
  const fixture = await mkdtemp(join(tmpdir(), "bakery-skill-launcher-"));
  const captureServer = await makeCaptureServer();
  try {
    const skillRoot = `${fixture}/skill-store`;
    const secretsKeyFile = `${fixture}/secrets.key`;
    const providerFixtureFile = `${fixture}/provider.json`;
    const unrelatedReadPath = `${fixture}/unrelated-read`;
    const unrelatedWritePath = `${fixture}/unrelated-write`;
    await mkdir(skillRoot, { mode: 0o700 });
    await writeFile(secretsKeyFile, "private-key", { mode: 0o600 });
    await writeFile(providerFixtureFile, "{}", { mode: 0o600 });
    await writeFile(unrelatedReadPath, "private");

    const configured = await launch(captureServer, {
      BAKERY_ENV: "test",
      BAKERY_SECRETS_KEY_FILE: secretsKeyFile,
      BAKERY_SECRET_IDENTITY_PROVIDER_FIXTURE_FILE: providerFixtureFile,
      BAKERY_SKILL_FILE_ROOT: skillRoot,
      BAKERY_LAUNCHER_UNRELATED_SECRET: "must-not-cross",
    });
    assertEquals(configured.code, 0, decoder.decode(configured.stderr));
    const configuredCapture = captured(configured);
    const args = configuredCapture.execArgv;
    assertEquals(configuredCapture.skillRoot, skillRoot);
    assertEquals(configuredCapture.unrelated, "absent");
    assertEquals(args[0], "--permission");
    assert(args.includes(`--allow-fs-read=${skillRoot}`));
    assert(args.includes(`--allow-fs-write=${skillRoot}`));
    assert(args.includes(`--allow-fs-read=${root}`));
    assert(args.includes(`--allow-fs-read=${secretsKeyFile}`));
    assert(args.includes(`--allow-fs-read=${providerFixtureFile}`));
    assert(!args.includes(`--allow-fs-write=${secretsKeyFile}`));
    assert(!args.includes(`--allow-fs-write=${providerFixtureFile}`));
    assert(!args.some((argument) => argument === "--allow-fs-write=*"));
    assert(!args.some((argument) => argument === "--allow-fs-read=*"));
    assertEquals(configuredCapture.main, `${captureServer}/src/main.ts`);

    const probeArgs = [
      ...args,
      "../../tests/fixtures/skill-launcher-permission-probe.ts",
      unrelatedReadPath,
      unrelatedWritePath,
    ];
    const probe = await commandOutput(process.execPath, {
      args: probeArgs,
      cwd: serverRoot,
      clearEnv: true,
      env: {
        PATH: "/usr/bin:/bin",
        FORCE_COLOR: "0",
        BAKERY_ENV: "test",
        BAKERY_SKILL_FILE_ROOT: skillRoot,
      },
    });
    assertEquals(probe.code, 0, decoder.decode(probe.stderr));
    await assertRejectsNotFound(unrelatedWritePath);

    const absent = await launch(captureServer, {
      BAKERY_ENV: "test",
      BAKERY_LAUNCHER_UNRELATED_SECRET: "must-not-cross",
    });
    assertEquals(absent.code, 0, decoder.decode(absent.stderr));
    const absentCapture = captured(absent);
    const absentArgs = absentCapture.execArgv;
    assertEquals(absentCapture.skillRoot, "");
    assertEquals(absentCapture.unrelated, "absent");
    const reads = absentArgs.filter((argument) =>
      argument.startsWith("--allow-fs-read=")
    );
    const writes = absentArgs.filter((argument) =>
      argument.startsWith("--allow-fs-write=")
    );
    assertEquals(reads.length, 3, reads.join(" "));
    assertEquals(reads[0], `--allow-fs-read=${root}`);
    const runFolder = reads[1].slice("--allow-fs-read=".length);
    assertMatch(
      runFolder,
      /\/bakery-repository-checks-\d+\/run-\d+\.[A-Za-z0-9]+$/,
    );
    assertMatch(
      reads[2],
      /\/bakery-repository-checks-\d+\/run-\d+\.broker\.[A-Za-z0-9]+\/exec\.sock$/,
    );
    assertEquals(writes, [`--allow-fs-write=${runFolder}`]);
    assertEquals(absentCapture.main, `${captureServer}/src/main.ts`);
  } finally {
    await rm(captureServer, { recursive: true, force: true });
    await rm(fixture, { recursive: true, force: true });
  }
});

async function assertRejectsNotFound(path: string): Promise<void> {
  try {
    await lstat(path);
    throw new Error(`unexpected file: ${path}`);
  } catch (error) {
    assert(isNotFound(error));
  }
}

test("production launcher rejects unsafe skill roots before Node", async () => {
  const fixture = await mkdtemp(
    join(tmpdir(), "bakery-skill-launcher-invalid-"),
  );
  const captureServer = await makeCaptureServer();
  try {
    for (
      const invalid of [
        "relative/root",
        "--allow-all",
        "/tmp/root, --allow-all",
        "/tmp/root\nnext",
        "/tmp/root/../outside",
      ]
    ) {
      const result = await launch(captureServer, {
        BAKERY_ENV: "test",
        BAKERY_SKILL_FILE_ROOT: invalid,
      });
      assertEquals(result.code, 1);
      assertStringIncludes(
        decoder.decode(result.stderr),
        "SKILL_FILE_ROOT_INVALID",
      );
      assertEquals(decoder.decode(result.stdout), "");
    }
  } finally {
    await rm(captureServer, { recursive: true, force: true });
    await rm(fixture, { recursive: true, force: true });
  }
});
