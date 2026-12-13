import { startToolGateway } from "/home/marktripoli/Development/bakery-wt/rig-mcp-protocol/apps/worker/src/tool-gateway.ts";
import { writeFileSync } from "node:fs";
const gw = await startToolGateway({
  listTools: async () => [{ name: "whoami", toolName: "whoami", connectionId: "00000000-0000-4000-8000-000000000001", description: "Who am I", inputSchema: { type: "object" }, readOnly: true, launchSpec: null }],
  invokeTool: async () => ({ content: [{ type: "text", text: "gateway-whoami-ok" }] }),
} as never);
writeFileSync(process.argv[2], JSON.stringify(gw.mcpConfig()));
process.stdin.resume();
