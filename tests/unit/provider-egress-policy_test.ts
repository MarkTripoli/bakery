import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { placedRequestPort } from "../../apps/server/src/modules/integrations/api-token-connect.ts";
import {
  ProviderAddressRefused,
  providerTargetIsPublic,
} from "../../apps/server/src/modules/integrations/provider-egress.ts";

const minted = { token: "secret", placement: "bearer" } as const;

function recordingFetch() {
  const seen: string[] = [];
  return {
    seen,
    fetcher: (input: URL) => {
      seen.push(input.href);
      return Promise.resolve(new Response("{}", { status: 200 }));
    },
  };
}

const request = {
  method: "GET",
  path: "/rest/api/3/myself",
  headers: {},
  maxResponseBytes: 1024,
} as const;

for (
  const origin of [
    "https://169.254.169.254",
    "https://127.0.0.1",
    "https://10.1.2.3",
    "https://192.168.0.10",
    "https://[::1]",
    "https://[fd00::1]",
    "https://[::ffff:169.254.169.254]",
    "https://localhost",
    "https://metadata",
    "http://acme.atlassian.net",
  ]
) {
  test(`a provider request to ${origin} is refused before it is sent`, async () => {
    const fake = recordingFetch();
    const port = placedRequestPort(
      fake.fetcher,
      new URL(origin),
      minted,
      new AbortController().signal,
    );
    let refused: unknown;
    try {
      await port.send(request);
    } catch (error) {
      refused = error;
    }
    assert(refused instanceof ProviderAddressRefused, origin);
    assertEquals(fake.seen, []);
  });
}

test("a provider request to a public name is sent with its credential", async () => {
  const fake = recordingFetch();
  const port = placedRequestPort(
    fake.fetcher,
    new URL("https://acme.atlassian.net"),
    minted,
    new AbortController().signal,
  );
  const answer = await port.send(request);
  assertEquals(answer.status, 200);
  assertEquals(fake.seen, ["https://acme.atlassian.net/rest/api/3/myself"]);
});

test("public literal addresses pass the shared policy and private ones do not", () => {
  assert(providerTargetIsPublic(new URL("https://93.184.215.14")));
  assert(!providerTargetIsPublic(new URL("https://100.64.0.1")));
  assert(
    !providerTargetIsPublic(new URL("https://user:pw@acme.atlassian.net")),
  );
});
