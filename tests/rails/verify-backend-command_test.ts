import { readFile } from "node:fs/promises";
import { assert, assertEquals, assertMatch, assertThrows } from "@std/assert";
import {
  assertFullAcceptanceCases,
  formatFullAcceptanceCase,
  FULL_ACCEPTANCE_REQUIRED_CASES,
  parseFullAcceptanceCases,
} from "../helpers/full-acceptance/cases.ts";
import {
  CLOUD_CREDENTIAL_ENVIRONMENT,
  cloudCredentialsPresent,
  collectRevision,
  composeImages,
  CREDENTIAL_REFUSAL_EXIT,
  missingE2eScenarios,
  parseVerifyBackendArgs,
  runVerifyBackend,
  stepCommand,
  VERIFY_BACKEND_REQUIRED_E2E_SCENARIOS,
  VERIFY_BACKEND_STEPS,
  type VerifyBackendCapture,
  VerifyBackendManifestSchema,
  type VerifyBackendRevision,
} from "../../scripts/verify-backend.ts";
import { commandOutput } from "../helpers/command-output.ts";

const root = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");

const REVISION: VerifyBackendRevision = {
  gitSha: "a".repeat(40),
  dirty: false,
  pnpmLockSha256: "b".repeat(64),
  denoLockSha256: "c".repeat(64),
  images: ["postgres:18-alpine@sha256:" + "d".repeat(64)],
  migrations: { count: 3, checksum: "e".repeat(64) },
};

function harness(exitCodes: Partial<Record<string, number>> = {}) {
  const ran: string[] = [];
  const written: { path: string; text: string }[] = [];
  const logs: string[] = [];
  let clock = 1_700_000_000_000;
  return {
    ran,
    written,
    logs,
    options: (args: string[], environment: Record<string, string> = {}) => ({
      root: "/repo",
      args,
      environment,
      runner: (command: readonly string[]) => {
        const step = command.at(-1)!.replace(/^test:/, "");
        ran.push(step);
        clock += 5;
        return Promise.resolve(exitCodes[step] ?? 0);
      },
      capture: (() => {
        throw new Error("capture must not run in this test");
      }) as VerifyBackendCapture,
      now: () => clock,
      log: (line: string) => logs.push(line),
      writeManifest: (path: string, text: string) => {
        written.push({ path, text });
        return Promise.resolve();
      },
      revision: () => Promise.resolve(REVISION),
      toolchain: () => Promise.resolve({ node: "v24.1.0" }),
      fileExists: () => true,
    }),
  };
}

Deno.test("verify:backend refuses cloud credentials before anything runs", async () => {
  for (
    const name of [
      ...CLOUD_CREDENTIAL_ENVIRONMENT.exact,
      "AWS_ACCESS_KEY_ID",
      "AZURE_CLIENT_SECRET",
    ]
  ) {
    const h = harness();
    const result = await runVerifyBackend(
      h.options([], { PATH: "/usr/bin", [name]: "secret-value" }),
    );
    assertEquals(result.exitCode, CREDENTIAL_REFUSAL_EXIT, name);
    assertEquals(h.ran, [], name);
    assertEquals(h.written, [], name);
    assert(h.logs.join("\n").includes(name), name);
    assert(!h.logs.join("\n").includes("secret-value"), "value leaked");
  }
});

Deno.test("credential detection ignores empty and unrelated variables", () => {
  assertEquals(
    cloudCredentialsPresent({
      GITHUB_TOKEN: "",
      PATH: "/bin",
      HOME: "/h",
      AWSOME: "x",
      GH_TOKEN: "t",
      AWS_PROFILE: "p",
    }),
    ["AWS_PROFILE", "GH_TOKEN"],
  );
});

Deno.test("a login directory counts only when it holds the login file", () => {
  const environment = { CODEX_HOME: "/empty", CLAUDE_CONFIG_DIR: "/claude" };
  // The lanes point CODEX_HOME at an empty directory: that is not a credential.
  assertEquals(cloudCredentialsPresent(environment, () => false), []);
  assertEquals(
    cloudCredentialsPresent(
      environment,
      (path) =>
        path === "/empty/auth.json" || path === "/claude/.credentials.json",
    ),
    ["CLAUDE_CONFIG_DIR", "CODEX_HOME"],
  );
});

Deno.test("verify:backend runs every step in order by default", async () => {
  const h = harness();
  const result = await runVerifyBackend(h.options([]));
  assertEquals(result.exitCode, 0);
  assertEquals(h.ran, [...VERIFY_BACKEND_STEPS]);
  assertEquals(VERIFY_BACKEND_STEPS, [
    "typecheck",
    "rails",
    "unit",
    "contract",
    "integration",
    "security",
    "recovery",
    "e2e",
  ]);
  const manifest = VerifyBackendManifestSchema.parse(
    JSON.parse(h.written[0]!.text),
  );
  assertEquals(manifest.outcome, "passed");
  assertEquals(manifest.revision, REVISION);
  assertEquals(manifest.toolchain, { node: "v24.1.0" });
  assertEquals(manifest.steps.map((step) => step.step), [
    ...VERIFY_BACKEND_STEPS,
  ]);
  assert(
    manifest.steps.every((step) =>
      step.exitCode === 0 && step.durationMs === 5
    ),
  );
  assertEquals(manifest.steps[0]!.command, ["pnpm", "typecheck"]);
  assertEquals(manifest.steps[1]!.command, ["pnpm", "test:rails"]);
  assertMatch(
    h.written[0]!.path,
    /^\/repo\/\.scratch\/verify-backend\/aaaaaaaaaaaa-.*\.json$/,
  );
  assertEquals(result.manifestPath, h.written[0]!.path);
});

Deno.test("verify:backend stops at the first failing step and records it", async () => {
  const h = harness({ unit: 7 });
  const result = await runVerifyBackend(h.options(["--out", "/x/m.json"]));
  assertEquals(result.exitCode, 1);
  assertEquals(h.ran, ["typecheck", "rails", "unit"]);
  const manifest = VerifyBackendManifestSchema.parse(
    JSON.parse(h.written[0]!.text),
  );
  assertEquals(manifest.outcome, "failed");
  assertEquals(manifest.steps.map((step) => [step.step, step.exitCode]), [
    ["typecheck", 0],
    ["rails", 0],
    ["unit", 7],
  ]);
  assertEquals(h.written[0]!.path, "/x/m.json");
});

Deno.test("--lanes narrows the run but keeps the fixed order", async () => {
  assertEquals(parseVerifyBackendArgs(["--lanes=e2e,rails"]).lanes, [
    "rails",
    "e2e",
  ]);
  const h = harness();
  const result = await runVerifyBackend(
    h.options(["--lanes", "unit,typecheck"]),
  );
  assertEquals(result.exitCode, 0);
  assertEquals(h.ran, ["typecheck", "unit"]);
  const bad = harness();
  assertEquals(
    (await runVerifyBackend(bad.options(["--lanes", "unit,nope"]))).exitCode,
    2,
  );
  assertEquals(bad.ran, []);
});

Deno.test("the manifest schema rejects an image without a digest", () => {
  const parsed = VerifyBackendManifestSchema.safeParse({
    schema: "bakery.verify-backend/v2",
    startedAt: new Date(0).toISOString(),
    outcome: "passed",
    revision: { ...REVISION, images: ["postgres:18-alpine"] },
    toolchain: { node: "v24.1.0" },
    requestedSteps: ["rails"],
    steps: [],
  });
  assertEquals(parsed.success, false);
});

Deno.test("revision facts come from this checkout", async () => {
  const capture: VerifyBackendCapture = async (command, { cwd }) => {
    const output = await commandOutput(command[0]!, {
      args: command.slice(1),
      cwd,
      stdout: "piped",
      stderr: "null",
    });
    return {
      code: output.code,
      stdout: new TextDecoder().decode(output.stdout),
    };
  };
  const revision = await collectRevision(root, capture);
  const head = await capture(["git", "rev-parse", "HEAD"], { cwd: root });
  assertEquals(revision.gitSha, head.stdout.trim());
  const sha = async (path: string) =>
    [
      ...new Uint8Array(
        await crypto.subtle.digest(
          "SHA-256",
          await readFile(root + "/" + path),
        ),
      ),
    ]
      .map((byte) => byte.toString(16).padStart(2, "0")).join("");
  assertEquals(revision.pnpmLockSha256, await sha("pnpm-lock.yaml"));
  assertEquals(revision.denoLockSha256, await sha("deno.lock"));
  const compose = await readFile(root + "/infra/compose.yaml", "utf8");
  assertEquals(revision.images, composeImages(compose));
  assert(revision.images.length > 0);
  assert(revision.images.every((image) => /@sha256:[0-9a-f]{64}$/.test(image)));
  assert(revision.migrations.count > 0);
  assertMatch(revision.migrations.checksum, /^[0-9a-f]{64}$/);
});

Deno.test("package.json defines the script every verify:backend step runs", async () => {
  const pkg = JSON.parse(await readFile(root + "/package.json", "utf8")) as {
    scripts: Record<string, string>;
  };
  const missing = VERIFY_BACKEND_STEPS
    .map((step) => stepCommand(step))
    .map((command) => command.at(-1)!)
    .filter((script) => !pkg.scripts[script]);
  assertEquals(missing, []);
});

Deno.test("package.json wires verify:backend to the script", async () => {
  const pkg = JSON.parse(await readFile(root + "/package.json", "utf8"));
  assert(
    String(pkg.scripts["verify:backend"]).endsWith(
      " scripts/verify-backend.ts",
    ),
  );
});

Deno.test("the #50 full acceptance scenario is in the e2e lane verify:backend runs by default", () => {
  assert((VERIFY_BACKEND_STEPS as readonly string[]).includes("e2e"));
  assertEquals(missingE2eScenarios(root), []);
  for (const path of VERIFY_BACKEND_REQUIRED_E2E_SCENARIOS) {
    // scripts/run-tests.ts e2e runs every *_test.ts under tests/e2e.
    assertMatch(path, /^tests\/e2e\/[^/]+_test\.ts$/);
  }
});

Deno.test("verify:backend refuses to start when a required e2e scenario is missing", async () => {
  const run = harness();
  const result = await runVerifyBackend({
    ...run.options([]),
    fileExists: () => false,
  });
  assertEquals(result.exitCode, 2);
  assertEquals(run.ran, []);
  assert(run.logs.some((line) => line.includes("required e2e scenario")));
  const narrowed = harness();
  const unit = await runVerifyBackend({
    ...narrowed.options(["--lanes", "unit"]),
    fileExists: () => false,
  });
  assertEquals(unit.exitCode, 0);
});

Deno.test("the full acceptance run fails unless every required case passed, in order", () => {
  const passed = FULL_ACCEPTANCE_REQUIRED_CASES.map((name) => ({
    name,
    outcome: "passed" as const,
    facts: {},
  }));
  const output = ["noise", ...passed.map(formatFullAcceptanceCase)].join("\n");
  assertFullAcceptanceCases(parseFullAcceptanceCases(output));
  assertThrows(
    () => assertFullAcceptanceCases(passed.slice(1)),
    Error,
    "FULL_ACCEPTANCE_CASES_INCOMPLETE",
  );
  assertThrows(
    () => assertFullAcceptanceCases([...passed].reverse()),
    Error,
    "FULL_ACCEPTANCE_CASES_INCOMPLETE",
  );
  assertThrows(
    () => assertFullAcceptanceCases([...passed, passed[0]!]),
    Error,
    "FULL_ACCEPTANCE_CASES_INCOMPLETE",
  );
});
