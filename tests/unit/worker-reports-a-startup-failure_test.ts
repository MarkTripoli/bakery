import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  missingPathFromDiagnostic,
  reportStartupFailure,
} from "../../apps/worker/src/startup-report.ts";
import {
  cleanReportedText,
  startupFailureProjection,
  startupFixStep,
} from "../../apps/server/src/modules/execution/startup-failure-fields.ts";

const CONFIG = {
  serverUrl: "http://bakery.test/",
  enrollmentToken: "setup-code-0001",
};

test("a startup failure is reported once with the setup code and the missing path", async () => {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const result = await reportStartupFailure({
    config: CONFIG,
    reason: "NATIVE_RUNTIME_CLOSURE_UNAVAILABLE",
    diagnostic: "realpath '/usr/bin/node' ENOENT",
    fetcher: (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return Promise.resolve({ status: 201 });
    },
  });
  assertEquals(result, "sent");
  assertEquals(calls.length, 1);
  assertEquals(
    calls[0]!.url,
    "http://bakery.test/v1/worker/startup-failures",
  );
  assertEquals(calls[0]!.body, {
    setupCode: "setup-code-0001",
    reason: "NATIVE_RUNTIME_CLOSURE_UNAVAILABLE",
    path: "/usr/bin/node",
    message: "realpath '/usr/bin/node' ENOENT",
  });
});

test("a failed report never throws and no setup code skips the report", async () => {
  const failed = await reportStartupFailure({
    config: CONFIG,
    reason: "WORKER_START_FAILED",
    fetcher: () => Promise.reject(new Error("offline")),
  });
  assertEquals(failed, "failed");
  let called = false;
  const skipped = await reportStartupFailure({
    config: { serverUrl: CONFIG.serverUrl },
    reason: "WORKER_START_FAILED",
    fetcher: () => {
      called = true;
      return Promise.resolve({ status: 201 });
    },
  });
  assertEquals(skipped, "skipped");
  assertEquals(called, false);
});

test("the missing path is read from the diagnostic and the fix step is derived", () => {
  assertEquals(
    missingPathFromDiagnostic("realpath '/usr/bin/node' ENOENT"),
    "/usr/bin/node",
  );
  assertEquals(missingPathFromDiagnostic("no path here"), undefined);
  assertEquals(
    startupFixStep("NATIVE_RUNTIME_CLOSURE_UNAVAILABLE", "/usr/bin/node"),
    "Install Node at /usr/bin/node, or fix the path, then restart the worker.",
  );
  assertEquals(
    startupFixStep("OTHER", "/etc/x"),
    "Restore /etc/x, then restart the worker.",
  );
  assertEquals(
    startupFixStep("OTHER", null),
    "Fix the problem named above, then restart the worker.",
  );
  assertEquals(cleanReportedText("a\u0000b\n"), "a b");
});

test("a stored failure projects the same fields for both views", () => {
  assertEquals(
    startupFailureProjection({
      startup_failure_code: null,
      startup_failure_path: null,
      startup_failure_message: null,
      startup_failure_fix_step: null,
      startup_failure_reported_at: null,
    }),
    null,
  );
  assertEquals(
    startupFailureProjection({
      startup_failure_code: "X",
      startup_failure_path: "/a",
      startup_failure_message: "m",
      startup_failure_fix_step: "f",
      startup_failure_reported_at: new Date("2026-01-01T00:00:00.000Z"),
    }),
    {
      code: "X",
      path: "/a",
      message: "m",
      fixStep: "f",
      reportedAt: "2026-01-01T00:00:00.000Z",
    },
  );
});
