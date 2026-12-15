import { test } from "node:test";
import { Hono } from "hono";
import { assertEquals } from "../helpers/assert.ts";
import { problemResponse } from "../../packages/contracts/src/http.ts";

const publicBaseUrl = "https://example.com";

function captureLogs(run: () => Promise<void>) {
  const lines: { level: string; line: Record<string, unknown> }[] = [];
  const originalError = console.error;
  const originalInfo = console.info;
  console.error = (line: unknown) =>
    lines.push({ level: "error", line: JSON.parse(String(line)) });
  console.info = (line: unknown) =>
    lines.push({ level: "info", line: JSON.parse(String(line)) });
  return run().then(() => lines).finally(() => {
    console.error = originalError;
    console.info = originalInfo;
  });
}

function appFailingWith(error: unknown) {
  const app = new Hono();
  app.get(
    "/slow/:id",
    (context) => problemResponse(context, error, { publicBaseUrl }),
  );
  return app;
}

test("a request the client cancelled is logged as cancelled with its route, not as a 500", async () => {
  const controller = new AbortController();
  controller.abort();
  let status = 0;
  const lines = await captureLogs(async () => {
    const response = await appFailingWith(
      new DOMException("Action aborted", "AbortError"),
    ).request(
      new Request("http://localhost/slow/42", { signal: controller.signal }),
    );
    status = response.status;
  });
  assertEquals(status, 499);
  assertEquals(lines, [{
    level: "info",
    line: {
      event: "http.cancelled",
      status: 499,
      method: "GET",
      route: "/slow/:id",
      requestId: lines[0]?.line.requestId,
      traceId: lines[0]?.line.traceId,
    },
  }]);
});

test("an abort the client did not cause stays a server problem", async () => {
  const lines = await captureLogs(async () => {
    await appFailingWith(new DOMException("Action aborted", "AbortError"))
      .request("http://localhost/slow/42");
  });
  assertEquals(lines.length, 1);
  assertEquals(lines[0]?.level, "error");
  assertEquals(lines[0]?.line.status, 500);
});

test("a server problem line names the method and route", async () => {
  const lines = await captureLogs(async () => {
    await appFailingWith(new Error("database unavailable"))
      .request("http://localhost/slow/42");
  });
  assertEquals(lines.length, 1);
  assertEquals(lines[0]?.line.event, "http.problem");
  assertEquals(lines[0]?.line.method, "GET");
  assertEquals(lines[0]?.line.route, "/slow/:id");
});

test("a request no route matched logs the unmatched route and still returns its problem", async () => {
  const app = new Hono();
  app.notFound((context) =>
    problemResponse(context, new Error("no route"), { publicBaseUrl })
  );
  let status = 0;
  const lines = await captureLogs(async () => {
    status = (await app.request("http://localhost/nowhere")).status;
  });
  assertEquals(status, 500);
  assertEquals(lines.length, 1);
  assertEquals(lines[0]?.line.method, "GET");
  assertEquals(lines[0]?.line.route, "unmatched");
});
