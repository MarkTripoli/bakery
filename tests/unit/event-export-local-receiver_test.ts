import { assertEquals, assertThrows } from "@std/assert";
import { readEventExportLocalReceiverConfig } from "../../packages/config/src/env.ts";
import {
  checkLocalReceiverAddresses,
  isLocalReceiverOrigin,
} from "../../apps/server/src/modules/integrations/destination-safety.ts";
import { resolveHostAddresses } from "../../apps/server/src/modules/integrations/event-export-resolver.ts";
import { connectHostname } from "../../apps/server/src/modules/integrations/event-export-transport.ts";
import { isPrivateIpv6 } from "../../apps/server/src/modules/integrations/destination-safety.ts";

Deno.test("an unset local receiver stays off", () => {
  assertEquals(
    readEventExportLocalReceiverConfig(undefined, "development"),
    undefined,
  );
  assertEquals(readEventExportLocalReceiverConfig("  ", "test"), undefined);
});

Deno.test("a bare loopback origin is accepted outside production", () => {
  assertEquals(
    readEventExportLocalReceiverConfig("http://127.0.0.1:4010", "development"),
    { origin: "http://127.0.0.1:4010" },
  );
  assertEquals(
    readEventExportLocalReceiverConfig("http://localhost:4010/", "test"),
    { origin: "http://localhost:4010" },
  );
});

Deno.test("production refuses any local receiver", () => {
  assertThrows(
    () =>
      readEventExportLocalReceiverConfig("http://127.0.0.1:4010", "production"),
    Error,
    "EVENT_EXPORT_LOCAL_RECEIVER_FORBIDDEN_IN_PRODUCTION",
  );
});

Deno.test("a local receiver must be a bare loopback origin", () => {
  for (
    const value of [
      "http://10.0.0.5:4010",
      "http://receiver.example.com",
      "http://127.0.0.1:4010/hooks",
      "http://127.0.0.1:4010/?x=1",
      "http://user:pass@127.0.0.1:4010",
      "ftp://127.0.0.1",
      "not a url",
    ]
  ) {
    assertThrows(
      () => readEventExportLocalReceiverConfig(value, "development"),
      Error,
      "EVENT_EXPORT_LOCAL_RECEIVER_INVALID",
      value,
    );
  }
});

Deno.test("only the configured origin counts as the local receiver", () => {
  const local = { origin: "http://127.0.0.1:4010" };
  assertEquals(isLocalReceiverOrigin("http://127.0.0.1:4010", local), true);
  assertEquals(isLocalReceiverOrigin("http://127.0.0.1:4011", local), false);
  assertEquals(
    isLocalReceiverOrigin("http://127.0.0.1:4010", undefined),
    false,
  );
});

Deno.test("the local receiver may resolve only to loopback addresses", () => {
  assertEquals(checkLocalReceiverAddresses(["127.0.0.1", "::1"]), { ok: true });
  assertEquals(checkLocalReceiverAddresses([]), {
    ok: false,
    reason: "unresolved",
  });
  assertEquals(checkLocalReceiverAddresses(["127.0.0.1", "10.0.0.5"]), {
    ok: false,
    reason: "resolves_to_private_address",
  });
});

Deno.test("an IP literal host resolves to itself without a DNS lookup", async () => {
  assertEquals(await resolveHostAddresses("127.0.0.1"), ["127.0.0.1"]);
  assertEquals(await resolveHostAddresses("[::1]"), ["::1"]);
  assertEquals(await resolveHostAddresses("::1"), ["::1"]);
  assertEquals(await resolveHostAddresses("93.184.215.14"), [
    "93.184.215.14",
  ]);
});

Deno.test("an IPv6 literal destination connects to the bare address its certificate names", () => {
  assertEquals(connectHostname(new URL("https://[::1]:8443/events")), "::1");
  assertEquals(
    connectHostname(new URL("https://[2606:4700::1111]/events")),
    "2606:4700::1111",
  );
  assertEquals(
    connectHostname(new URL("https://receiver.example.com/events")),
    "receiver.example.com",
  );
});

Deno.test("discard, documentation and segment-routing IPv6 ranges are refused", () => {
  for (
    const address of [
      "100::1",
      "100::ffff:1",
      "3fff::1",
      "3fff:fff::1",
      "5f00::1",
    ]
  ) {
    assertEquals(isPrivateIpv6(address), true, address);
  }
  for (
    const address of ["101::1", "3fff:1000::1", "5f01::1", "2606:4700::1111"]
  ) {
    assertEquals(isPrivateIpv6(address), false, address);
  }
});
