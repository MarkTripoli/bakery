import { createServer } from "node:net";
import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  bindLoopbackCandidate,
  isLoopbackBandPort,
  probeLoopbackPort,
} from "../fixtures/loopback-port-allocation.ts";

test("the real bind draws a free port from the band", () => {
  const port = probeLoopbackPort();
  assert(isLoopbackBandPort(port), `drew ${port}, outside the band`);
  // The draw released the socket, so the same port binds again.
  bindLoopbackCandidate(port);
});

test("a port held by a real listener is skipped", async () => {
  const held = probeLoopbackPort();
  const listener = createServer();
  await new Promise<void>((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(held, "127.0.0.1", resolve);
  });
  try {
    const candidates = [held, held + 1];
    const selected = probeLoopbackPort(() => candidates.shift()!, 4);
    assert(selected !== held, `returned the held port ${held}`);
    assertEquals(selected, held + 1);
  } finally {
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  }
});
