import { test } from "node:test";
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
  const result = await new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "--no-prompt",
      "--allow-env=BAKERY_TRUSTED_REPOSITORIES_JSON",
      "scripts/trusted-repository-read-permissions.ts",
    ],
    cwd: new URL("../../apps/server/", import.meta.url),
    env: {
      BAKERY_TRUSTED_REPOSITORIES_JSON: JSON.stringify({
        schemaVersion: 1,
        entries: [entry],
      }),
    },
  }).output();
  const decoder = new TextDecoder();
  assertEquals(
    { code: result.code, paths: decoder.decode(result.stdout).trim() },
    { code: 0, paths: mapping.bareRepositoryPath },
    decoder.decode(result.stderr),
  );
});
