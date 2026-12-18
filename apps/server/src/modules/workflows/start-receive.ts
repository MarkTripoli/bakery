import { StandardError } from "@bakery/contracts/http";
import {
  type WorkflowStart,
  type WorkflowStartField,
  type WorkflowStartForm,
  type WorkflowStartReceipt,
  WorkflowStartsSchema,
} from "@bakery/contracts/workflow-starts";
import {
  type PgDatabase,
  type PgTransactionClient,
  withPgTransaction,
} from "../../platform/database.ts";
import { sameSecret } from "../../platform/same-secret.ts";
import { startAddressToken, startSigningSecret } from "./start-address.ts";
import { fireStart, type StartFiringOutcome } from "./start-firing.ts";
import { namesRepository } from "./start-read.ts";

export type AddressKind = "webhook" | "form";

export type StartAddress = Readonly<{
  workflowId: string;
  startId: string;
  token: string;
}>;

type AddressedOn = Extract<WorkflowStart["on"], { kind: AddressKind }>;

export type AddressedStart = Readonly<{
  organizationId: string;
  workflowId: string;
  versionId: string;
  start: WorkflowStart & { on: AddressedOn };
  signingSecret: string;
}>;

export type FieldValue = string | number | boolean;

export type FieldRead =
  | Readonly<{ ok: true; values: Readonly<Record<string, FieldValue>> }>
  | Readonly<{ ok: false; invalid: readonly string[] }>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const START_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TEXT_LIMITS = { text: 500, longText: 10_000, email: 320 } as const;

export function plausibleAddress(address: StartAddress): boolean {
  return UUID.test(address.workflowId) && START_ID.test(address.startId) &&
    TOKEN.test(address.token);
}

function blank(value: unknown): boolean {
  return value === undefined || value === null ||
    (typeof value === "string" && value.trim() === "");
}

function fieldValue(
  field: WorkflowStartField,
  raw: unknown,
): FieldValue | undefined {
  switch (field.type) {
    case "number": {
      const value = typeof raw === "string" && raw.trim() !== ""
        ? Number(raw)
        : raw;
      return typeof value === "number" && Number.isFinite(value)
        ? value
        : undefined;
    }
    case "yesNo":
      if (typeof raw === "boolean") return raw;
      if (raw === "true" || raw === "yes") return true;
      if (raw === "false" || raw === "no") return false;
      return undefined;
    case "email":
      return typeof raw === "string" && raw.length <= TEXT_LIMITS.email &&
          EMAIL.test(raw.trim())
        ? raw.trim()
        : undefined;
    default:
      return typeof raw === "string" && raw.length <= TEXT_LIMITS[field.type]
        ? raw
        : undefined;
  }
}

export function readFieldValues(
  fields: readonly WorkflowStartField[],
  body: unknown,
): FieldRead {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, invalid: fields.map((field) => field.name) };
  }
  const values: Record<string, FieldValue> = {};
  const invalid: string[] = [];
  for (const field of fields) {
    const raw = Object.hasOwn(body, field.name)
      ? (body as Record<string, unknown>)[field.name]
      : undefined;
    if (blank(raw)) {
      if (field.required) invalid.push(field.name);
      continue;
    }
    const value = fieldValue(field, raw);
    if (value === undefined) invalid.push(field.name);
    else values[field.name] = value;
  }
  return invalid.length === 0 ? { ok: true, values } : { ok: false, invalid };
}

function notFound(): StandardError {
  return new StandardError({ code: "RESOURCE_NOT_FOUND" });
}

function addressed(
  start: WorkflowStart,
  kind: AddressKind,
): start is WorkflowStart & { on: AddressedOn } {
  return start.on.kind === kind;
}

export async function findAddressedStart(
  transaction: PgTransactionClient,
  secret: string,
  address: StartAddress,
  kind: AddressKind,
): Promise<AddressedStart> {
  if (!plausibleAddress(address)) throw notFound();
  const rows = await transaction.query<
    { organization_id: string; version_id: string; starts: unknown }
  >(
    `select definition.organization_id, version.id as version_id,
            version.starts
       from bakery.workflow_definitions definition
       join bakery.workflow_versions version
         on version.organization_id = definition.organization_id
        and version.id = definition.active_version_id
      where definition.id = $1 and definition.enabled`,
    [address.workflowId],
  );
  const row = rows.rows[0];
  if (row === undefined) throw notFound();
  const start = WorkflowStartsSchema.parse(row.starts).find((one) =>
    one.id === address.startId
  );
  if (start === undefined || !addressed(start, kind)) throw notFound();
  const named = {
    organizationId: row.organization_id,
    workflowId: address.workflowId,
    startId: start.id,
    key: start.on.key,
  };
  if (!sameSecret(address.token, startAddressToken(secret, named))) {
    throw notFound();
  }
  return {
    organizationId: row.organization_id,
    workflowId: address.workflowId,
    versionId: row.version_id,
    start,
    signingSecret: startSigningSecret(secret, named),
  };
}

export function formOf(start: AddressedStart): WorkflowStartForm {
  const on = start.start.on;
  return {
    title: on.kind === "form" ? on.title : start.start.id,
    fields: on.fields,
  };
}

function invalidFields(names: readonly string[]): StandardError {
  return new StandardError({
    code: "UNPROCESSABLE",
    params: {
      issues: names.map((name) => ({
        path: ["values", name],
        code: "field_invalid",
        message: "field invalid",
      })),
    },
  });
}

export function receiptOf(outcome: StartFiringOutcome): WorkflowStartReceipt {
  switch (outcome.result) {
    case "started":
      return { status: "started" };
    case "duplicate":
      return { status: "duplicate" };
    case "failed":
      return { status: "failed", code: outcome.code ?? "start_failed" };
    case "skipped_rate":
      throw new StandardError({ code: "RATE_LIMITED" });
    case "superseded":
      throw notFound();
  }
}

export async function fireAddressedStart(
  transaction: PgTransactionClient,
  found: AddressedStart,
  deliveryKey: string,
  body: unknown,
): Promise<WorkflowStartReceipt> {
  const read = readFieldValues(found.start.on.fields, body);
  if (!read.ok) throw invalidFields(read.invalid);
  const repositoryId = found.start.inputs?.repositoryId;
  if (
    !namesRepository(found.start.inputs) || typeof repositoryId !== "string"
  ) {
    return { status: "failed", code: "start_repository_missing" };
  }
  return receiptOf(
    await fireStart(
      transaction,
      found.organizationId,
      { deliveryKey, values: read.values },
      { id: repositoryId },
      {
        workflowId: found.workflowId,
        versionId: found.versionId,
        startId: found.start.id,
      },
    ),
  );
}

export async function readStartForm(
  database: PgDatabase,
  secret: string,
  address: StartAddress,
): Promise<WorkflowStartForm> {
  return await withPgTransaction(
    database,
    async (transaction) =>
      formOf(await findAddressedStart(transaction, secret, address, "form")),
  );
}
