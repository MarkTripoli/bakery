import { test } from "node:test";
import { assertEquals, assertMatch } from "../helpers/assert.ts";
import {
  type CatalogActionName,
  contractSchemas,
} from "../../packages/contracts/src/contracts.ts";
import {
  createApiRouter,
  suppliedCorrelationId,
} from "../../packages/contracts/src/http.ts";
import {
  ActionRegistry,
  HttpMethod,
} from "../../packages/contracts/src/action-registry.ts";
import { requestMetadataLocal } from "../../apps/server/src/modules/execution/provider-bindings.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KEPT = "6f1c2b9e-3d4a-4f5b-8c7d-0e1f2a3b4c5d";

test("a supplied correlation id is kept only in a UUID or 32-hex shape", () => {
  assertEquals(suppliedCorrelationId(KEPT), KEPT);
  assertEquals(suppliedCorrelationId(` ${KEPT} `), KEPT);
  assertEquals(
    suppliedCorrelationId("0123456789abcdef0123456789abcdef"),
    "0123456789abcdef0123456789abcdef",
  );
  for (
    const rejected of [
      undefined,
      null,
      "",
      "ProbePublicPollReq1130",
      "req-fixed",
      `${KEPT}x`,
      "a".repeat(4096),
      "<b>not safe</b>",
    ]
  ) {
    assertEquals(suppliedCorrelationId(rejected), undefined);
  }
});

function failingRouter() {
  const registry = new ActionRegistry().register({
    name: "health.fail" as CatalogActionName,
    method: HttpMethod.Get,
    path: "/v1/fail",
    input: contractSchemas.CursorQuery,
    output: contractSchemas.NoContent,
    policy: { type: "query", access: "Public" },
    handler: () => {
      throw new Error("secret");
    },
  });
  return createApiRouter({ publicBaseUrl: "http://localhost:8788", registry });
}

async function requestIdFor(header: string): Promise<string> {
  const response = await failingRouter().fetch(
    new Request("http://test/v1/fail", { headers: { "x-request-id": header } }),
  );
  return (await response.json()).requestId;
}

test("provider-binding routes replace request and trace id headers that are not ids", () => {
  const context = {
    req: {
      header: (name: string) =>
        ({
          "X-Bakery-Request-Id": "ProbeBakeryReq1130",
          "X-Bakery-Trace-Id": "ProbeBakeryTrace1130",
        })[name],
    },
  } as unknown as Parameters<typeof requestMetadataLocal>[0];
  const metadata = requestMetadataLocal(context);
  assertMatch(metadata.requestId, UUID);
  assertMatch(metadata.traceId, UUID);
});

test("the API router replaces a request id header that is not an id", async () => {
  for (const header of ["ProbePublicPollReq1130", "a".repeat(4096)]) {
    const requestId = await requestIdFor(header);
    assertMatch(requestId, UUID);
    assertEquals(requestId === header, false);
  }
  assertEquals(await requestIdFor(KEPT), KEPT);
});
