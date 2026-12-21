import { useEffect, useId, useState } from "react";
import { FormField, fieldDescription } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { focusAfterPaint } from "../../app/focus.ts";
import { RouterLink } from "../../app/router-link.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { Notice } from "../task-conversation/Notice.tsx";
import {
  ACTION_METHODS,
  ACTION_TIMEOUT_DEFAULT_SECONDS,
  ACTION_TIMEOUT_MAX_SECONDS,
  type ActionField,
  type ActionFields,
  DOCUMENT_WRITE_ACTION,
  HTTP_REQUEST_ACTION,
} from "./action-step.ts";

export type MessageChannel = Readonly<{
  value: string;
  channel: string;
  name: string;
  workspace: string;
}>;

export type MessageChannels =
  | Readonly<{ state: "loading" }>
  | Readonly<{ state: "failed"; onRetry: () => void }>
  | Readonly<
    { state: "ready"; connected: boolean; channels: readonly MessageChannel[] }
  >;

export type ActionPanelProps = Readonly<{
  stepId: string;
  uses: string;
  fields: ActionFields;
  summary: string;
  onChange: ((fields: ActionFields, typing?: string) => void) | undefined;
  problems: Readonly<Partial<Record<ActionField, string>>>;
  focus: Readonly<{ field: ActionField; request: number }> | null;
  channels: MessageChannels;
}>;

export function ActionPanelBody(props: ActionPanelProps) {
  return props.onChange === undefined
    ? <ReadOnlyAction {...props} />
    : <EditableAction {...props} onChange={props.onChange} />;
}

function About(
  { stepId, uses }: { readonly stepId: string; readonly uses: string },
) {
  const { translate } = useI18n();
  return (
    <p className="text-xs text-foreground/70">
      {translate("library.editor.action.about", { id: stepId, action: uses })}
    </p>
  );
}

function ReadOnlyAction({ stepId, summary, uses }: ActionPanelProps) {
  return (
    <div className="flex flex-col gap-2 text-sm" data-testid="action-fields">
      <p data-action-summary="true">{summary}</p>
      <About stepId={stepId} uses={uses} />
    </div>
  );
}

function EditableAction(
  props: ActionPanelProps & {
    readonly onChange: (fields: ActionFields, typing?: string) => void;
  },
) {
  const { fields, focus, onChange, stepId, uses } = props;
  const base = useId();
  const [draft, setDraft] = useState(fields);
  const [seen, setSeen] = useState(fields);
  if (seen !== fields) {
    setSeen(fields);
    setDraft(fields);
  }
  const focusId = focus === null ? null : `${base}-${focus.field}`;
  useEffect(() => {
    if (focusId === null) return;
    focusAfterPaint(() => globalThis.document.getElementById(focusId));
  }, [focusId, focus?.request]);
  const type = (field: ActionField, value: string) => {
    setDraft((held) => ({ ...held, [field]: value }));
    onChange({ ...fields, [field]: value }, field);
  };
  const pick = (patch: ActionFields) => onChange({ ...fields, ...patch });
  const shared = { ...props, base, draft, type, pick };
  return (
    <div className="flex flex-col gap-4" data-testid="action-fields">
      {uses === HTTP_REQUEST_ACTION
        ? <HttpFields {...shared} />
        : uses === DOCUMENT_WRITE_ACTION
        ? <DocumentFields {...shared} />
        : <MessageFields {...shared} />}
      <About stepId={stepId} uses={uses} />
    </div>
  );
}

type FieldsProps = ActionPanelProps & {
  readonly base: string;
  readonly draft: ActionFields;
  readonly type: (field: ActionField, value: string) => void;
  readonly pick: (patch: ActionFields) => void;
};

function TextField(
  { area = false, base, draft, field, hint, label, problems, type }:
    & FieldsProps
    & {
      readonly field: ActionField;
      readonly label: string;
      readonly hint?: string;
      readonly area?: boolean;
    },
) {
  const id = `${base}-${field}`;
  const error = problems[field];
  const shared = {
    "aria-describedby": fieldDescription(id, error, hint),
    "aria-invalid": error === undefined ? undefined : true,
    id,
    value: draft[field] ?? "",
  };
  return (
    <FormField error={error} hint={hint} htmlFor={id} label={label} required>
      {area
        ? (
          <Textarea
            {...shared}
            onChange={(event) => type(field, event.target.value)}
            rows={6}
          />
        )
        : (
          <Input
            {...shared}
            autoComplete="off"
            onChange={(event) => type(field, event.currentTarget.value)}
            type="text"
          />
        )}
    </FormField>
  );
}

function SelectField(
  { base, field, label, options, problems, value, onPick }: FieldsProps & {
    readonly field: ActionField;
    readonly label: string;
    readonly value: string;
    readonly options: readonly Readonly<{ value: string; label: string }>[];
    readonly onPick: (value: string) => void;
  },
) {
  const id = `${base}-${field}`;
  const error = problems[field];
  return (
    <FormField error={error} htmlFor={id} label={label} required>
      <NativeSelect
        aria-describedby={error === undefined ? undefined : `${id}-error`}
        aria-invalid={error === undefined ? undefined : true}
        className="w-full"
        id={id}
        onChange={(event) => onPick(event.currentTarget.value)}
        value={value}
      >
        {options.map((option) => (
          <NativeSelectOption key={option.value} value={option.value}>
            {option.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </FormField>
  );
}

function HttpFields(props: FieldsProps) {
  const { translate } = useI18n();
  const method = props.fields.method ?? "GET";
  const sendsBody = method !== "GET" && method !== "HEAD";
  return (
    <>
      <SelectField
        {...props}
        field="method"
        label={translate("library.editor.action.method")}
        onPick={(value) => props.pick({ method: value })}
        options={ACTION_METHODS.map((one) => ({ value: one, label: one }))}
        value={method}
      />
      <TextField
        {...props}
        field="url"
        hint={translate("library.editor.action.urlHelp")}
        label={translate("library.editor.action.url")}
      />
      {sendsBody
        ? (
          <TextField
            {...props}
            area
            field="body"
            hint={translate("library.editor.action.bodyHelp")}
            label={translate("library.editor.action.body")}
          />
        )
        : null}
      <TextField
        {...props}
        field="timeout"
        hint={translate("library.editor.action.timeoutHelp", {
          max: ACTION_TIMEOUT_MAX_SECONDS,
          default: ACTION_TIMEOUT_DEFAULT_SECONDS,
        })}
        label={translate("library.editor.action.timeout")}
      />
    </>
  );
}

function DocumentFields(props: FieldsProps) {
  const { translate } = useI18n();
  return (
    <>
      <TextField
        {...props}
        field="title"
        label={translate("library.editor.action.title")}
      />
      <SelectField
        {...props}
        field="format"
        label={translate("library.editor.action.format")}
        onPick={(value) => props.pick({ format: value })}
        options={[
          {
            value: "markdown",
            label: translate("library.editor.action.formatMarkdown"),
          },
          {
            value: "text",
            label: translate("library.editor.action.formatText"),
          },
        ]}
        value={props.fields.format ?? "markdown"}
      />
      <TextField
        {...props}
        area
        field="content"
        label={translate("library.editor.action.content")}
      />
    </>
  );
}

function MessageFields(props: FieldsProps) {
  const { translate } = useI18n();
  const { channels, fields } = props;
  const chosen = fields.connection ?? "";
  return (
    <>
      {channels.state === "loading"
        ? (
          <p className="text-sm text-foreground/70">
            {translate("library.editor.action.loading")}
          </p>
        )
        : channels.state === "failed"
        ? (
          <Notice
            action={
              <Button
                onClick={channels.onRetry}
                size="sm"
                type="button"
                variant="outline"
              >
                {translate("library.editor.action.retry")}
              </Button>
            }
            tone="error"
          >
            {translate("library.editor.action.loadFailed")}
          </Notice>
        )
        : channels.channels.length === 0
        ? (
          <Notice
            action={
              <RouterLink to="/settings/organization/integrations">
                {translate("library.editor.action.openIntegrations")}
              </RouterLink>
            }
          >
            {translate(
              channels.connected
                ? "library.editor.action.noChannels"
                : "library.editor.action.noConnection",
            )}
          </Notice>
        )
        : (
          <SelectField
            {...props}
            field="connection"
            label={translate("library.editor.action.channel")}
            onPick={(value) => {
              const found = channels.channels.find((one) =>
                one.value === value
              );
              props.pick(
                found === undefined
                  ? { connection: "", channel: "" }
                  : { connection: found.value, channel: found.channel },
              );
            }}
            options={[
              ...(channels.channels.some((one) => one.value === chosen)
                ? []
                : [{
                  value: chosen,
                  label: translate("library.editor.action.channelChoose"),
                }]),
              ...channels.channels.map((one) => ({
                value: one.value,
                label: translate("library.editor.action.channelIn", {
                  name: one.name,
                  workspace: one.workspace,
                }),
              })),
            ]}
            value={chosen}
          />
        )}
      <TextField
        {...props}
        area
        field="text"
        label={translate("library.editor.action.text")}
      />
    </>
  );
}
