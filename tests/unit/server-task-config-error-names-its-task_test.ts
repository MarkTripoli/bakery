import { assertStringIncludes } from "@std/assert";
import { nodeScriptArgs } from "../helpers/node-child.ts";

const tasks = new URL("../../apps/server/src/tasks.ts", import.meta.url)
  .pathname;

Deno.test("a register-oauth-client configuration error names that task", async () => {
  const result = await new Deno.Command(Deno.execPath(), {
    args: [...nodeScriptArgs(), tasks, "register-oauth-client"],
    clearEnv: true,
    env: {
      PATH: Deno.env.get("PATH") ?? "",
      DATABASE_URL: "postgres://bakery@127.0.0.1:1/bakery",
      BETTER_AUTH_SECRET: "short",
    },
    stdout: "piped",
    stderr: "piped",
  }).output();
  assertStringIncludes(
    new TextDecoder().decode(result.stderr),
    "bakery-server register-oauth-client: AUTH_CONFIGURATION_INVALID:",
  );
});
