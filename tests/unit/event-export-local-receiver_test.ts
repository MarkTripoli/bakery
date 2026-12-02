import { assertEquals, assertThrows } from "@std/assert";
import { readEventExportLocalReceiverConfig } from "../../packages/config/src/env.ts";
import {
  checkLocalReceiverAddresses,
  isLocalReceiverOrigin,
} from "../../apps/server/src/modules/integrations/destination-safety.ts";
import { resolveHostAddresses } from "../../apps/server/src/modules/integrations/event-export-resolver.ts";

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
