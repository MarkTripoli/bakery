import { test } from "node:test";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import process from "node:process";
import { assert, assertEquals } from "../helpers/assert.ts";
import { guardedLookup } from "../../apps/server/src/modules/execution/provider-egress.ts";
import { httpsProbeTransport } from "../../apps/server/src/modules/execution/provider-probe.ts";

/**
 * The probe does not route through a proxy (#26 slice 3).
 *
 * A proxy resolves names itself, so a request sent through one would skip the
 * guarded lookup, and an administrator-typed endpoint could reach an internal
 * address that way. This needs a loopback listener, so it lives in the lane that
 * has network access; it needs no database.
 */

test("an HTTPS_PROXY in the environment is not used: the guarded lookup still resolves the name", async () => {
  // A proxy would resolve names itself and skip `guardedLookup`, so an
  // administrator-typed endpoint could reach an internal address through it. The
  // listener below stands in for such a proxy: if the probe used it, it would
  // receive a connection, and the lookup below would never be asked.
  let proxied = 0;
  const proxy = createServer((connection) => {
    proxied += 1;
    connection.destroy();
  });
  await new Promise<void>((resolve) =>
    proxy.listen(0, "127.0.0.1", () => resolve())
  );
  const port = (proxy.address() as AddressInfo).port;
  const saved = new Map<string, string | undefined>();
  const names = [
    "HTTPS_PROXY",
    "https_proxy",
    "HTTP_PROXY",
    "http_proxy",
    "ALL_PROXY",
    "all_proxy",
    "NO_PROXY",
    "no_proxy",
  ];
  for (const name of names) {
    saved.set(name, process.env[name]);
    delete process.env[name];
  }
  process.env["HTTPS_PROXY"] = `http://127.0.0.1:${port}`;
  process.env["https_proxy"] = `http://127.0.0.1:${port}`;
  process.env["HTTP_PROXY"] = `http://127.0.0.1:${port}`;
  try {
    let lookups = 0;
    const transport = httpsProbeTransport({
      deadlineMs: 2_000,
      lookup: guardedLookup((_hostname) => {
        lookups += 1;
        return Promise.resolve([{ address: "10.0.0.1", family: 4 }]);
      }),
    });
    assertEquals(await transport("https://api.provider.example/v1"), {
      kind: "refused",
    });
    // The name went through our lookup, and nothing reached the proxy.
    assert(lookups > 0, "the guarded lookup was not consulted");
    assertEquals(proxied, 0);
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await new Promise<void>((resolve) => proxy.close(() => resolve()));
  }
});
