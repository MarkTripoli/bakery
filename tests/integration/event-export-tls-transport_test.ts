import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { assertEquals } from "../helpers/assert.ts";
import https from "node:https";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { createPinnedHttpsTransport } from "../../apps/server/src/modules/integrations/event-export-transport.ts";

const fixtures = new URL("../fixtures/event-export-tls/", import.meta.url);
const cert = await readFile(new URL("loopback-cert.pem", fixtures), "utf8");
const key = await readFile(new URL("loopback-key.pem", fixtures), "utf8");

function loopbackAvailable(hostname: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRNOTAVAIL") resolve(false);
      else reject(error);
    });
    probe.listen(0, hostname, () => probe.close(() => resolve(true)));
  });
}

const ipv6LoopbackAvailable = await loopbackAvailable("::1");

test(
  "an https IPv6 literal destination is delivered and its certificate checked by address",
  { skip: !ipv6LoopbackAvailable },
  async () => {
    const trusted = https.globalAgent.options.ca;
    https.globalAgent.options.ca = [cert];
    let posts = 0;
    const server = https.createServer({ cert, key }, (request, response) => {
      if (request.method === "POST") posts += 1;
      request.resume();
      response.writeHead(202).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "::1", resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const outcome = await createPinnedHttpsTransport({ timeoutMs: 5000 })
        .send({
          origin: `https://[::1]:${port}`,
          path: "/events",
          addresses: ["::1"],
          raw: new TextEncoder().encode("{}"),
          headers: {},
        });
      assertEquals(outcome, { kind: "acknowledged", status: 202 });
      assertEquals(posts, 1);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      https.globalAgent.options.ca = trusted;
    }
  },
);
