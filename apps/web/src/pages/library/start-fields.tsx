import { type ReactNode, useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CheckIcon, CopyIcon, ExternalLinkIcon, XIcon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormField } from "@/components/form-field";
import {
  WORKFLOW_START_FIELD_TYPES,
  WORKFLOW_START_MAX_FIELDS,
  type WorkflowStart,
  type WorkflowStartField,
} from "@bakery/contracts/workflow-starts";
import { useBakeryApi } from "../../api/context.tsx";
import { workflowStartAddressQueryOptions } from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  type AddressedKind,
  fieldNameOf,
  newAddressKey,
  type StartProblem,
  withFields,
} from "./start-list.ts";

type AddressedOn = Extract<WorkflowStart["on"], { kind: AddressedKind }>;

type AddressedProps = {
  readonly start: WorkflowStart;
  readonly on: AddressedOn;
  readonly base: string;
  readonly workflowId: string;
  readonly problem: StartProblem | undefined;
  readonly onChange: (start: WorkflowStart, typing?: string) => void;
};

export function AddressedFields(props: AddressedProps) {
  const { translate } = useI18n();
  const { start, on, base, onChange } = props;
  return (
    <>
      {on.kind === "form"
        ? (
          <FormField
            htmlFor={`${base}-form-title`}
            label={translate("library.editor.start.formTitle")}
            required
          >
            <Input
              autoComplete="off"
              id={`${base}-form-title`}
              maxLength={120}
              onChange={(event) =>
                onChange(
                  { ...start, on: { ...on, title: event.target.value } },
                  "form-title",
                )}
              value={on.title}
            />
          </FormField>
        )
        : null}
      <FieldsEditor {...props} />
      <AddressBlock {...props} />
      <Button
        className="self-start pointer-coarse:h-11"
        onClick={() =>
          onChange({ ...start, on: { ...on, key: newAddressKey() } })}
        variant="outline"
      >
        {translate("library.editor.start.address.newKey")}
      </Button>
      <p className="text-xs text-foreground/70">
        {translate("library.editor.start.address.newKeyHelp")}
      </p>
    </>
  );
}

function FieldsEditor(
  { start, on, base, problem, onChange }: AddressedProps,
) {
  const { translate } = useI18n();
  const replace = (index: number, field: WorkflowStartField) =>
    onChange(
      withFields(
        start,
        on.fields.map((one, at) => at === index ? field : one),
      ),
      `field-${index}`,
    );
  const add = () => {
    const label = translate("library.editor.start.fieldDefault");
    const taken = new Set(on.fields.map((field) => field.name));
    let name = fieldNameOf(label);
    for (let n = 2; taken.has(name); n += 1) {
      name = `${fieldNameOf(label)}${n}`;
    }
    onChange(
      withFields(start, [
        ...on.fields,
        { name, label, type: "text", required: false },
      ]),
    );
  };
  return (
    <fieldset
      aria-describedby={`${base}-fields-help`}
      className="flex flex-col gap-3"
      data-testid="start-fields-editor"
      id={`${base}-input-@fields`}
      tabIndex={-1}
    >
      <legend className="text-sm font-medium">
        {translate("library.editor.start.fields")}
      </legend>
      <p className="text-xs text-foreground/70" id={`${base}-fields-help`}>
        {translate(
          on.kind === "form"
            ? "library.editor.start.fieldsHelp.form"
            : "library.editor.start.fieldsHelp.webhook",
        )}
      </p>
      {on.fields.length === 0
        ? (
          <p className="text-xs text-foreground/70">
            {translate("library.editor.start.fieldsNone")}
          </p>
        )
        : null}
      {on.fields.map((field, index) => (
        <FieldRow
          base={`${base}-field-${index}`}
          field={field}
          key={index}
          onChange={(next) => replace(index, next)}
          onRemove={() =>
            onChange(
              withFields(start, on.fields.filter((_, at) => at !== index)),
            )}
        />
      ))}
      {problem === undefined ? null : (
        <Alert variant="destructive">
          <AlertDescription>
            {translate("library.editor.start.problem.field")}
          </AlertDescription>
        </Alert>
      )}
      <Button
        className="self-start pointer-coarse:h-11"
        disabled={on.fields.length >= WORKFLOW_START_MAX_FIELDS}
        onClick={add}
        variant="outline"
      >
        {translate("library.editor.start.field.add")}
      </Button>
    </fieldset>
  );
}

function FieldRow(
  { base, field, onChange, onRemove }: {
    readonly base: string;
    readonly field: WorkflowStartField;
    readonly onChange: (field: WorkflowStartField) => void;
    readonly onRemove: () => void;
  },
) {
  const { translate } = useI18n();
  const relabel = (label: string) =>
    onChange({
      ...field,
      label,
      name: field.name === fieldNameOf(field.label)
        ? fieldNameOf(label)
        : field.name,
    });
  return (
    <div
      className="flex flex-col gap-2 rounded-md border border-border p-3"
      data-testid="start-field"
    >
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <FormField
            htmlFor={`${base}-label`}
            label={translate("library.editor.start.field.label")}
          >
            <Input
              autoComplete="off"
              id={`${base}-label`}
              maxLength={120}
              onChange={(event) => relabel(event.target.value)}
              value={field.label}
            />
          </FormField>
        </div>
        <Button
          aria-label={translate("library.editor.start.field.remove", {
            label: field.label,
          })}
          className="pointer-coarse:size-11"
          onClick={onRemove}
          size="icon"
          variant="ghost"
        >
          <XIcon aria-hidden="true" />
        </Button>
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <FormField
          htmlFor={`${base}-name`}
          label={translate("library.editor.start.field.name")}
        >
          <Input
            autoComplete="off"
            className="font-mono"
            id={`${base}-name`}
            maxLength={64}
            onChange={(event) =>
              onChange({ ...field, name: event.target.value })}
            value={field.name}
          />
        </FormField>
        <Combobox
          id={`${base}-type`}
          label={translate("library.editor.start.field.type")}
          onChange={(event) => {
            const type = WORKFLOW_START_FIELD_TYPES.find((one) =>
              one === event.currentTarget.value
            );
            if (type !== undefined) onChange({ ...field, type });
          }}
          options={WORKFLOW_START_FIELD_TYPES.map((type) => ({
            value: type,
            label: translate(`library.editor.start.fieldType.${type}`),
          }))}
          value={field.type}
        />
      </div>
      <div className="flex items-center gap-2">
        <Checkbox
          checked={field.required}
          id={`${base}-required`}
          onCheckedChange={(checked) =>
            onChange({ ...field, required: checked === true })}
        />
        <Label htmlFor={`${base}-required`}>
          {translate("library.editor.start.field.required")}
        </Label>
      </div>
    </div>
  );
}

function AddressBlock({ start, on, workflowId }: AddressedProps) {
  const { translate } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const address = useQuery(
    workflowStartAddressQueryOptions(api, scope, {
      workflowId,
      startId: start.id,
      key: on.key,
    }),
  );
  const [shown, setShown] = useState(false);
  if (address.isPending) {
    return (
      <p className="text-xs text-foreground/70">
        {translate("library.editor.start.address.loading")}
      </p>
    );
  }
  if (address.isError) {
    return (
      <Alert variant="destructive">
        <AlertDescription className="flex flex-col gap-2">
          <div>{translate("library.editor.start.address.failed")}</div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => void address.refetch()}>
              {translate("library.editor.start.retry")}
            </Button>
          </div>
        </AlertDescription>
      </Alert>
    );
  }
  const data = address.data;
  const secret = shown ? data.signingSecret : "•".repeat(24);
  return (
    <div className="flex flex-col gap-3" data-testid="start-address">
      <p
        className={data.live
          ? "text-xs text-foreground/70"
          : "rounded-md border border-border bg-muted px-2 py-1.5 text-xs"}
        data-live={data.live ? "true" : "false"}
        data-testid="start-address-state"
      >
        {translate(
          data.live
            ? "library.editor.start.address.live"
            : "library.editor.start.address.notLive",
        )}
      </p>
      <CopyRow
        label={translate(
          on.kind === "form"
            ? "library.editor.start.address.form"
            : "library.editor.start.address.webhook",
        )}
        shown={on.kind === "form" ? data.formUrl : data.webhookUrl}
        value={on.kind === "form" ? data.formUrl : data.webhookUrl}
      />
      {on.kind === "form"
        ? (
          <Button asChild className="self-start" variant="outline">
            <a href={data.formUrl} rel="noreferrer" target="_blank">
              <ExternalLinkIcon aria-hidden="true" />
              {translate("library.editor.start.address.open")}
            </a>
          </Button>
        )
        : (
          <>
            <CopyRow
              extra={
                <Button
                  aria-pressed={shown}
                  onClick={() => setShown(!shown)}
                  size="sm"
                  variant="ghost"
                >
                  {translate(
                    shown
                      ? "library.editor.start.address.hide"
                      : "library.editor.start.address.show",
                  )}
                </Button>
              }
              label={translate("library.editor.start.address.secret")}
              shown={secret}
              value={data.signingSecret}
            />
            <p className="text-xs text-foreground/70">
              {translate("library.editor.start.address.secretHelp")}
            </p>
          </>
        )}
    </div>
  );
}

function CopyRow(
  { label, shown, value, extra }: {
    readonly label: string;
    readonly shown: string;
    readonly value: string;
    readonly extra?: ReactNode;
  },
) {
  const { translate } = useI18n();
  const id = useId();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await globalThis.navigator.clipboard.writeText(value);
    setCopied(true);
    globalThis.setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex items-center gap-1">
        <Input
          className="min-w-0 flex-1 font-mono text-xs"
          id={id}
          readOnly
          value={shown}
        />
        {extra}
        <Button
          aria-label={translate("library.editor.start.address.copy", {
            what: label,
          })}
          className="pointer-coarse:size-11"
          onClick={() => void copy()}
          size="icon"
          variant="outline"
        >
          {copied
            ? <CheckIcon aria-hidden="true" />
            : <CopyIcon aria-hidden="true" />}
        </Button>
      </div>
      {copied
        ? (
          <span className="text-xs text-foreground/70" role="status">
            {translate("library.editor.start.address.copied")}
          </span>
        )
        : null}
    </div>
  );
}
