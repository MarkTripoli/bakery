import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import https from "node:https";
import { createPinnedHttpsTransport } from "../../apps/server/src/modules/integrations/event-export-transport.ts";

const fixtures = new URL("../fixtures/event-export-tls/", import.meta.url);
const cert = await Deno.readTextFile(new URL("loopback-cert.pem", fixtures));
const key = await Deno.readTextFile(new URL("loopback-key.pem", fixtures));

function loopbackAvailable(hostname: string): boolean {
  try {
    Deno.listen({ hostname, port: 0 }).close();
    return true;
  } catch (error) {
    if (error instanceof Deno.errors.AddrNotAvailable) return false;
    throw error;
  }
}

test(
  "an https IPv6 literal destination is delivered and its certificate checked by address",
  { skip: !loopbackAvailable("::1") },
  async () => {
    const trusted = https.globalAgent.options.ca;
    https.globalAgent.options.ca = [cert];
    let posts = 0;
    const server = Deno.serve(
      { hostname: "::1", port: 0, cert, key, onListen: () => {} },
      (request) => {
        if (request.method === "POST") posts += 1;
        return new Response(null, { status: 202 });
      },
    );
    try {
      const outcome = await createPinnedHttpsTransport({ timeoutMs: 5000 })
        .send({
          origin: `https://[::1]:${server.addr.port}`,
          path: "/events",
          addresses: ["::1"],
          raw: new TextEncoder().encode("{}"),
          headers: {},
        });
      assertEquals(outcome, { kind: "acknowledged", status: 202 });
      assertEquals(posts, 1);
    } finally {
      await server.shutdown();
      https.globalAgent.options.ca = trusted;
    }
  },
);
