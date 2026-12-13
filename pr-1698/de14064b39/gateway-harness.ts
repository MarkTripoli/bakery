import { pathToFileURL } from "node:url";
import { writeFileSync } from "node:fs";
const [worktree, configPath] = process.argv.slice(2);
const { startToolGateway } = await import(
  pathToFileURL(`${worktree}/apps/worker/src/tool-gateway.ts`).href
);
const gateway = await startToolGateway({
  listTools: async () => [
    {
      name: "whoami",
      toolName: "whoami",
      connectionId: "00000000-0000-4000-8000-000000000001",
      description: "Who am I",
      inputSchema: { type: "object" },
      readOnly: true,
      launchSpec: null,
    },
  ],
  invokeTool: async () => ({ content: [{ type: "text", text: "gateway-whoami-ok" }] }),
});
writeFileSync(configPath, JSON.stringify(gateway.mcpConfig()));
process.stdin.resume();
