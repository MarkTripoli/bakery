import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  installProblemErrorReporter,
  StandardError,
  toProblem,
} from "../../packages/contracts/src/http.ts";

test("handled unexpected errors reach monitoring without changing safe problem responses", () => {
  const error = new Error("private content");
  const options = {
    requestId: "test-request",
    traceId: "test-trace",
    publicBaseUrl: "https://example.com",
  };
  const expected = toProblem(error, options);
  const reported: unknown[] = [];
  const restore = installProblemErrorReporter((failure) =>
    reported.push(failure)
  );
  try {
    assertEquals(toProblem(error, options), expected);
    assertEquals(reported, [error]);
    assertEquals(
      toProblem(new StandardError({ code: "AUTH_FORBIDDEN" }), options).status,
      403,
    );
    assertEquals(reported.length, 1);
  } finally {
    restore();
  }
});

test("a failed telemetry observer preserves the original problem response", () => {
  const error = new Error("private content");
  const options = {
    requestId: "test-request",
    traceId: "test-trace",
    publicBaseUrl: "https://example.com",
  };
  const expected = toProblem(error, options);
  const restore = installProblemErrorReporter(() => {
    throw new Error("telemetry unavailable");
  });
  try {
    assertEquals(toProblem(error, options), expected);
  } finally {
    restore();
  }
});

test("a server problem is logged even when monitoring is a no-op", () => {
  const options = {
    requestId: "test-request",
    traceId: "test-trace",
    publicBaseUrl: "https://example.com",
  };
  const lines: unknown[] = [];
  const originalError = console.error;
  console.error = (line: unknown) => lines.push(line);
  const restore = installProblemErrorReporter(() => undefined);
  try {
    toProblem(new Error("database unavailable"), options);
  } finally {
    restore();
    console.error = originalError;
  }
  assertEquals(lines.length, 1);
  const logged = JSON.parse(String(lines[0]));
  assertEquals(logged.event, "http.problem");
  assertEquals(logged.requestId, "test-request");
  assertEquals(logged.status, 500);
});
