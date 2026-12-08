import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertEquals } from "../helpers/assert.ts";
import { nodeDirectory } from "../helpers/node-directory.ts";
import {
  REPOSITORY_INSPECTION_CHILD,
  repositoryInspectionChild,
} from "../../apps/worker/src/repository-inspection-child.ts";
import { test } from "node:test";

const payload = JSON.stringify({
  input: {
    source: { manifestDigest: "digest" },
    profile: {
      config: {
        checkPolicy: {
          tools: [{ tool: "node" }, { tool: "deno" }],
          checks: [
            {
              id: "version",
              template: "tool.version.v1",
              tool: "node",
              required: true,
              paths: [],
            },
            {
              id: "deno",
              template: "deno.check.v1",
              tool: "deno",
              required: false,
              paths: ["mod.ts"],
            },
            {
              id: "source",
              template: "source.integrity.v1",
              required: true,
              paths: [],
            },
          ],
        },
      },
    },
  },
  receipt: {
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    workerHostId: "host",
  },
  sourceDirectory: "/usr",
  startedAt: new Date().toISOString(),
});

function inspect(
  child: string,
  input: string,
  temporary = tmpdir(),
): [string, string][] {
  const run = spawnSync(join(nodeDirectory, "node"), [
    "-e",
    `(async () => {\n${child}\n})();`,
  ], {
    input,
    encoding: "utf8",
    env: { ...process.env, TMPDIR: temporary },
  });
  assertEquals(run.status, 0, run.stderr);
  const report = JSON.parse(run.stdout);
  assertEquals(report.host.os, "linux");
  return report.checks.map((check: { id: string; status: string }) => [
    check.id,
    check.status,
  ]);
}

test("the inspection child reports a check tool the host lacks as missing", () => {
  assertEquals(
    inspect(
      repositoryInspectionChild({ deno: "/nonexistent/deno" }),
      payload,
    ),
    [["version", "passed"], ["deno", "missing"], ["source", "passed"]],
  );
});

const hostDeno = spawnSync("deno", ["eval", "console.log(Deno.execPath())"], {
  encoding: "utf8",
}).stdout?.trim();

test(
  "deno.check.v1 passes code that type-checks and fails code that does not",
  { skip: !hostDeno },
  () => {
    const source = mkdtempSync(join(tmpdir(), "inspection-deno-check-"));
    try {
      writeFileSync(join(source, "good.ts"), "export const n: number = 1;\n");
      writeFileSync(
        join(source, "bad.ts"),
        'export const n: number = "one";\n',
      );
      const request = JSON.parse(payload);
      request.sourceDirectory = source;
      request.input.profile.config.checkPolicy = {
        tools: [{ tool: "deno" }],
        checks: ["good", "bad"].map((id) => ({
          id,
          template: "deno.check.v1",
          tool: "deno",
          required: true,
          paths: [`${id}.ts`],
        })),
      };
      assertEquals(
        inspect(
          repositoryInspectionChild({ deno: hostDeno }),
          JSON.stringify(request),
          source,
        ),
        [["good", "passed"], ["bad", "failed"]],
      );
    } finally {
      rmSync(source, { recursive: true, force: true });
    }
  },
);

test("the inspection child gives deno a cache directory under the temporary directory", () => {
  const source = mkdtempSync(join(tmpdir(), "inspection-deno-cache-"));
  try {
    const deno = join(source, "deno");
    writeFileSync(
      deno,
      `#!/bin/sh
[ "$1" = --version ] && echo deno-stand-in && exit 0
[ "$DENO_DIR" = "${source}/deno-cache" ]
`,
      { mode: 0o755 },
    );
    const request = JSON.parse(payload);
    request.sourceDirectory = source;
    request.input.profile.config.checkPolicy = {
      tools: [{ tool: "deno" }],
      checks: [{
        id: "cache",
        template: "deno.check.v1",
        tool: "deno",
        required: true,
        paths: ["cache.ts"],
      }],
    };
    assertEquals(
      inspect(
        repositoryInspectionChild({ deno }),
        JSON.stringify(request),
        source,
      ),
      [["cache", "passed"]],
    );
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
});

test("an expired receipt stops the inspection child before it reports", () => {
  const expired = JSON.parse(payload);
  expired.receipt.expiresAt = new Date(Date.now() - 1_000).toISOString();
  const run = spawnSync(join(nodeDirectory, "node"), [
    "-e",
    `(async () => {\n${REPOSITORY_INSPECTION_CHILD}\n})();`,
  ], { input: JSON.stringify(expired), encoding: "utf8" });
  assertEquals(run.status, 126);
  assertEquals(run.stdout, "");
});
