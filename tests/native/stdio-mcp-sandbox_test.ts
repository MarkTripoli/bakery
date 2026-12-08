import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  launchStdioMcpServer,
  pinStdioCommand,
  StdioMcpError,
} from "../../apps/worker/src/stdio-mcp.ts";
import { makeTempFile } from "../helpers/temp.ts";
import process from "node:process";
import { test } from "node:test";

const FIXTURE = new URL(
  "../fixtures/stdio-mcp/fixture-server.sh",
  import.meta.url,
).pathname;
async function fixtureDigest(): Promise<string> {
  return createHash("sha256").update(await readFile(FIXTURE)).digest("hex");
}

async function withListener<T>(fn: (port: number) => Promise<T>): Promise<T> {
  const server = createServer((socket) => socket.destroy());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  try {
    return await fn(port);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function probe(allowlist: string[]) {
  const secret = await makeTempFile({ prefix: "bakery-441-host-" });
  process.env.BAKERY_SECRET = "worker-only";
  try {
    return await withListener(async (port) => {
      const server = await launchStdioMcpServer({
        command: FIXTURE,
        args: [String(port)],
        artifactDigest: await fixtureDigest(),
      }, { allowlist });
      try {
        const listed = await server.listTools();
        assertEquals(
          listed.tools.map((tool) => (tool as { name: string }).name),
          ["echo", "probe"],
        );
        const echoed = await server.callTool("echo", { text: "hi" });
        assertEquals(echoed, {
          content: [{ type: "text", text: "hi" }],
          isError: false,
        });
        const seen = await server.callTool("probe", { path: secret });
        return {
          isolation: server.isolation,
          ...JSON.parse((seen.content[0] as { text: string }).text),
        };
      } finally {
        await server.close();
      }
    });
  } finally {
    delete process.env.BAKERY_SECRET;
    await rm(secret);
  }
}

test("a third-party stdio server runs in the T1 sandbox: no host files, no network, no worker env", async () => {
  const seen = await probe([]);
  assertEquals(seen.isolation, "sandbox");
  assertEquals(seen.pathVisible, false);
  assert(seen.network !== "connected", `network ${seen.network}`);
  assertEquals(seen.home, "/tmp");
  assertEquals(seen.secret, null);
});

test("an operator-allowlisted stdio server runs outside the sandbox with a cleared environment", async () => {
  const seen = await probe([await fixtureDigest()]);
  assertEquals(seen.isolation, "allowlisted");
  assertEquals(seen.pathVisible, true);
  assertEquals(seen.network, "connected");
  assertEquals(seen.secret, null);
});

test("a command whose digest is not the pinned one is refused and never runs", async () => {
  const error = await assertRejects(
    () =>
      launchStdioMcpServer({
        command: FIXTURE,
        args: [],
        artifactDigest: "0".repeat(64),
      }, { allowlist: [] }),
    StdioMcpError,
  );
  assertEquals(error.code, "STDIO_MCP_ARTIFACT_MISMATCH");
});

test("a FIFO named as the command is refused at once, without waiting for a writer", async () => {
  const workDir = await mkdtemp(join(tmpdir(), "bakery-pin-fifo-"));
  try {
    const fifo = join(workDir, "fifo");
    execFileSync("mkfifo", [fifo]);
    await assertRejects(
      () =>
        pinStdioCommand({
          command: fifo,
          args: [],
          artifactDigest: "a".repeat(64),
        }, { allowlist: [], workDir }),
      StdioMcpError,
      "STDIO_MCP_COMMAND_NOT_A_FILE",
    );
    assertEquals(await readdir(workDir), ["fifo"]);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});
