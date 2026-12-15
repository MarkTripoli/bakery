import { spawnSync } from "node:child_process";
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
          tools: [{ tool: "node" }, { tool: "git" }],
          checks: [
            {
              id: "version",
              template: "tool.version.v1",
              tool: "node",
              required: true,
              paths: [],
            },
            {
              id: "git",
              template: "tool.version.v1",
              tool: "git",
              required: false,
              paths: [],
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
      repositoryInspectionChild({ git: "/nonexistent/git" }),
      payload,
    ),
    [["version", "passed"], ["git", "missing"], ["source", "passed"]],
  );
});

test("the inspection child runs nothing for a stored deno.check.v1 check", () => {
  const request = JSON.parse(payload);
  request.input.profile.config.checkPolicy = {
    tools: [{ tool: "node" }],
    checks: [{
      id: "legacy",
      template: "deno.check.v1",
      tool: "node",
      required: true,
      paths: ["mod.ts"],
    }],
  };
  assertEquals(
    inspect(REPOSITORY_INSPECTION_CHILD, JSON.stringify(request)),
    [["legacy", "unsupported"]],
  );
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
