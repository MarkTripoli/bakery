import { test } from "node:test";
import { assertEquals, assertThrows } from "../helpers/assert.ts";
import {
  EgressEntryInvalidError,
  endpointKey,
  formatRouteMap,
  nameServiceWithFileHosts,
  parseEgressEndpoint,
  parseEgressList,
  parseRouteMap,
  planEgress,
} from "../../apps/worker/src/egress.ts";
import { readWorkerLaunchPermissions } from "../../apps/worker/src/config.ts";

test("an egress entry is a lower-cased host or address with a port, and nothing else", () => {
  assertEquals(parseEgressEndpoint("API.Anthropic.com:443"), {
    host: "api.anthropic.com",
    port: 443,
  });
  assertEquals(parseEgressEndpoint("[2001:db8::1]:8443"), {
    host: "2001:db8::1",
    port: 8443,
  });
  for (
    const bad of [
      "api.anthropic.com",
      ":443",
      "host:0",
      "host:65536",
      "host:44x",
      "a b:443",
      "-bad.example:443",
      "2001:db8::1:443",
      "*.example.com:443",
    ]
  ) {
    assertThrows(() => parseEgressEndpoint(bad), EgressEntryInvalidError, bad);
  }
});

test("inside the egress boundary names resolve from the planted hosts file only, never a host resolver daemon", () => {
  assertEquals(
    nameServiceWithFileHosts(
      "passwd: files systemd\nhosts: mymachines resolve [!UNAVAIL=return] files myhostname dns\ngroup: files\n",
    ),
    "passwd: files systemd\ngroup: files\nhosts: files\n",
  );
  assertEquals(
    nameServiceWithFileHosts("  hosts:\tfiles mdns4_minimal dns\n"),
    "hosts: files\n",
  );
  assertEquals(nameServiceWithFileHosts(""), "hosts: files\n");
});

test("an egress list drops blanks and repeats and keeps the order", () => {
  assertEquals(
    parseEgressList(" b.example:443, ,a.example:443,b.example:443").map(
      endpointKey,
    ),
    ["b.example:443", "a.example:443"],
  );
  assertEquals(parseEgressList(undefined), []);
});

test("a plan keeps loopback in place, gives each name one address and adds literals to loopback", () => {
  const plan = planEgress(parseEgressList(
    "127.0.0.1:8000,localhost:9000,api.example.com:443,api.example.com:8443,other.example.com:443,10.1.2.3:443,[2001:db8::1]:443",
  ));
  assertEquals(
    plan.routes.map((route) => [
      route.host,
      route.port,
      route.address,
      route.addToLoopback,
    ]),
    [
      ["127.0.0.1", 8000, "127.0.0.1", false],
      ["localhost", 9000, "127.0.0.1", false],
      ["api.example.com", 443, "127.77.0.1", false],
      ["api.example.com", 8443, "127.77.0.1", false],
      ["other.example.com", 443, "127.77.0.2", false],
      ["10.1.2.3", 443, "10.1.2.3", true],
      ["2001:db8::1", 443, "2001:db8::1", true],
    ],
  );
  assertEquals(
    plan.hostsFile,
    "127.0.0.1 localhost\n::1 localhost\n127.77.0.1 api.example.com\n127.77.0.2 other.example.com\n",
  );
  assertEquals(parseRouteMap(formatRouteMap(plan)), plan.routes);
});

test("harness hosts and the operator list join the worker grants, and the tool gateway listener stays out of egress", () => {
  const base = {
    BAKERY_ENV: "test",
    BAKERY_SERVER_URL: "http://127.0.0.1:8000",
    BAKERY_WORKER_CAPABILITIES: "git",
    HOME: "/tmp",
  };
  assertEquals(readWorkerLaunchPermissions(base, "/workspace").egress, [
    "127.0.0.1:8000",
  ]);
  const claude = readWorkerLaunchPermissions({
    ...base,
    BAKERY_CLAUDE_HARNESS: "1",
    BAKERY_CLAUDE_HARNESS_REPOSITORY: "/tmp/repo",
    BAKERY_WORKER_EGRESS_ALLOW: "mirror.example.com:443",
  }, "/workspace");
  assertEquals(claude.egress, [
    "127.0.0.1:8000",
    "api.anthropic.com:443",
    "console.anthropic.com:443",
    "platform.claude.com:443",
    "127.77.255.254:7443",
    "mirror.example.com:443",
  ]);
  assertEquals(claude.net.includes("127.0.0.1:0"), true);
  assertEquals(claude.egress.includes("127.0.0.1:0"), false);
});

test("the check gateway endpoint and the boundary scripts are granted only when a coding harness is configured", () => {
  const base = {
    BAKERY_ENV: "development",
    BAKERY_SERVER_URL: "http://127.0.0.1:8000",
    BAKERY_WORKER_CAPABILITIES: "git",
    HOME: "/tmp",
  };
  const without = readWorkerLaunchPermissions(base, "/workspace");
  assertEquals(without.egress.includes("127.77.255.254:7443"), false);
  assertEquals(without.read.includes("/workspace/infra/exec-boundary"), false);
  const withHarness = readWorkerLaunchPermissions({
    ...base,
    BAKERY_CLAUDE_HARNESS: "1",
    BAKERY_CLAUDE_HARNESS_REPOSITORY: "/tmp/repo",
  }, "/workspace");
  assertEquals(withHarness.egress.includes("127.77.255.254:7443"), true);
  assertEquals(withHarness.net.includes("127.77.255.254:7443"), true);
  assertEquals(
    withHarness.read.includes("/workspace/infra/exec-boundary"),
    true,
  );
});
