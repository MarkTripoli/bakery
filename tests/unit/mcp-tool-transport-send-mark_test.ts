import { assertEquals, assertRejects } from "@std/assert";
import {
  createRemoteMcpToolTransport,
  McpToolCallError,
} from "../../apps/server/src/modules/mcp/tool-transport.ts";
import type { McpHttpResult } from "../../apps/server/src/modules/mcp/discovery-transport.ts";

const connectionRow = {
  status: "enabled",
  secret_id: null,
  config: {},
  endpoint_template: "https://mcp.example.com/mcp",
  server_enabled: true,
  transport: "streamable_http",
};

const database = {
  connect: () =>
    Promise.resolve({
      query: (sql: string) =>
        Promise.resolve({
          rows: sql.includes("mcp_connections") ? [connectionRow] : [],
        }),
      release: () => {},
    }),
} as never;

function rpc(id: number | null, result: unknown): McpHttpResult {
  return {
    kind: "response",
    status: 200,
    contentType: "application/json",
    sessionId: null,
    body: JSON.stringify({ jsonrpc: "2.0", id, result }),
  };
}

function invoke(answers: (method: string) => McpHttpResult) {
  const methods: string[] = [];
  let marks = 0;
  const transport = createRemoteMcpToolTransport({
    database,
    secretsKey: undefined,
    transport: (request: { body: string }) => {
      const method = JSON.parse(request.body).method as string;
      methods.push(method);
      return Promise.resolve(answers(method));
    },
  } as never);
  const call = transport.invoke({
    organizationId: "00000000-0000-4000-8000-0000000000a1",
    connectionId: "00000000-0000-4000-8000-0000000000c1",
    toolName: "render_video",
    arguments: {},
    onSend: () => {
      marks += 1;
      return Promise.resolve();
    },
  } as never);
  return { call, methods, marks: () => marks };
}

Deno.test("a failed handshake marks nothing sent, so no hold is charged (#1349 R3)", async () => {
  const failed = invoke(() => ({ kind: "network_error" }));
  const error = await assertRejects(() => failed.call, McpToolCallError);
  assertEquals(error.reason, "network_error");
  assertEquals(failed.methods, ["initialize"]);
  assertEquals(failed.marks(), 0);
});

Deno.test("the send is marked once, just before tools/call (#1349 R3)", async () => {
  const sent = invoke((method) =>
    method === "initialize"
      ? rpc(1, { protocolVersion: "2025-06-18" })
      : method === "tools/call"
      ? rpc(2, { structuredContent: { costUsd: 0.2 } })
      : rpc(null, {})
  );
  assertEquals(await sent.call, { costUsd: 0.2 });
  assertEquals(sent.methods, [
    "initialize",
    "notifications/initialized",
    "tools/call",
  ]);
  assertEquals(sent.marks(), 1);
});
