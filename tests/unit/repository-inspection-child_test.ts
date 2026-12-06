import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { assertEquals } from "@std/assert";
import { nodeDirectory } from "../helpers/node-directory.ts";
import { REPOSITORY_INSPECTION_CHILD } from "../../apps/worker/src/repository-inspection-child.ts";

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

Deno.test("the inspection child runs on node and reports each tool and check", () => {
  const run = spawnSync(join(nodeDirectory, "node"), [
    "-e",
    `(async () => {\n${REPOSITORY_INSPECTION_CHILD}\n})();`,
  ], { input: payload, encoding: "utf8" });
  assertEquals(run.status, 0, run.stderr);
  const report = JSON.parse(run.stdout);
  assertEquals(
    report.checks.map((check: { id: string; status: string }) => [
      check.id,
      check.status,
    ]),
    [["version", "passed"], ["deno", "missing"], ["source", "passed"]],
  );
  assertEquals(report.host.os, "linux");
});

Deno.test("an expired receipt stops the inspection child before it reports", () => {
  const expired = JSON.parse(payload);
  expired.receipt.expiresAt = new Date(Date.now() - 1_000).toISOString();
  const run = spawnSync(join(nodeDirectory, "node"), [
    "-e",
    `(async () => {\n${REPOSITORY_INSPECTION_CHILD}\n})();`,
  ], { input: JSON.stringify(expired), encoding: "utf8" });
  assertEquals(run.status, 126);
  assertEquals(run.stdout, "");
});
