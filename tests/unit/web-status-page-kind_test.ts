import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  ApiProblemError,
  ApiTransportError,
} from "../../packages/contracts/src/client.ts";
import {
  RouteAuthProblem,
  toApiFailure,
} from "../../apps/web/src/api/client.ts";
import { statusOfError } from "../../apps/web/src/shell/status-page-kind.ts";

const requestId = "00000000-0000-4000-8000-000000000124";

function problem(status: number, code: string) {
  return new ApiProblemError({
    type: "https://bakery.example/problems/test",
    title: "Test",
    status,
    code,
    retryable: false,
    detail: "A test problem.",
    requestId,
    traceId: "00000000-0000-4000-8000-000000000125",
  });
}

test("a server problem names its request ID", () => {
  assertEquals(statusOfError(problem(500, "INTERNAL_ERROR"), true), {
    kind: "server-error",
    requestId,
  });
});

test("a 503 is maintenance", () => {
  assertEquals(statusOfError(problem(503, "DEPENDENCY_UNAVAILABLE"), true), {
    kind: "maintenance",
    requestId,
  });
});

test("a forbidden problem is forbidden, from the server or a route guard", () => {
  assertEquals(
    statusOfError(problem(403, "AUTH_FORBIDDEN"), true).kind,
    "forbidden",
  );
  assertEquals(
    statusOfError(new RouteAuthProblem("AUTH_FORBIDDEN"), true).kind,
    "forbidden",
  );
});

test("a network failure is offline when the browser says so, else reconnecting", () => {
  const failure = new ApiTransportError("network");
  assertEquals(statusOfError(failure, false), {
    kind: "offline",
    requestId: null,
  });
  assertEquals(statusOfError(failure, true), {
    kind: "reconnecting",
    requestId: null,
  });
});

test("any other error is a server error without a request ID", () => {
  assertEquals(statusOfError(new Error("boom"), true), {
    kind: "server-error",
    requestId: null,
  });
});

test("an already projected failure keeps its request ID and its kind", () => {
  assertEquals(
    statusOfError(toApiFailure(problem(500, "INTERNAL")), true),
    { kind: "server-error", requestId },
  );
  assertEquals(
    statusOfError(toApiFailure(problem(503, "DEPENDENCY_UNAVAILABLE")), true),
    { kind: "maintenance", requestId },
  );
  assertEquals(statusOfError({ kind: "network" }, false), {
    kind: "offline",
    requestId: null,
  });
  assertEquals(statusOfError({ kind: "network" }, true), {
    kind: "reconnecting",
    requestId: null,
  });
});
