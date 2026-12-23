import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  defaultTaskAttachmentVersionIds,
  runAttachmentVersionIds,
} from "../../apps/server/src/modules/work/run-input-pins.ts";
import {
  MAX_STEP_CONTEXT_INPUTS,
  withRunAttachmentSlots,
} from "../../apps/server/src/modules/workflow-adapter/step-context-inputs.ts";

const organizationId = "00000000-0000-4000-8000-000000000001";
const principalId = "00000000-0000-4000-8000-000000000002";
const taskId = "00000000-0000-4000-8000-000000000003";
const runId = "00000000-0000-4000-8000-000000000004";
const runStepId = "00000000-0000-4000-8000-000000000005";
const entryId = "00000000-0000-4000-8000-0000000000e1";
const versionId = "00000000-0000-4000-8000-0000000000a1";

type Call = { sql: string; params: readonly unknown[] };
type Row = Record<string, unknown>;

const readableEntry: Row = {
  id: entryId,
  parent_id: null,
  name: "notes.txt",
  name_key: "notes.txt",
  kind: "file",
  policy: "shared",
  artifact_id: null,
  system_key: null,
  owner_id: null,
  current_version_id: null,
  purged_at: null,
  updated_at: new Date(0),
  trash_parent_id: null,
};

function rowsFor(sql: string, attachments: readonly Row[], jobs: number) {
  if (sql.includes("bakery.organization_memberships")) return [{ ok: 1 }];
  if (sql.includes("string_agg")) return [{ path: "/notes", in_system: false }];
  if (sql.includes("e.policy, e.artifact_id")) return [readableEntry];
  if (sql.includes("select version.id, entry.name")) {
    return attachments.map((row) => ({ id: row.id, name: "notes.txt" }));
  }
  if (sql.includes("artifact_versions")) return attachments;
  if (sql.includes("bakery.jobs job")) {
    return Array.from({ length: jobs }, () => ({ ok: 1 }));
  }
  return [];
}

function transactionReturning(
  attachments: readonly Row[],
  options: { jobs?: number } = {},
) {
  const calls: Call[] = [];
  const transaction = {
    query: (sql: string, params: readonly unknown[]) => {
      calls.push({ sql, params });
      const rows = rowsFor(sql, attachments, options.jobs ?? 0);
      return Promise.resolve({ rows, rowCount: rows.length });
    },
  };
  return { calls, transaction: transaction as never };
}

const reader = {
  organizationId,
  principalId,
  taskId,
  context: { agentSession: undefined, sessionScopes: undefined },
} as never;

const attachedFile = { id: versionId, entry_id: entryId };

function declaredSlots(count: number) {
  return Array.from(
    { length: count },
    (_, index) => ({ slot: `declared-${index}`, value: "declared" }),
  );
}

test("the default asks for the task's current attachments only (#2352)", async () => {
  const { calls, transaction } = transactionReturning([]);
  assertEquals(await defaultTaskAttachmentVersionIds(transaction, reader), []);
  assertEquals(calls.length, 1);
  assertEquals(calls[0].params, [organizationId, taskId]);
  assertEquals(calls[0].sql.includes("artifact_type = 'attachment'"), true);
  assertEquals(
    calls[0].sql.includes("publication_status = 'current'"),
    true,
  );
});

test("a file the caller cannot read is skipped by the default (#2352)", async () => {
  const { transaction } = transactionReturning([
    { id: "00000000-0000-4000-8000-0000000000a2", entry_id: "not-an-entry" },
  ]);
  assertEquals(await defaultTaskAttachmentVersionIds(transaction, reader), []);
});

test("a file the caller can read is returned by the default (#2352)", async () => {
  const { transaction } = transactionReturning([attachedFile]);
  assertEquals(await defaultTaskAttachmentVersionIds(transaction, reader), [
    versionId,
  ]);
});

test("an absent attachment list defaults to the task's attached files (#2352)", async () => {
  const { calls, transaction } = transactionReturning([attachedFile]);
  assertEquals(
    await runAttachmentVersionIds(transaction, reader, undefined),
    [versionId],
  );
  assertEquals(calls[0].params, [organizationId, taskId]);
});

test("an explicit empty attachment list opts out of the default (#2352)", async () => {
  const { calls, transaction } = transactionReturning([attachedFile]);
  assertEquals(await runAttachmentVersionIds(transaction, reader, []), []);
  assertEquals(calls.length, 0);
});

test("an explicit attachment list is used as named (#2352)", async () => {
  const named = "00000000-0000-4000-8000-0000000000a9";
  const { calls, transaction } = transactionReturning([attachedFile]);
  assertEquals(await runAttachmentVersionIds(transaction, reader, [named]), [
    named,
  ]);
  assertEquals(calls.length, 0);
});

test("a run started without naming attachments lists the file as attachment-1 in its first step (#2352)", async () => {
  const { transaction } = transactionReturning([attachedFile]);
  const versionIds = await runAttachmentVersionIds(
    transaction,
    reader,
    undefined,
  );
  const slots = await withRunAttachmentSlots(transaction, {
    organizationId,
    runId,
    runStepId,
    modelStep: false,
    versionIds,
    declared: [],
  });
  assertEquals(slots, [{
    slot: "attachment-1",
    value: versionId,
    fileName: "notes.txt",
  }]);
});

test("attachment slots are numbered after the declared ones and stop at the input cap (#2352)", async () => {
  const { transaction } = transactionReturning([attachedFile], { jobs: 1 });
  const slots = await withRunAttachmentSlots(transaction, {
    organizationId,
    runId,
    runStepId,
    modelStep: true,
    versionIds: [versionId, versionId, versionId],
    declared: [
      ...declaredSlots(MAX_STEP_CONTEXT_INPUTS - 2),
      { slot: "attachment-1", value: "declared" },
    ],
  });
  assertEquals(slots.length, MAX_STEP_CONTEXT_INPUTS);
  assertEquals(
    slots.slice(MAX_STEP_CONTEXT_INPUTS - 1).map((item) => item.slot),
    ["attachment-2"],
  );
});
