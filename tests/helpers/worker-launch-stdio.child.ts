import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { readWorkerConfig } from "../../apps/worker/src/config.ts";
import { launchStdioMcpServer } from "../../apps/worker/src/stdio-mcp.ts";

const specs = JSON.parse(Deno.args[0]!) as {
  command: string;
  args: string[];
  artifactDigest: string;
}[];
const config = readWorkerConfig();
const calls = [];
for (const spec of specs) {
  const server = await launchStdioMcpServer(spec, {
    allowlist: config.mcpStdioAllowlist ?? [],
    workDir: config.mcpStdioWorkDir,
  });
  try {
    const answer = await server.callTool("echo", {});
    calls.push({ isolation: server.isolation, content: answer.content });
  } finally {
    await server.close();
  }
}
const { command, artifactDigest } = specs[0]!;
const state = async (descriptor: Deno.PermissionDescriptor) =>
  (await Deno.permissions.query(descriptor)).state;
console.log(
  "STDIO_LAUNCH " + JSON.stringify({
    calls,
    wider: {
      readProgramFolder: await state({ name: "read", path: dirname(command) }),
      writeProgram: await state({ name: "write", path: command }),
      writeTemp: await state({ name: "write", path: tmpdir() }),
      runProgram: await state({ name: "run", command }),
      writeRunCopy: await state({
        name: "write",
        path: join(config.stateDir, "mcp-stdio", artifactDigest, "server"),
      }),
    },
  }),
);
