import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  PI_GATEWAY_TOKEN_VARIABLE,
  PI_GATEWAY_URL_VARIABLE,
  piLargeInputExtension,
} from "../../apps/worker/src/pi-large-input-extension.ts";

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

async function loadTool(): Promise<RegisteredTool> {
  const dir = await Deno.makeTempDir({ prefix: "bakery-pi-extension-" });
  const file = `${dir}/extension.mjs`;
  await Deno.writeTextFile(file, piLargeInputExtension());
  const module = await import(file);
  const registered: RegisteredTool[] = [];
  module.default({
    registerTool: (tool: RegisteredTool) => registered.push(tool),
  });
  await Deno.remove(dir, { recursive: true });
  assertEquals(registered.length, 1);
  return registered[0];
}

async function withGateway<T>(
  answer: (request: Request) => Response | Promise<Response>,
  body: (url: string, requests: Request[]) => Promise<T>,
): Promise<T> {
  const requests: Request[] = [];
  const server = Deno.serve(
    { port: 0, onListen: () => undefined },
    (request) => {
      requests.push(request.clone());
      return answer(request);
    },
  );
  try {
    const address = server.addr as Deno.NetAddr;
    return await body(`http://127.0.0.1:${address.port}/mcp`, requests);
  } finally {
    await server.shutdown();
  }
}

async function callTool(url: string, token: string, params: unknown) {
  const tool = await loadTool();
  const env = Deno.env;
  const before = [
    env.get(PI_GATEWAY_URL_VARIABLE),
    env.get(PI_GATEWAY_TOKEN_VARIABLE),
  ];
  env.set(PI_GATEWAY_URL_VARIABLE, url);
  env.set(PI_GATEWAY_TOKEN_VARIABLE, token);
  try {
    return {
      tool,
      result: await tool.execute(
        "call-1",
        params,
        new AbortController().signal,
      ),
    };
  } finally {
    for (
      const [name, value] of [
        [PI_GATEWAY_URL_VARIABLE, before[0]],
        [PI_GATEWAY_TOKEN_VARIABLE, before[1]],
      ] as const
    ) {
      if (value === undefined) env.delete(name);
      else env.set(name, value);
    }
  }
}

Deno.test({
  name:
    "The Pi extension registers bakery_input_read and returns the gateway's ranged bytes",
  fn: async () => {
    const params = { versionId: "v-1", offset: 2, length: 5 };
    await withGateway(
      () =>
        Response.json({
          jsonrpc: "2.0",
          id: 1,
          result: {
            content: [{ type: "text", text: "large" }],
            isError: false,
          },
        }),
      async (url, requests) => {
        const { tool, result } = await callTool(url, "secret-token", params);
        assertEquals(tool.name, "bakery_input_read");
        assertEquals(result.isError, false);
        assertEquals(result.content, [{ type: "text", text: "large" }]);
        assertEquals(requests.length, 1);
        assertEquals(
          requests[0].headers.get("authorization"),
          "Bearer secret-token",
        );
        const sent = await requests[0].json();
        assertEquals(sent.method, "tools/call");
        assertEquals(sent.params, {
          name: "bakery_input_read",
          arguments: params,
        });
      },
    );
  },
});

Deno.test({
  name:
    "The Pi extension reports a refused or unreachable gateway as an unreadable input",
  fn: async () => {
    await withGateway(
      () => new Response("no", { status: 401 }),
      async (url) => {
        const { result } = await callTool(url, "wrong", {});
        assertEquals(result.isError, true);
        assertStringIncludes(
          result.content[0].text,
          "The input could not be read",
        );
      },
    );
    const { result } = await callTool("http://127.0.0.1:1/mcp", "t", {});
    assert(result.isError);
    assertStringIncludes(result.content[0].text, "The input could not be read");
  },
});

Deno.test({
  name: "The Pi extension reports a gateway answer with no content",
  fn: async () => {
    await withGateway(
      () => Response.json({ jsonrpc: "2.0", id: 1, error: { code: -1 } }),
      async (url) => {
        const { result } = await callTool(url, "t", {});
        assertEquals(result.isError, true);
        assertStringIncludes(result.content[0].text, "no content");
      },
    );
  },
});
