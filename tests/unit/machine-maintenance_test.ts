import { assertEquals } from "@std/assert";
import type { WorkerMaintenanceResponse } from "../../apps/web/src/api/client.ts";
import {
  agentUpdateOf,
  currentOperation,
  isCancelable,
  isUnderway,
  MAINTENANCE_VISIBLE_MS,
  operationCard,
} from "../../apps/web/src/pages/machine-maintenance.ts";

const NOW = Date.parse("2026-02-03T10:00:00.000Z");

function operation(
  fields: Partial<WorkerMaintenanceResponse>,
): WorkerMaintenanceResponse {
  return {
    id: crypto.randomUUID(),
    workerHostId: crypto.randomUUID(),
    verb: "update_component",
    componentKey: "worker-supervisor",
    targetVersion: "3.1.0",
    targetDigest: null,
    requestedBy: crypto.randomUUID(),
    expectedInventoryRevision: 1,
    expectedCredentialGeneration: 1,
    capturedDesiredMode: "accepting",
    phase: "queued",
    deadlineAt: "2026-02-03T10:30:00.000Z",
    expiresAt: "2026-02-04T10:00:00.000Z",
    result: null,
    createdAt: "2026-02-03T09:50:00.000Z",
    updatedAt: "2026-02-03T09:50:00.000Z",
    version: 1,
    ...fields,
  } as WorkerMaintenanceResponse;
}

Deno.test("each phase of an update says one thing, and the unknown outcome is never called a failure", () => {
  const card = (
    phase: string,
    result: unknown = null,
  ) => operationCard(operation({ phase, result } as never)).kind;
  assertEquals(card("queued"), "working");
  assertEquals(card("assigned"), "working");
  assertEquals(card("applying"), "working");
  assertEquals(card("waiting_for_idle"), "waitingForIdle");
  assertEquals(
    card("needs_attention", { reason: "idle_wait_exceeded" }),
    "waitedTooLong",
  );
  assertEquals(card("needs_attention"), "unknown");
  assertEquals(card("reconciling"), "unknown");
  assertEquals(card("succeeded"), "succeeded");
  assertEquals(card("failed", { reason: "rolled_back" }), "failed");
  assertEquals(card("canceled", { reason: "host_revoked" }), "canceledRetired");
  assertEquals(card("canceled"), "canceled");
  assertEquals(card("expired"), "expired");
});

Deno.test("Cancel is offered only while the machine has not started the change", () => {
  const cancelable = (phase: string, result: unknown = null) =>
    isCancelable(operationCard(operation({ phase, result } as never)));
  assertEquals(cancelable("queued"), true);
  assertEquals(cancelable("waiting_for_idle"), true);
  assertEquals(
    cancelable("needs_attention", { reason: "idle_wait_exceeded" }),
    true,
  );
  assertEquals(cancelable("assigned"), false);
  assertEquals(cancelable("applying"), false);
  assertEquals(cancelable("reconciling"), false);
  assertEquals(cancelable("succeeded"), false);
});

Deno.test("a failed change names why in a fixed set of reasons", () => {
  const reason = (code: string | null) => {
    const card = operationCard(
      operation(
        { phase: "failed", result: code ? { reason: code } : null } as never,
      ),
    );
    return card.kind === "failed" ? card.reason : null;
  };
  assertEquals(reason("rolled_back"), "rolledBack");
  assertEquals(reason("installed_digest_mismatch"), "notVerified");
  assertEquals(reason("release_verification_failed"), "notVerified");
  assertEquals(reason("authority_revoked"), "authorityEnded");
  assertEquals(reason("anything_else"), "other");
  assertEquals(reason(null), "other");
});

Deno.test("the card shows the newest software change, an open one always, a finished one for a day", () => {
  const refresh = operation(
    { verb: "refresh_inventory", phase: "queued" } as never,
  );
  const finished = operation({
    phase: "succeeded",
    updatedAt: new Date(NOW - MAINTENANCE_VISIBLE_MS + 60_000).toISOString(),
  } as never);
  const stale = operation({
    phase: "failed",
    updatedAt: new Date(NOW - MAINTENANCE_VISIBLE_MS - 60_000).toISOString(),
  } as never);
  const open = operation({
    phase: "waiting_for_idle",
    updatedAt: new Date(NOW - 5 * MAINTENANCE_VISIBLE_MS).toISOString(),
  } as never);
  const install = operation(
    { verb: "install_component", phase: "queued" } as never,
  );
  assertEquals(currentOperation([install, refresh, finished], NOW), finished);
  assertEquals(currentOperation([refresh, finished], NOW), finished);
  assertEquals(currentOperation([refresh, stale], NOW), null);
  assertEquals(currentOperation([open, stale], NOW), open);
  assertEquals(currentOperation([], NOW), null);
});

Deno.test("the machine counts as updating while the change is open, not once it ends", () => {
  const underway = (phase: string, result: unknown = null) =>
    isUnderway(operationCard(operation({ phase, result } as never)));
  assertEquals(underway("waiting_for_idle"), true);
  assertEquals(underway("reconciling"), true);
  assertEquals(underway("succeeded"), false);
  assertEquals(underway("canceled"), false);
  assertEquals(isUnderway(null), false);
});

Deno.test("an agent's update row follows its newest update and names why it failed", () => {
  const id = crypto.randomUUID();
  const forAgent = (
    fields: Partial<WorkerMaintenanceResponse>,
    key = "harness.claude",
  ) =>
    agentUpdateOf(
      [operation({ id, componentKey: key, ...fields })],
      "harness.claude",
      NOW,
    );
  assertEquals(forAgent({ phase: "waiting_for_idle" })?.kind, "waiting");
  assertEquals(forAgent({ phase: "applying" })?.kind, "running");
  assertEquals(forAgent({ phase: "reconciling" })?.kind, "unknown");
  assertEquals(forAgent({ phase: "succeeded" }), null);
  assertEquals(forAgent({ phase: "applying" }, "harness.codex"), null);
  assertEquals(
    forAgent({
      phase: "needs_attention",
      result: { reason: "idle_wait_exceeded" },
    }),
    {
      operationId: id,
      target: "3.1.0",
      kind: "failed",
      reason: "agentBusy",
      message: null,
      stuck: true,
    },
  );
  const failed = (result: unknown, updatedAt = "2026-02-03T09:50:00.000Z") =>
    forAgent({ phase: "failed", result, updatedAt } as never);
  assertEquals(
    failed({ reason: "update_failed", diagnostic: "EACCES" }),
    {
      operationId: id,
      target: "3.1.0",
      kind: "failed",
      reason: "updateFailed",
      message: "EACCES",
      stuck: false,
    },
  );
  const reasonOf = (result: unknown) => {
    const update = failed(result);
    return update?.kind === "failed" ? update.reason : null;
  };
  assertEquals(reasonOf({ reason: "version_mismatch" }), "versionMismatch");
  assertEquals(
    reasonOf({ reason: "unsupported_after_update" }),
    "unsupportedAfterUpdate",
  );
  assertEquals(reasonOf({ reason: "rolled_back" }), "other");
  assertEquals(
    failed(
      { reason: "update_failed" },
      new Date(NOW - MAINTENANCE_VISIBLE_MS - 1).toISOString(),
    ),
    null,
  );
});
