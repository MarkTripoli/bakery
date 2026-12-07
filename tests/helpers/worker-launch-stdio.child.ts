import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { readWorkerConfig } from "../../apps/worker/src/config.ts";
import { launchStdioMcpServer } from "../../apps/worker/src/stdio-mcp.ts";

const specs = JSON.parse(process.argv[2]!) as {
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
const outcome = (attempt: () => unknown) => {
  try {
    attempt();
    return "granted";
  } catch {
    return "denied";
  }
};
console.log(
  "STDIO_LAUNCH " + JSON.stringify({
    calls,
    wider: {
      writeProgram: outcome(() => appendFileSync(command, "x")),
      writeOutsideBinds: outcome(() =>
        appendFileSync("/etc/bakery-probe", "x")
      ),
      writeRunCopy: outcome(() =>
        appendFileSync(
          join(config.stateDir, "mcp-stdio", artifactDigest, "server"),
          "x",
        )
      ),
    },
  }),
);
