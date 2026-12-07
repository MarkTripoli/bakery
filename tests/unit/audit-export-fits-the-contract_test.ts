import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  AUDIT_EXPORT_MAX_BYTES,
  AUDIT_EXPORT_MAX_ROWS,
  contractSchemas,
} from "../../packages/contracts/src/contracts.ts";
import { exportAuditEvents } from "../../apps/server/src/modules/auth/audit/export.ts";
import type { AuditRow } from "../../apps/server/src/modules/auth/adapters/audit-events-postgres.ts";

const ORGANIZATION = "00000000-0000-4000-8000-000000000001";
const NOW = new Date("2026-11-29T00:00:00.000Z");
const DAY_MS = 86_400_000;

function auditRows(count: number, details: unknown = {}): AuditRow[] {
  const start = NOW.getTime() - 30 * DAY_MS;
  return Array.from({ length: count }, (_, index) => {
    const createdAt = new Date(start + index * 1_000);
    const suffix = String(index).padStart(12, "0");
    return {
      id: `00000000-0000-4000-8000-${suffix}`,
      organizationId: ORGANIZATION,
      principalId: "00000000-0000-4000-9000-000000000001",
      operation: "workerEnrollments.replace",
      resourceType: "worker_enrollment",
      resourceId: `00000000-0000-4000-a000-${suffix}`,
      outcome: "succeeded",
      requestId: `request-${index}`,
      traceId: "0af7651916cd43dd8448eb211c80319c",
      details,
      createdAt,
      cursorCreatedAt: createdAt.toISOString(),
    };
  });
}

function exportOf(rows: AuditRow[]) {
  return exportAuditEvents(
    {
      query: (_text: string, values?: readonly unknown[]) => {
        const limit = Number(values?.[5]);
        return Promise.resolve({ rows: rows.slice(0, limit) });
      },
    } as unknown as Parameters<typeof exportAuditEvents>[0],
    {
      organizationId: ORGANIZATION,
      query: {
        since: new Date(NOW.getTime() - 30 * DAY_MS).toISOString(),
        until: NOW.toISOString(),
      },
      now: NOW,
    },
  );
}

test("an export of 1,000 audit events over 30 days fits the AuditExport contract", async () => {
  const exported = await exportOf(auditRows(1_000));
  const parsed = contractSchemas.AuditExport.safeParse(exported);
  assertEquals(parsed.success, true);
  assertEquals(exported.lineCount, 1_000);
  assertEquals(exported.truncated, false);
});

test("an export over the row limit is cut, flagged and still fits the contract", async () => {
  const exported = await exportOf(auditRows(AUDIT_EXPORT_MAX_ROWS + 1));
  const parsed = contractSchemas.AuditExport.safeParse(exported);
  assertEquals(parsed.success, true);
  assertEquals(exported.lineCount, AUDIT_EXPORT_MAX_ROWS);
  assertEquals(exported.truncated, true);
});

test("an export over the byte limit is cut, flagged and still fits the contract", async () => {
  const exported = await exportOf(
    auditRows(AUDIT_EXPORT_MAX_ROWS, { note: "x".repeat(1_000) }),
  );
  const parsed = contractSchemas.AuditExport.safeParse(exported);
  assertEquals(parsed.success, true);
  assertEquals(exported.truncated, true);
  assertEquals(
    new TextEncoder().encode(exported.content).byteLength <=
      AUDIT_EXPORT_MAX_BYTES,
    true,
  );
});

test("the contract refuses content one character past the shared byte limit", () => {
  const base = {
    filename: "audit-events.jsonl",
    contentType: "application/x-ndjson",
    lineCount: 1,
    truncated: true,
  };
  assertEquals(
    contractSchemas.AuditExport.safeParse({
      ...base,
      content: "x".repeat(AUDIT_EXPORT_MAX_BYTES),
    }).success,
    true,
  );
  assertEquals(
    contractSchemas.AuditExport.safeParse({
      ...base,
      content: "x".repeat(AUDIT_EXPORT_MAX_BYTES + 1),
    }).success,
    false,
  );
});
