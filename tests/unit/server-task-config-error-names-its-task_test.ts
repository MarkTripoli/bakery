import { test } from "node:test";
import { spawnSync } from "node:child_process";
import process from "node:process";
import { assertStringIncludes } from "../helpers/assert.ts";
import { nodeScriptArgs } from "../helpers/node-child.ts";

const tasks = new URL("../../apps/server/src/tasks.ts", import.meta.url)
  .pathname;

test("a register-oauth-client configuration error names that task", () => {
  const result = spawnSync(
    process.execPath,
    [...nodeScriptArgs(), tasks, "register-oauth-client"],
    {
      env: {
        PATH: process.env.PATH ?? "",
        DATABASE_URL: "postgres://bakery@127.0.0.1:1/bakery",
        BETTER_AUTH_SECRET: "short",
      },
      encoding: "utf8",
    },
  );
  assertStringIncludes(
    result.stderr,
    "bakery-server register-oauth-client: AUTH_CONFIGURATION_INVALID:",
  );
});
