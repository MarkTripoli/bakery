import { assertEquals } from "@std/assert";
import {
  checkDestinationUrl,
  checkRedirect,
  checkResolvedAddresses,
  isPrivateAddress,
  MAX_REDIRECTS,
  parseIpv4,
} from "../../apps/server/src/modules/integrations/destination-safety.ts";
import { classifyReplay } from "../../apps/server/src/modules/integrations/event-export-dispatch.ts";

Deno.test("only https destinations are accepted", () => {
  assertEquals(
    checkDestinationUrl("https://receiver.example.test", "/events"),
    {
      ok: true,
    },
  );
  for (
    const origin of [
      "http://receiver.example.test",
      "file:///etc/passwd",
      "gopher://receiver.example.test",
      "ftp://receiver.example.test",
    ]
  ) {
    assertEquals(checkDestinationUrl(origin, "/events"), {
      ok: false,
      reason: "not_https",
    });
  }
});

Deno.test("a destination URL cannot carry credentials, a fragment or a stray port", () => {
  assertEquals(
    checkDestinationUrl("https://user:pass@receiver.example.test", "/events"),
    { ok: false, reason: "unsafe_url_shape" },
  );
  assertEquals(
    checkDestinationUrl("https://receiver.example.test", "/events#fragment"),
    { ok: false, reason: "unsafe_url_shape" },
  );
  assertEquals(
    checkDestinationUrl("https://receiver.example.test:8080", "/events"),
    { ok: false, reason: "unsafe_url_shape" },
  );
  assertEquals(
    checkDestinationUrl("https://receiver.example.test:443", "/events"),
    { ok: true },
  );
});

Deno.test("private, loopback, link-local and metadata addresses are refused", () => {
  const refused = [
    "127.0.0.1",
    "10.0.0.1",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "255.255.255.255",
    "224.0.0.1",
    "::1",
    "::",
    "fe80::1",
    "fd00::1",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:10.0.0.1",
  ];
  for (const address of refused) {
    assertEquals(
      checkResolvedAddresses([address]),
      { ok: false, reason: "resolves_to_private_address" },
      `${address} must be refused`,
    );
  }

  assertEquals(checkResolvedAddresses(["93.184.216.34"]).ok, true);
  assertEquals(checkResolvedAddresses(["2606:2800:220:1::1"]), { ok: true });
});

Deno.test("one private address among several is enough to refuse", () => {
  assertEquals(
    checkResolvedAddresses(["93.184.216.34", "127.0.0.1"]),
    { ok: false, reason: "resolves_to_private_address" },
  );
});

Deno.test("a host that resolves to nothing is refused, not assumed safe", () => {
  assertEquals(checkResolvedAddresses([]), { ok: false, reason: "unresolved" });
});

Deno.test("non-canonical IPv4 spellings are refused rather than interpreted", () => {
  for (const address of ["2130706433", "0x7f.0.0.1", "0177.0.0.1", "127.1"]) {
    assertEquals(parseIpv4(address), null, `${address} must not parse as IPv4`);
    assertEquals(isPrivateAddress(address), false);
  }
  assertEquals(parseIpv4("127.0.0.1"), [127, 0, 0, 1]);
  assertEquals(parseIpv4("256.0.0.1"), null);
  assertEquals(parseIpv4("1.2.3"), null);
});

Deno.test("redirects are not followed by default and cannot leave the endpoint", () => {
  assertEquals(MAX_REDIRECTS, 0);
  assertEquals(
    checkRedirect({
      registeredOrigin: "https://receiver.example.test",
      registeredPath: "/events",
      target: "https://receiver.example.test/events/2",
      redirectsFollowed: 1,
    }),
    { ok: false, reason: "redirect_not_allowed" },
  );

  assertEquals(
    checkRedirect({
      registeredOrigin: "https://receiver.example.test",
      registeredPath: "/events",
      target: "https://elsewhere.example.test/events",
      redirectsFollowed: 0,
    }),
    { ok: false, reason: "redirect_not_allowed" },
  );
  assertEquals(
    checkRedirect({
      registeredOrigin: "https://receiver.example.test",
      registeredPath: "/events",
      target: "https://receiver.example.test/admin",
      redirectsFollowed: 0,
    }),
    { ok: false, reason: "redirect_not_allowed" },
  );
});

Deno.test("a repeated delivery inside the window is acknowledged, not re-sent", () => {
  assertEquals(classifyReplay(null, "digest-1"), { kind: "new" });
  assertEquals(
    classifyReplay(
      { deliveryId: "d-1", payloadDigest: "digest-1" },
      "digest-1",
    ),
    { kind: "duplicate", deliveryId: "d-1" },
  );
});

Deno.test("a reused delivery identity with different bytes is a conflict, not a retry", () => {
  assertEquals(
    classifyReplay(
      { deliveryId: "d-1", payloadDigest: "digest-1" },
      "digest-2",
    ),
    { kind: "conflict", deliveryId: "d-1" },
  );
});

Deno.test("an ipv4 address embedded in ipv6 is judged as that ipv4 address", () => {
  for (
    const address of [
      "::ffff:7f00:1",
      "::ffff:a9fe:a9fe",
      "::7f00:1",
      "::127.0.0.1",
      "[::1]",
      "::1",
      "::",
      "::ffff:127.0.0.1",
      "::ffff:10.0.0.1",
      "::ffff:192.168.1.1",
    ]
  ) {
    assertEquals(isPrivateAddress(address), true, address);
  }

  assertEquals(isPrivateAddress("::ffff:5db8:d822"), false);
  assertEquals(isPrivateAddress("2606:2800:220:1:248:1893:25c8:1946"), false);
});

Deno.test("6to4 and NAT64 addresses are unwrapped, not waved through", () => {
  assertEquals(isPrivateAddress("2002:7f00:1::"), true);
  assertEquals(isPrivateAddress("2002:a9fe:a9fe::"), true);
  assertEquals(isPrivateAddress("64:ff9b::7f00:1"), true);
  assertEquals(isPrivateAddress("2002:5db8:d822::"), false);
});

Deno.test("a resolved ipv6 loopback is refused by the address check", () => {
  assertEquals(checkResolvedAddresses(["::ffff:7f00:1"]), {
    ok: false,
    reason: "resolves_to_private_address",
  });
  assertEquals(checkResolvedAddresses(["::1"]), {
    ok: false,
    reason: "resolves_to_private_address",
  });
});

Deno.test("the two ranges qa found are refused, and the neighbours are not", () => {
  assertEquals(isPrivateAddress("fec0::1"), true);
  assertEquals(isPrivateAddress("2001:0:4136:e378::1"), true);
  assertEquals(isPrivateAddress("2001:4860:4860::8888"), false);
});

Deno.test("a resolved answer that is not an ip literal is refused", () => {
  assertEquals(checkResolvedAddresses(["receiver.example.test"]), {
    ok: false,
    reason: "resolves_to_private_address",
  });
  assertEquals(checkResolvedAddresses(["fe80::1%eth0"]), {
    ok: false,
    reason: "resolves_to_private_address",
  });
  assertEquals(checkResolvedAddresses(["93.184.216.34"]).ok, true);
});

Deno.test("the SIIT and local-use NAT64 prefixes are refused as ranges", () => {
  assertEquals(isPrivateAddress("64:ff9b:1::1"), true);
  assertEquals(isPrivateAddress("::ffff:0:0:0"), true);
});

Deno.test("refusing those prefixes does not refuse a real public destination", () => {
  assertEquals(isPrivateAddress("64:ff9b::5db8:d822"), false);
  assertEquals(isPrivateAddress("::ffff:5db8:d822"), false);
  assertEquals(isPrivateAddress("64:ff9b::a9fe:a9fe"), true);
});
