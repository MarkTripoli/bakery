import { assertEquals, assertRejects } from "../helpers/assert.ts";
import { join } from "node:path";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { test } from "node:test";
import {
  claudeCredentialSecrets,
  writeClaudeSignInCopy,
} from "../../apps/worker/src/claude-credentials.ts";
import { prepareClaudeAuth } from "../../apps/worker/src/claude-harness.ts";
import { makeTempDir } from "../helpers/temp.ts";

const ACCESS = "sk-ant-oat01-SYNTHETIC-accessaaaaaaaaaaaaaaaa";
const REFRESH = "sk-ant-ort01-SYNTHETIC-refreshbbbbbbbbbbbbbbb";
const MCP_TOKEN = "mcp-server-token-SYNTHETIC-ccccccccccccccc";

function realisticCredentials(): Record<string, unknown> {
  const mcpOAuth = Object.fromEntries(
    Array.from({ length: 40 }, (_, index) => [
      `server-${index}|${index.toString(16).padStart(16, "0")}`,
      {
        serverName: `server-${index}`,
        serverUrl: `https://mcp-${index}.example.com/mcp`,
        clientId: `client-${index}-SYNTHETIC-dddddddddddd`,
        accessToken: `${MCP_TOKEN}-${index}`,
        refreshToken: `${MCP_TOKEN}-refresh-${index}`,
        expiresAt: 1_790_000_000_000 + index,
        scope: "read write",
      },
    ]),
  );
  return {
    claudeAiOauth: {
      accessToken: ACCESS,
      refreshToken: REFRESH,
      expiresAt: 1_790_000_000_000,
      scopes: ["user:inference", "user:profile", "user:sessions:claude_code"],
      subscriptionType: "max",
      rateLimitTier: "default_claude_max_20x",
    },
    mcpOAuth,
  };
}

async function withDirectory(
  body: (directory: string) => Promise<void>,
): Promise<void> {
  const directory = await makeTempDir({ prefix: "bakery-claude-creds-" });
  try {
    await body(directory);
  } finally {
    await rm(directory, { recursive: true });
  }
}

test("a real-sized Claude credentials file with many MCP sign-ins yields the Claude tokens", async () => {
  await withDirectory(async (directory) => {
    const file = join(directory, ".credentials.json");
    await writeFile(file, JSON.stringify(realisticCredentials(), null, 2));
    const secrets = await claudeCredentialSecrets(file);
    assertEquals([...secrets].sort(), [ACCESS, REFRESH].sort());
  });
});

test("the job copy of the Claude credentials keeps only the Claude sign-in", async () => {
  await withDirectory(async (directory) => {
    const source = join(directory, "source");
    const destination = join(directory, "destination");
    const sourceFile = join(source, ".credentials.json");
    assertEquals(
      await writeClaudeSignInCopy(join(directory, "absent.json"), sourceFile),
      false,
    );
    await mkdir(source, { recursive: true });
    await writeFile(sourceFile, JSON.stringify(realisticCredentials()));
    await prepareClaudeAuth(source, destination);
    const copiedFile = join(destination, ".credentials.json");
    const copied = JSON.parse(await readFile(copiedFile, "utf8"));
    assertEquals(Object.keys(copied), ["claudeAiOauth"]);
    assertEquals(copied.claudeAiOauth.accessToken, ACCESS);
    assertEquals((await stat(copiedFile)).mode & 0o777, 0o600);
    assertEquals("refreshToken" in copied.claudeAiOauth, false);
    assertEquals(copied.claudeAiOauth.expiresAt, 1_790_000_000_000);
    assertEquals(copied.claudeAiOauth.subscriptionType, "max");
    assertEquals(await claudeCredentialSecrets(copiedFile), [ACCESS]);
    assertEquals(
      [...await claudeCredentialSecrets(sourceFile)].sort(),
      [ACCESS, REFRESH].sort(),
    );
  });
});

test("a Claude credentials file over the size bound or without a Claude sign-in is not used", async () => {
  await withDirectory(async (directory) => {
    const source = join(directory, "source");
    await mkdir(source, { recursive: true });
    const sourceFile = join(source, ".credentials.json");
    await writeFile(
      sourceFile,
      JSON.stringify({ ...realisticCredentials(), pad: "p".repeat(1_100_000) }),
    );
    await assertRejects(
      () => claudeCredentialSecrets(sourceFile),
      Error,
      "HARNESS_CREDENTIAL_FILE_INVALID",
    );
    await assertRejects(
      () => prepareClaudeAuth(source, join(directory, "a")),
      Error,
      "CLAUDE_HARNESS_AUTH_UNAVAILABLE",
    );
    await writeFile(sourceFile, JSON.stringify({ mcpOAuth: {} }));
    await assertRejects(
      () => prepareClaudeAuth(source, join(directory, "b")),
      Error,
      "CLAUDE_HARNESS_AUTH_UNAVAILABLE",
    );
  });
});

test("the job copy replaces a planted link instead of writing through it", async () => {
  await withDirectory(async (directory) => {
    const source = join(directory, "source");
    const destination = join(directory, "destination");
    const outside = join(directory, "outside.json");
    await mkdir(source, { recursive: true });
    await mkdir(destination, { recursive: true, mode: 0o755 });
    await writeFile(
      join(source, ".credentials.json"),
      JSON.stringify(realisticCredentials()),
    );
    await writeFile(outside, "untouched");
    await symlink(outside, join(destination, ".credentials.json"));
    await prepareClaudeAuth(source, destination);
    assertEquals(await readFile(outside, "utf8"), "untouched");
    const copiedFile = join(destination, ".credentials.json");
    assertEquals((await lstat(copiedFile)).isSymbolicLink(), false);
    assertEquals((await stat(destination)).mode & 0o777, 0o700);
    assertEquals(await readdir(destination), [".credentials.json"]);
  });
});
