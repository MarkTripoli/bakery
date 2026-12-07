import { test } from "node:test";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import {
  createRemoteMcpToolTransport,
  McpToolCallError,
} from "../../apps/server/src/modules/mcp/tool-transport.ts";
import type { McpHttpResult } from "../../apps/server/src/modules/mcp/discovery-transport.ts";
import { mcpWriteFailure } from "../../apps/server/src/modules/mcp/effect-port.ts";
import {
  dispatchMcpEffect,
  type McpEffectPort,
} from "../../apps/server/src/modules/effects/mcp.ts";
import type { ExternalEffectRow } from "../../apps/server/src/modules/effects/schema.ts";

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

test("a failed handshake marks nothing sent, so no hold is charged (#1349 R3)", async () => {
  const failed = invoke(() => ({ kind: "network_error" }));
  const error = await assertRejects(() => failed.call, McpToolCallError);
  assertEquals(error.reason, "network_error");
  assertEquals(failed.methods, ["initialize"]);
  assertEquals(failed.marks(), 0);
});

test("the send is marked once, just before tools/call (#1349 R3)", async () => {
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

test("a write whose handshake fails on every attempt settles as failed after a bounded number of tries (#442)", async () => {
  const outcomes: string[] = [];
  for (let generation = 1; generation <= 8; generation += 1) {
    const attempt = invoke(() => ({ kind: "network_error" }));
    const error = await assertRejects(() => attempt.call, McpToolCallError);
    assertEquals(attempt.marks(), 0);
    const port: McpEffectPort = {
      admit: () => Promise.resolve({ ok: true, effectClass: "write_async" }),
      write: () => Promise.resolve(mcpWriteFailure(error)),
      confirm: () => Promise.resolve({ status: "unconfirmed" }),
    };
    const { outcome } = await dispatchMcpEffect(
      { deadlineMs: 1000, mcp: port },
      {
        operation: "render_video",
        dispatchGeneration: generation,
      } as unknown as ExternalEffectRow,
    );
    outcomes.push(
      outcome.kind === "failed" ? outcome.failureCode : outcome.kind,
    );
    if (outcome.kind === "failed") break;
  }
  assertEquals(outcomes, [
    "retry",
    "retry",
    "retry",
    "retry",
    "handshake_failed",
  ]);
});

test("a write that fails after tools/call left is still treated as possibly arrived (#442)", async () => {
  const lost = invoke((method) =>
    method === "tools/call"
      ? { kind: "network_error" }
      : method === "initialize"
      ? rpc(1, { protocolVersion: "2025-06-18" })
      : rpc(null, {})
  );
  const error = await assertRejects(() => lost.call, McpToolCallError);
  assertEquals(lost.marks(), 1);
  assertEquals(mcpWriteFailure(error), { kind: "unknown" });
});
