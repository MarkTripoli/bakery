import { test } from "node:test";
import { spawnSync } from "node:child_process";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { nodeScriptArgs } from "../helpers/node-child.ts";
import { assertEquals } from "../helpers/assert.ts";
import {
  canonicalJson,
  sha256Hex,
} from "../../apps/server/src/platform/canonical-json.ts";

test("the repository read-permission helper runs with the one variable run-main grants it", async () => {
  const mapping = {
    organizationId: crypto.randomUUID(),
    applicationId: crypto.randomUUID(),
    repositoryUuid: crypto.randomUUID(),
    bareRepositoryPath: "/srv/repositories/shop.git",
    mappingRevision: "1",
    snapshotSha: "a".repeat(40),
    status: "active",
  };
  const entry = {
    ...mapping,
    mappingDigest: await sha256Hex(canonicalJson(mapping)),
  };
  const result = spawnSync(
    process.execPath,
    [
      ...nodeScriptArgs(),
      "scripts/trusted-repository-read-permissions.ts",
    ],
    {
      cwd: fileURLToPath(new URL("../../apps/server/", import.meta.url)),
      env: {
        ...process.env,
        BAKERY_TRUSTED_REPOSITORIES_JSON: JSON.stringify({
          schemaVersion: 1,
          entries: [entry],
        }),
      },
      encoding: "utf8",
    },
  );
  assertEquals(
    { code: result.status, paths: result.stdout.trim() },
    { code: 0, paths: mapping.bareRepositoryPath },
    result.stderr,
  );
});
