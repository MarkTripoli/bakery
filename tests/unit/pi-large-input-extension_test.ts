import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  PI_GATEWAY_TOKEN_VARIABLE,
  PI_GATEWAY_URL_VARIABLE,
  piLargeInputExtension,
} from "../../apps/worker/src/pi-large-input-extension.ts";
import { writeFile, rm } from "node:fs/promises";
import process from "node:process";

type RegisteredTool = {
  name: string;
  execute: (
    id: string,
    params: unknown,
    signal: AbortSignal,
  ) => Promise<{
    content: { type: string; text: string }[];
    isError: boolean;
  }>;
};

type Sent = { url: string; init: RequestInit };

async function loadTool(): Promise<RegisteredTool> {
  const dir = await Deno.makeTempDir({ prefix: "bakery-pi-extension-" });
  const file = `${dir}/extension.mjs`;
  await writeFile(file, piLargeInputExtension());
  const module = await import(file);
  const registered: RegisteredTool[] = [];
  module.default({
    registerTool: (tool: RegisteredTool) => registered.push(tool),
  });
  await rm(dir, { recursive: true });
  assertEquals(registered.length, 1);
  return registered[0];
}

async function callTool(
  answer: (sent: Sent) => Response | Promise<Response>,
  token: string,
  params: unknown,
) {
  const tool = await loadTool();
  const realFetch = globalThis.fetch;
  const sent: Sent[] = [];
  const before = [
    process.env[PI_GATEWAY_URL_VARIABLE],
    process.env[PI_GATEWAY_TOKEN_VARIABLE],
  ];
  process.env[PI_GATEWAY_URL_VARIABLE] = "http://gateway.test/mcp";
  process.env[PI_GATEWAY_TOKEN_VARIABLE] = token;
  globalThis.fetch = ((url: string, init: RequestInit) => {
    const call = { url, init };
    sent.push(call);
    return Promise.resolve(answer(call));
  }) as typeof fetch;
  try {
    const result = await tool.execute(
      "call-1",
      params,
      new AbortController().signal,
    );
    return { tool, result, sent };
  } finally {
    globalThis.fetch = realFetch;
    for (
      const [name, value] of [
        [PI_GATEWAY_URL_VARIABLE, before[0]],
        [PI_GATEWAY_TOKEN_VARIABLE, before[1]],
      ] as const
    ) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

Deno.test({
  name:
    "The Pi extension registers bakery_input_read and returns the gateway's ranged bytes",
  fn: async () => {
    const params = { versionId: "v-1", offset: 2, length: 5 };
    const { tool, result, sent } = await callTool(
      () =>
        Response.json({
          jsonrpc: "2.0",
          id: 1,
          result: {
            content: [{ type: "text", text: "large" }],
            isError: false,
          },
        }),
      "secret-token",
      params,
    );
    assertEquals(tool.name, "bakery_input_read");
    assertEquals(result.isError, false);
    assertEquals(result.content, [{ type: "text", text: "large" }]);
    assertEquals(sent.length, 1);
    assertEquals(sent[0].url, "http://gateway.test/mcp");
    const headers = sent[0].init.headers as Record<string, string>;
    assertEquals(headers.authorization, "Bearer secret-token");
    const body = JSON.parse(String(sent[0].init.body));
    assertEquals(body.method, "tools/call");
    assertEquals(body.params, {
      name: "bakery_input_read",
      arguments: params,
    });
  },
});

Deno.test({
  name:
    "The Pi extension reports a refused or unreachable gateway as an unreadable input",
  fn: async () => {
    const refused = await callTool(
      () => new Response("no", { status: 401 }),
      "wrong",
      {},
    );
    assertEquals(refused.result.isError, true);
    assertStringIncludes(
      refused.result.content[0].text,
      "The input could not be read",
    );
    const unreachable = await callTool(
      () => {
        throw new TypeError("connection refused");
      },
      "t",
      {},
    );
    assert(unreachable.result.isError);
    assertStringIncludes(
      unreachable.result.content[0].text,
      "The input could not be read",
    );
  },
});

Deno.test({
  name: "The Pi extension reports a gateway answer with no content",
  fn: async () => {
    const { result } = await callTool(
      () => Response.json({ jsonrpc: "2.0", id: 1, error: { code: -1 } }),
      "t",
      {},
    );
    assertEquals(result.isError, true);
    assertStringIncludes(result.content[0].text, "no content");
  },
});
