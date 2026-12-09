import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { normalizeCheckHost } from "../../apps/server/src/modules/projects/check-host-rules.ts";
import {
  checkEgressList,
  extractBlockedHosts,
  isCheckHost,
  readCheckHosts,
} from "../../apps/worker/src/check-hosts.ts";

test("a check host is an exact lowercase DNS name with at least two labels", () => {
  for (
    const good of [
      "registry.npmjs.org",
      "a.b",
      "deno.land",
      "my-host.example-site.co.uk",
    ]
  ) assertEquals(isCheckHost(good), true, good);
  for (
    const bad of [
      "",
      "localhost",
      "Registry.npmjs.org",
      "*.npmjs.org",
      "registry.npmjs.org:443",
      "https://registry.npmjs.org",
      "registry.npmjs.org/path",
      "registry.npmjs.org.",
      ".npmjs.org",
      "a..b",
      "-a.example",
      "a-.example",
      "10.0.0.1",
      "127.0.0.1",
      "::1",
      "[::1]",
      "a b.example",
      "a.example\n",
      "a.1",
      "a.0x7f",
      "1.example.com",
      "0x7f.example.com",
      "in-addr.arpa",
      "x.arpa",
      "a.0x",
      "printer.local",
      "db.internal",
      "localhost.localdomain",
      "x.localhost",
      "router.home.arpa",
      "xn--bcher-kva.example",
      "www.xn--bcher-kva.example",
      `${"a".repeat(64)}.example`,
      `${"a.".repeat(130)}example`,
      42,
      null,
      undefined,
      ["a.example"],
    ]
  ) assertEquals(isCheckHost(bad), false, String(bad));
});

test("the worker never accepts a host the server's rules refuse", () => {
  const corpus = [
    "registry.npmjs.org",
    "deno.land",
    "localhost",
    "localhost.localdomain",
    "a.localhost",
    "10.0.0.1",
    "0x7f.1",
    "a.0x7f",
    "1.example.com",
    "0x.example.com",
    "x.arpa",
    "x.home.arpa",
    "x.lan",
    "app.home",
    "app.corp",
    "app.intranet",
    "registry.yarnpkg.com",
    "jsr.io",
    "npm.jsr.io",
    "printer.local",
    "db.internal",
    "xn--bcher-kva.example",
    "Mixed.Case.example",
    "a..b",
    "-a.example",
    "a-.example",
    "a_b.example",
    "a.example.",
    "*.example",
    "a.example:443",
    "a.1",
    "1.2.3.4",
    "a".repeat(64) + ".example",
    "",
  ];
  for (const host of corpus) {
    assertEquals(isCheckHost(host), normalizeCheckHost(host) === host, host);
  }
});

test("the check host list is absent, or a list of at most 32 valid hosts, and never widens", () => {
  assertEquals(readCheckHosts(undefined), { ok: true, hosts: [] });
  assertEquals(readCheckHosts([]), { ok: true, hosts: [] });
  assertEquals(readCheckHosts(["a.example", "b.example", "a.example"]), {
    ok: true,
    hosts: ["a.example", "b.example"],
  });
  const thirtyTwo = Array.from(
    { length: 32 },
    (_, index) => `h${index}.example`,
  );
  assertEquals(readCheckHosts(thirtyTwo), { ok: true, hosts: thirtyTwo });
  for (
    const bad of [
      "a.example",
      null,
      {},
      [...thirtyTwo, "extra.example"],
      ["a.example", "B.example"],
      ["a.example", "10.0.0.1"],
      ["a.example", "*.example"],
      ["a.example", "b.example:80"],
      ["a.example", 7],
    ]
  ) {
    const read = readCheckHosts(bad);
    assertEquals(read.ok, false, JSON.stringify(bad));
    assertEquals("hosts" in read, false);
  }
});

test("a check's egress list is each host on 443 and nothing else", () => {
  assertEquals(checkEgressList([]), "");
  assertEquals(
    checkEgressList(["a.example", "b.example"]),
    "a.example:443,b.example:443",
  );
});

const table: ReadonlyArray<
  readonly [name: string, output: string, allowed: string[], hosts: string[]]
> = [
  [
    "npm request failure",
    "npm error code ENOTFOUND\nnpm error syscall getaddrinfo\nnpm error errno ENOTFOUND\nnpm error network request to https://registry.npmjs.org/left-pad failed, reason: getaddrinfo ENOTFOUND registry.npmjs.org",
    [],
    ["registry.npmjs.org"],
  ],
  [
    "node getaddrinfo ENOTFOUND",
    "Error: getaddrinfo ENOTFOUND Cdn.Example.com\n    at GetAddrInfoReqWrap.onlookup",
    [],
    ["cdn.example.com"],
  ],
  [
    "node getaddrinfo EAI_AGAIN",
    "FetchError: request failed, reason: getaddrinfo EAI_AGAIN api.github.com",
    [],
    ["api.github.com"],
  ],
  [
    "pnpm metadata fetch",
    "ERR_PNPM_META_FETCH_FAIL  GET https://registry.npmjs.org/typescript: request to https://registry.npmjs.org/typescript failed, reason: getaddrinfo EAI_AGAIN registry.npmjs.org",
    [],
    ["registry.npmjs.org"],
  ],
  [
    "deno failed to load",
    "error: Uncaught (in promise) TypeError: failed to load module https://deno.land/std@0.224.0/path/mod.ts",
    [],
    ["deno.land"],
  ],
  [
    "deno import failed",
    'error: Import "https://esm.sh/react@18" failed: network unreachable',
    [],
    ["esm.sh"],
  ],
  [
    "deno request error",
    "error: JSR package manifest for '@std/path' failed to load. error sending request for url (https://jsr.io/@std/path/meta.json): client error (Connect): dns error: failed to lookup address information",
    [],
    ["jsr.io"],
  ],
  [
    "curl resolution",
    "curl: (6) Could not resolve host: downloads.example.org",
    [],
    ["downloads.example.org"],
  ],
  [
    "git clone",
    "fatal: unable to access 'https://github.com/org/repo.git/': Could not resolve host: github.com",
    [],
    ["github.com"],
  ],
  [
    "python urllib3",
    "requests.exceptions.ConnectionError: HTTPSConnectionPool(host='pypi.org', port=443): Max retries exceeded with url: /simple/x/ (Caused by NameResolutionError(\"<urllib3.connection.HTTPSConnection object>: Failed to resolve 'pypi.org' ([Errno -3] Temporary failure in name resolution)\"))",
    [],
    ["pypi.org"],
  ],
  [
    "go lookup",
    "dial tcp: lookup proxy.golang.org on 127.0.0.53:53: no such host",
    [],
    ["proxy.golang.org"],
  ],
  [
    "two hosts, one repeated",
    "getaddrinfo ENOTFOUND a.example\ngetaddrinfo ENOTFOUND b.example\ngetaddrinfo ENOTFOUND a.example",
    [],
    ["a.example", "b.example"],
  ],
  [
    "a listed host is not blocked",
    "getaddrinfo ENOTFOUND a.example\ngetaddrinfo ENOTFOUND b.example",
    ["a.example"],
    ["b.example"],
  ],
  [
    "an address is not a host",
    "getaddrinfo ENOTFOUND 10.0.0.5\nError: connect ECONNREFUSED 127.0.0.1:443",
    [],
    [],
  ],
  [
    "a single label is not a host",
    "getaddrinfo ENOTFOUND localhost\ngetaddrinfo ENOTFOUND registry",
    [],
    [],
  ],
  [
    "an ordinary failure names no host",
    "error TS2322: Type 'string' is not assignable to type 'number'.\nsrc/a.ts(3,1)",
    [],
    [],
  ],
  [
    "a url in prose is not a resolution failure",
    "see https://docs.example.com/guide for details; 3 tests failed",
    [],
    [],
  ],
];

for (const [name, output, allowed, hosts] of table) {
  test(`blocked hosts are read from output: ${name}`, () => {
    assertEquals(extractBlockedHosts(output, allowed), hosts);
  });
}

test("at most 3 blocked hosts come back", () => {
  const output = Array.from(
    { length: 40 },
    (_, index) => `getaddrinfo ENOTFOUND h${index}.example`,
  ).join("\n");
  assertEquals(extractBlockedHosts(output, []).length, 3);
});

test("a host too long to report is not reported", () => {
  const long = `${"a".repeat(60)}.${"b".repeat(30)}.example`;
  assertEquals(extractBlockedHosts(`getaddrinfo ENOTFOUND ${long}`, []), []);
});

test("hostile output cannot make the extractor spend long", () => {
  const started = performance.now();
  const outputs = [
    "getaddrinfo ".repeat(20_000),
    `getaddrinfo ${"a".repeat(200_000)}`,
    `failed to load ${"https://".repeat(20_000)}`,
    `request to https://${"a.".repeat(60_000)}`,
    `ENOTFOUND ${"a-".repeat(100_000)}`,
    `Import "https://${"a.".repeat(60_000)}`,
  ];
  for (const output of outputs) extractBlockedHosts(output, []);
  assertEquals(performance.now() - started < 2_000, true);
});

test("a host on the allowed list is never reported as blocked", () => {
  const output =
    "getaddrinfo ENOTFOUND registry.npmjs.org\nrequest to https://deno.land/x failed";
  assertEquals(extractBlockedHosts(output, ["registry.npmjs.org"]), [
    "deno.land",
  ]);
  assertEquals(
    extractBlockedHosts(output, ["registry.npmjs.org", "deno.land"]),
    [],
  );
});
