import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { authTestOrigin } from "../helpers/auth.ts";
import type { DesktopFixture } from "../helpers/desktop-sign-in.ts";
import { adminRequest } from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

const ONE_MACHINE = {
  remoteAddr: { transport: "tcp" as const, hostname: "203.0.113.71", port: 1 },
};

type Fixture = Parameters<Parameters<typeof withWorkerFixture>[0]>[0];

async function report(
  fixture: Fixture,
  body: Record<string, unknown>,
): Promise<Response> {
  const app = fixture.app as unknown as DesktopFixture["app"];
  return await app.fetch(
    new Request(`${authTestOrigin}/v1/worker/startup-failures`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    ONE_MACHINE,
  );
}

async function enroll(fixture: Fixture) {
  const response = await adminRequest(
    fixture,
    "/v1/worker-enrollments",
    { capabilities: ["git"], slots: 1 },
    { idempotencyKey: crypto.randomUUID() },
  );
  assertEquals(response.status, 201, await response.clone().text());
  return await response.json() as {
    enrollmentId: string;
    enrollmentToken: string;
    linkCode: string;
  };
}

async function status(fixture: Fixture, enrollmentId: string) {
  const response = await adminRequest(
    fixture,
    `/v1/worker-enrollments/${enrollmentId}`,
    undefined,
    { method: "GET" },
  );
  assertEquals(response.status, 200);
  return await response.json() as {
    state: string;
    startupFailure?: {
      code: string;
      path: string | null;
      message: string;
      fixStep: string;
    } | null;
  };
}

const REPORT = {
  reason: "NATIVE_RUNTIME_CLOSURE_UNAVAILABLE",
  path: "/usr/bin/node",
  message: "realpath '/usr/bin/node' ENOENT",
};

test("a startup report with a setup code shows on the status and the list", () =>
  withWorkerFixture(async (fixture) => {
    await fixture.pgDatabase.query(
      `delete from public."rateLimit" where key like 'bakery:worker-link:%'`,
    );
    const enrollment = await enroll(fixture);
    const first = await report(fixture, {
      setupCode: enrollment.enrollmentToken,
      ...REPORT,
    });
    assertEquals(first.status, 201, await first.clone().text());
    assertEquals((await first.json()).state, "recorded");
    const shown = await status(fixture, enrollment.enrollmentId);
    assertEquals(shown.state, "pending");
    assertEquals(shown.startupFailure?.path, "/usr/bin/node");
    assertEquals(
      shown.startupFailure?.fixStep,
      "Install Node at /usr/bin/node, or fix the path, then restart the worker.",
    );
    const list = await adminRequest(
      fixture,
      "/v1/worker-enrollments",
      undefined,
      { method: "GET" },
    );
    const items = (await list.json()).items as {
      enrollmentId: string;
      startupFailure?: { code: string } | null;
    }[];
    assertEquals(
      items.find((item) => item.enrollmentId === enrollment.enrollmentId)
        ?.startupFailure?.code,
      REPORT.reason,
    );
  }));

test("a repeat report keeps the first and a link code works too", () =>
  withWorkerFixture(async (fixture) => {
    await fixture.pgDatabase.query(
      `delete from public."rateLimit" where key like 'bakery:worker-link:%'`,
    );
    const enrollment = await enroll(fixture);
    const first = await report(fixture, {
      setupCode: enrollment.linkCode,
      ...REPORT,
    });
    assertEquals(first.status, 201, await first.clone().text());
    const second = await report(fixture, {
      setupCode: enrollment.linkCode,
      reason: "WORKER_START_FAILED",
      message: "later",
    });
    assertEquals(second.status, 200);
    assertEquals((await second.json()).state, "already_recorded");
    const shown = await status(fixture, enrollment.enrollmentId);
    assertEquals(shown.startupFailure?.code, REPORT.reason);
  }));

test("unknown, expired and oversized reports are refused", () =>
  withWorkerFixture(async (fixture) => {
    await fixture.pgDatabase.query(
      `delete from public."rateLimit" where key like 'bakery:worker-link:%'`,
    );
    const unknown = await report(fixture, {
      setupCode: "no-such-setup-code-0000",
      ...REPORT,
    });
    assertEquals(unknown.status, 404);
    const enrollment = await enroll(fixture);
    const oversized = await report(fixture, {
      setupCode: enrollment.enrollmentToken,
      ...REPORT,
      message: "x".repeat(301),
    });
    assertEquals(oversized.status, 422);
    await fixture.pgDatabase.query(
      `update bakery.worker_enrollments
       set expires_at = clock_timestamp() - interval '1 minute'
       where id = $1`,
      [enrollment.enrollmentId],
    );
    const expired = await report(fixture, {
      setupCode: enrollment.enrollmentToken,
      ...REPORT,
    });
    assertEquals(expired.status, 409);
    assertEquals(
      (await status(fixture, enrollment.enrollmentId)).state,
      "expired",
    );
  }));
