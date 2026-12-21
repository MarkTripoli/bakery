/**
 * The trigger of an automation version (issue #36): data, never an expression.
 * It is one of two shapes and nothing else is accepted:
 *
 *   { "type": "schedule", "cron": "0 9 * * mon-fri", "timezone": "Europe/Berlin" }
 *   { "type": "event", "provider": "github", "kind": "issues", "action": "opened",
 *     "filter": { "repository": "acme/web" } }
 *
 * A schedule is a five-field cron expression and an IANA timezone (see
 * `schedule.ts`); both are stored in one canonical form (single spaces and lower
 * case in the expression, the runtime's name for the zone). An event names the provider and the kind (and optionally the
 * action) of a verified inbound event and an explicit filter: equality on the
 * named fields of the event's normalized projection, at most 16 of them, scalar
 * values only. There is no predicate language, no pattern and no nesting.
 */
import { canonicalTimeZone, isValidTimeZone, parseCron } from "./schedule.ts";

export type ScheduleTrigger = Readonly<{
  type: "schedule";
  cron: string;
  timezone: string;
}>;

export type EventFilterValue = string | number | boolean;

export type EventTrigger = Readonly<{
  type: "event";
  provider: "github";
  kind: string;
  /** Present only when the trigger names an action. */
  action?: string;
  filter: Readonly<Record<string, EventFilterValue>>;
}>;

export type FormFieldType = "text" | "number" | "boolean";

export type FormField = Readonly<{
  name: string;
  type: FormFieldType;
  required: boolean;
}>;

export type WebhookTrigger = Readonly<{
  type: "webhook";
  secretDigest: string;
}>;

export type FormTrigger = Readonly<{
  type: "form";
  title: string;
  fields: readonly FormField[];
  secretDigest: string;
}>;

export type AutomationTrigger =
  | ScheduleTrigger
  | EventTrigger
  | WebhookTrigger
  | FormTrigger;

export type WebhookDraft = Readonly<{ type: "webhook" }>;

export type FormDraft = Readonly<{
  type: "form";
  title: string;
  fields: readonly FormField[];
}>;

export type TriggerDraft =
  | ScheduleTrigger
  | EventTrigger
  | WebhookDraft
  | FormDraft;

export const FORM_FIELD_TYPES = ["text", "number", "boolean"] as const;
export const MAX_FORM_FIELDS = 32;

/** A trigger that is not one of the shapes, with the path to the part and why. */
export class TriggerError extends Error {
  override readonly name = "TriggerError";
  readonly path: readonly string[];
  readonly reason: string;
  constructor(path: readonly string[], reason: string) {
    super(`${path.join(".") || "trigger"}: ${reason}`);
    this.path = path;
    this.reason = reason;
  }
}

/** The providers whose verified inbound events can trigger an automation. */
export const TRIGGER_PROVIDERS = ["github"] as const;

const MAX_FILTER_ENTRIES = 16;
const MAX_FILTER_STRING = 256;
const EVENT_NAME = /^[a-z][a-z0-9_.-]{0,63}$/;
const FILTER_KEY = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const FORM_TITLE = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,79}$/;
const FORM_FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const SECRET_DIGEST = /^[0-9a-f]{64}$/;

function plainObject(value: unknown): value is Record<string, unknown> {
  // Only a plain object: an array, a class instance or a null-prototype object is not one.
  return typeof value === "object" && value !== null &&
    Object.getPrototypeOf(value) === Object.prototype;
}

function onlyKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  path: readonly string[],
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      throw new TriggerError([...path, key], "unknown_key");
    }
  }
}

function parseFilter(
  value: unknown,
): Record<string, EventFilterValue> {
  if (value === undefined) return {};
  if (!plainObject(value)) {
    throw new TriggerError(["filter"], "filter_not_object");
  }
  const entries = Object.entries(value);
  if (entries.length > MAX_FILTER_ENTRIES) {
    throw new TriggerError(["filter"], "filter_too_large");
  }
  const filter: Record<string, EventFilterValue> = {};
  for (const [key, entry] of entries.sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!FILTER_KEY.test(key)) {
      throw new TriggerError(["filter", key], "filter_key_invalid");
    }
    if (typeof entry === "string") {
      if (entry.length > MAX_FILTER_STRING) {
        throw new TriggerError(["filter", key], "filter_value_too_long");
      }
    } else if (typeof entry === "number") {
      if (!Number.isFinite(entry)) {
        throw new TriggerError(["filter", key], "filter_value_invalid");
      }
    } else if (typeof entry !== "boolean") {
      throw new TriggerError(["filter", key], "filter_value_invalid");
    }
    filter[key] = entry;
  }
  return filter;
}

/** Reads a trigger, or throws a `TriggerError` naming the part that is wrong. */
export function parseTriggerDraft(value: unknown): TriggerDraft {
  if (!plainObject(value)) throw new TriggerError([], "trigger_not_object");
  if (value.type === "webhook") {
    onlyKeys(value, ["type"], []);
    return { type: "webhook" };
  }
  if (value.type === "form") {
    onlyKeys(value, ["type", "title", "fields"], []);
    return {
      type: "form",
      title: parseFormTitle(value.title),
      fields: parseFormFields(value.fields),
    };
  }
  if (value.type === "schedule") {
    onlyKeys(value, ["type", "cron", "timezone"], []);
    if (typeof value.cron !== "string") {
      throw new TriggerError(["cron"], "cron_invalid");
    }
    try {
      parseCron(value.cron);
    } catch {
      throw new TriggerError(["cron"], "cron_invalid");
    }
    if (
      typeof value.timezone !== "string" || !isValidTimeZone(value.timezone)
    ) {
      throw new TriggerError(["timezone"], "timezone_invalid");
    }
    // Stored in one form, so equivalent schedules are equal and have one digest:
    // single spaces and lower-case names, and the runtime's own name for the zone.
    return {
      type: "schedule",
      cron: value.cron.trim().replace(/[ \t]+/g, " ").toLowerCase(),
      timezone: canonicalTimeZone(value.timezone),
    };
  }
  if (value.type === "event") {
    onlyKeys(value, ["type", "provider", "kind", "action", "filter"], []);
    if (
      typeof value.provider !== "string" ||
      !(TRIGGER_PROVIDERS as readonly string[]).includes(value.provider)
    ) throw new TriggerError(["provider"], "provider_unknown");
    if (typeof value.kind !== "string" || !EVENT_NAME.test(value.kind)) {
      throw new TriggerError(["kind"], "kind_invalid");
    }
    if (
      value.action !== undefined &&
      (typeof value.action !== "string" || !EVENT_NAME.test(value.action))
    ) throw new TriggerError(["action"], "action_invalid");
    return {
      type: "event",
      provider: value.provider as "github",
      kind: value.kind,
      ...(value.action === undefined ? {} : { action: value.action as string }),
      filter: parseFilter(value.filter),
    };
  }
  throw new TriggerError(["type"], "type_unknown");
}

export function parseTrigger(value: unknown): AutomationTrigger {
  if (
    plainObject(value) && (value.type === "webhook" || value.type === "form")
  ) {
    const { secretDigest, ...draftValue } = value;
    if (typeof secretDigest !== "string" || !SECRET_DIGEST.test(secretDigest)) {
      throw new TriggerError(["secretDigest"], "secret_digest_invalid");
    }
    return {
      ...(parseTriggerDraft(draftValue) as WebhookDraft | FormDraft),
      secretDigest,
    };
  }
  return parseTriggerDraft(value) as ScheduleTrigger | EventTrigger;
}

function parseFormTitle(value: unknown): string {
  if (typeof value !== "string") {
    throw new TriggerError(["title"], "title_invalid");
  }
  const title = value.trim().replace(/\s+/g, " ");
  if (!FORM_TITLE.test(title)) {
    throw new TriggerError(["title"], "title_invalid");
  }
  return title;
}

function parseFormField(entry: unknown, index: number): FormField {
  const path = ["fields", String(index)];
  if (!plainObject(entry)) throw new TriggerError(path, "field_not_object");
  onlyKeys(entry, ["name", "type", "required"], path);
  if (typeof entry.name !== "string" || !FORM_FIELD_NAME.test(entry.name)) {
    throw new TriggerError([...path, "name"], "field_name_invalid");
  }
  if (
    typeof entry.type !== "string" ||
    !(FORM_FIELD_TYPES as readonly string[]).includes(entry.type)
  ) throw new TriggerError([...path, "type"], "field_type_invalid");
  if (entry.required !== undefined && typeof entry.required !== "boolean") {
    throw new TriggerError([...path, "required"], "field_required_invalid");
  }
  return {
    name: entry.name,
    type: entry.type as FormFieldType,
    required: entry.required === true,
  };
}

function parseFormFields(value: unknown): FormField[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new TriggerError(["fields"], "fields_invalid");
  }
  if (value.length > MAX_FORM_FIELDS) {
    throw new TriggerError(["fields"], "fields_too_many");
  }
  const fields = value.map(parseFormField).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  );
  for (let index = 1; index < fields.length; index++) {
    if (fields[index]!.name === fields[index - 1]!.name) {
      throw new TriggerError(
        ["fields", fields[index]!.name],
        "field_name_duplicate",
      );
    }
  }
  return fields;
}

export function describeTrigger(trigger: AutomationTrigger): string {
  switch (trigger.type) {
    case "schedule":
      return `When the schedule "${trigger.cron}" in ${trigger.timezone} is due`;
    case "event":
      return `When ${trigger.provider} reports ${trigger.kind}${
        trigger.action === undefined ? "" : ` ${trigger.action}`
      }`;
    case "webhook":
      return "When the webhook is called";
    case "form":
      return `When the ${trigger.title} form is sent`;
  }
}
