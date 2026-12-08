import { assert, assertEquals } from "@std/assert";
import {
  READ_AND_OPERATE,
  TEST_REDIRECT_URI,
} from "../../helpers/oauth-mcp.ts";

type OneOffStack = {
  ownerDatabaseUrl: string;
  runOneOff(args: string[]): Promise<{ success: boolean; output: string }>;
};

export async function registerOauthClient(
  stack: OneOffStack,
  name: string,
): Promise<string> {
  const containerOwnerUrl = stack.ownerDatabaseUrl.replace(
    /@[^/]+\//,
    "@postgres:5432/",
  );
  const result = await stack.runOneOff([
    "run",
    "--rm",
    "-T",
    "-e",
    `DATABASE_URL=${containerOwnerUrl}`,
    "server",
    "node",
    "--permission",
    "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
    "--allow-fs-read=/workspace",
    "apps/server/src/tasks.ts",
    "register-oauth-client",
    "--name",
    name,
    "--redirect-uri",
    TEST_REDIRECT_URI,
    "--scopes",
    READ_AND_OPERATE.join(" "),
  ]);
  assert(result.success, `register-oauth-client failed: ${result.output}`);
  const clientIds = result.output.split("\n").map((line) => line.trim())
    .filter((line) => /^[A-Za-z0-9_-]{32,}$/.test(line));
  assertEquals(clientIds.length, 1, result.output);
  return clientIds[0]!;
}
