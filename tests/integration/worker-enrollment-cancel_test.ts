import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import {
  adminRequest,
  enrollWorker,
  problemCode,
  registerWorker,
  workerCredential,
} from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

const cancelRequest = (
  fixture: Parameters<typeof adminRequest>[0],
  enrollmentId: string,
) =>
  adminRequest(
    fixture,
    `/v1/worker-enrollments/${enrollmentId}`,
    {},
    { method: "PATCH", idempotencyKey: crypto.randomUUID() },
  );

test("a canceled pending enrollment refuses its setup code", () =>
  withWorkerFixture(async (fixture) => {
    const created = await enrollWorker(fixture, { name: "cancel-then-redeem" });
    assertEquals(created.status, 201);
    const enrollment = contractSchemas.WorkerEnrollment.parse(
      await created.json(),
    );

    const cancel = await cancelRequest(fixture, enrollment.enrollmentId);
    assertEquals(cancel.status, 200);
    const body = contractSchemas.EnrollmentStatus.parse(await cancel.json());
    assertEquals(body.state, "canceled");

    const registration = await registerWorker(
      fixture,
      enrollment.enrollmentToken,
      workerCredential(),
      { name: "cancel-then-redeem" },
    );
    assert(registration.status >= 400 && registration.status < 500);
    await registration.body?.cancel();

    const listed = await adminRequest(
      fixture,
      "/v1/worker-enrollments?limit=100",
      undefined,
      { method: "GET" },
    );
    assertEquals(listed.status, 200);
    const page: unknown = contractSchemas["Page<WorkerEnrollmentSummary>"]
      .parse(await listed.json());
    assert(
      typeof page === "object" && page !== null && "items" in page &&
        Array.isArray(page.items),
    );
    const entry = page.items.find((item: unknown) =>
      typeof item === "object" && item !== null &&
      "enrollmentId" in item && item.enrollmentId === enrollment.enrollmentId
    );
    assert(typeof entry === "object" && entry !== null && "state" in entry);
    assertEquals(entry.state, "canceled");
  }));

test("canceling an already canceled or unknown enrollment is refused", () =>
  withWorkerFixture(async (fixture) => {
    const created = await enrollWorker(fixture, { name: "cancel-twice" });
    assertEquals(created.status, 201);
    const enrollment = contractSchemas.WorkerEnrollment.parse(
      await created.json(),
    );
    assertEquals(
      (await cancelRequest(fixture, enrollment.enrollmentId)).status,
      200,
    );

    const again = await cancelRequest(fixture, enrollment.enrollmentId);
    assertEquals(again.status, 409);
    assertEquals(await problemCode(again), "STATE_CONFLICT");

    const unknown = await cancelRequest(fixture, crypto.randomUUID());
    assertEquals(unknown.status, 404);
    await unknown.body?.cancel();
  }));
