import { useEffect, useId, useState } from "react";
import { FormField } from "@/components/form-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { focusAfterPaint } from "../../app/focus.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { OfflineRead, useOffline } from "../../shell/offline-read.tsx";
import { Notice } from "../task-conversation/Notice.tsx";
import {
  afterName,
  type ListStates,
  type NotifyChoice,
  unknownWho,
  whoIsKnown,
  whoName,
} from "./notify-copy.ts";
import {
  AFTER_HOURS,
  DEFAULT_AFTER_HOURS,
  NOTE_MAX,
  type NotifyFields,
  type NotifyNeed,
  type NotifyNext,
} from "./notify-step.ts";

export type NotifyPanelProps = Readonly<{
  stepId: string;
  fields: NotifyFields;
  onChange: ((fields: NotifyFields, typing?: string) => void) | undefined;
  choices: readonly NotifyChoice[];
  lists: ListStates;
  onRetry: () => void;
  remembered: NotifyNext | null;
  onRemember: (next: NotifyNext) => void;
  whoWarning: string | undefined;
  nextWarning: string | undefined;
  documents: readonly NotifyChoice[];
  fromProblem: string | undefined;
  nextProblem: string | undefined;
  focus: Readonly<{ field: "from" | "next"; request: number }> | null;
}>;

type Option = Readonly<{ value: string; label: string }>;

function SelectField(
  { id, label, value, options, onChange, disabled, error }: Readonly<{
    id: string;
    label: string;
    value: string;
    options: readonly Option[];
    onChange: (value: string) => void;
    disabled?: boolean;
    error?: string;
  }>,
) {
  return (
    <FormField error={error} htmlFor={id} label={label}>
      <NativeSelect
        aria-describedby={error ? `${id}-error` : undefined}
        aria-invalid={error ? true : undefined}
        className="w-full"
        disabled={disabled}
        id={id}
        onChange={(event) => onChange(event.currentTarget.value)}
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

function SwitchField(
  { id, label, checked, onChange, disabled }: Readonly<{
    id: string;
    label: string;
    checked: boolean;
    onChange: (checked: boolean) => void;
    disabled?: boolean;
  }>,
) {
  return (
    <div className="flex items-center gap-2">
      <Switch
        checked={checked}
        disabled={disabled}
        id={id}
        onCheckedChange={onChange}
      />
      <Label htmlFor={id}>{label}</Label>
    </div>
  );
}

function Caption({ children }: { readonly children: string }) {
  return <p className="text-xs text-muted-foreground">{children}</p>;
}

export function NotifyPanelBody(props: NotifyPanelProps) {
  return props.onChange === undefined
    ? <ReadOnlyNotify {...props} />
    : <EditableNotify {...props} onChange={props.onChange} />;
}

function EndNote({ escalates }: { readonly escalates: boolean }) {
  const { translate } = useI18n();
  return (
    <Notice role="note">
      <span className="flex flex-col gap-1">
        <span className="font-medium">
          {translate(
            escalates
              ? "library.editor.notify.expiry.stillTitle"
              : "library.editor.notify.expiry.title",
          )}
        </span>
        <span>{translate("library.editor.notify.expiry.body")}</span>
      </span>
    </Notice>
  );
}

function isStillBeingRead(
  who: string,
  choices: readonly NotifyChoice[],
  lists: ListStates,
): boolean {
  const list = who.startsWith("person:") ? lists.people : lists.groups;
  return who !== "" && list === "loading" && !whoIsKnown(who, choices, lists);
}

function ReadOnlyNotify(
  { fields, choices, lists, documents }: NotifyPanelProps,
) {
  const { translate } = useI18n();
  const offline = useOffline();
  const whoUnread = offline && isStillBeingRead(fields.who, choices, lists);
  const nextUnread = offline && fields.next !== null &&
    isStillBeingRead(fields.next.who, choices, lists);
  return (
    <div className="flex flex-col gap-2 text-sm">
      {whoUnread || nextUnread ? <OfflineRead /> : null}
      {whoUnread ? null : (
        <p>
          {translate("library.editor.notify.read.who", {
            who: whoName(fields.who, choices, lists, translate),
          })}
        </p>
      )}
      <p>
        {translate(`library.editor.notify.need.${fields.need}`)}
      </p>
      {fields.need === "review"
        ? (
          <p>
            {translate("library.editor.notify.read.from", {
              step: documents.find((one) => one.value === fields.from)?.label ??
                fields.from,
            })}
          </p>
        )
        : null}
      {fields.note === "" ? null : (
        <p>
          {translate("library.editor.notify.read.note", {
            note: fields.note,
          })}
        </p>
      )}
      <p>
        {translate(
          fields.wait
            ? "library.editor.notify.wait.on"
            : "library.editor.notify.wait.off",
        )}
      </p>
      {fields.next === null || nextUnread ? null : (
        <p>
          {translate("library.editor.notify.read.next", {
            time: afterName(fields.next.after, translate),
            who: whoName(fields.next.who, choices, lists, translate),
          })}
        </p>
      )}
      {fields.wait ? <EndNote escalates={fields.next !== null} /> : null}
    </div>
  );
}

function EditableNotify(
  props: NotifyPanelProps & {
    readonly onChange: (fields: NotifyFields, typing?: string) => void;
  },
) {
  const { fields, onChange, choices, focus } = props;
  const { translate } = useI18n();
  const offline = useOffline();
  const base = useId();
  const fromId = `${base}-from`;
  const nextId = `${base}-next`;
  const [note, setNote] = useState(fields.note);
  const [seenNote, setSeenNote] = useState(fields.note);
  if (seenNote !== fields.note) {
    setSeenNote(fields.note);
    setNote(fields.note);
  }
  useEffect(() => {
    if (focus === null) return;
    focusAfterPaint(() =>
      globalThis.document.getElementById(
        focus.field === "from" ? fromId : nextId,
      )
    );
  }, [focus, fromId, nextId]);
  const options = (value: string) =>
    [
      ...choices.filter((choice) => !choice.gone || choice.value === value),
      ...(value === "" || choices.some((choice) => choice.value === value)
        ? []
        : [{
          value,
          label: unknownWho(value, props.lists, translate, "alone"),
        }]),
    ].map((choice) => ({ value: choice.value, label: choice.label }));
  const { onRemember } = props;
  const next = fields.next;
  useEffect(() => {
    if (next !== null) onRemember(next);
  }, [next, onRemember]);
  const setNext = (changed: NotifyNext) =>
    onChange({ ...fields, next: changed });
  const loading = props.lists.people === "loading" ||
    props.lists.groups === "loading";
  const failed = props.lists.people === "failed" ||
    props.lists.groups === "failed";
  return (
    <div className="flex flex-col gap-4" data-testid="notify-fields">
      <div className="flex flex-col gap-2">
        {offline && isStillBeingRead(fields.who, choices, props.lists)
          ? null
          : (
            <SelectField
              disabled={loading}
              id={`${base}-who`}
              label={translate("library.editor.notify.who.label")}
              onChange={(who) => onChange({ ...fields, who })}
              options={options(fields.who)}
              value={fields.who}
            />
          )}
        {offline && loading ? <OfflineRead /> : null}
        <Caption>{translate("library.editor.notify.who.help")}</Caption>
        {props.whoWarning === undefined
          ? null
          : <Notice tone="warning">{props.whoWarning}</Notice>}
        {failed
          ? (
            <Notice
              tone="error"
              action={
                <Button onClick={props.onRetry} size="sm" variant="outline">
                  {translate("library.editor.ask.retry")}
                </Button>
              }
            >
              {translate("library.editor.notify.who.failed")}
            </Notice>
          )
          : null}
      </div>
      <SelectField
        id={`${base}-need`}
        label={translate("library.editor.notify.need.label")}
        onChange={(value) => {
          const need = value as NotifyNeed;
          onChange({
            ...fields,
            need,
            wait: need === "review" && fields.wait,
            next: need === "review" ? fields.next : null,
          });
        }}
        options={[
          {
            value: "fyi",
            label: translate("library.editor.notify.need.fyi"),
          },
          {
            value: "review",
            label: translate("library.editor.notify.need.review"),
          },
        ]}
        value={fields.need}
      />
      {fields.need === "review"
        ? (
          <div className="flex flex-col gap-2">
            <SelectField
              error={props.fromProblem}
              id={fromId}
              label={translate("library.editor.notify.from.label")}
              onChange={(from) => onChange({ ...fields, from })}
              options={[
                {
                  value: "",
                  label: translate(
                    props.documents.length === 0
                      ? "library.editor.notify.from.none"
                      : "library.editor.notify.from.choose",
                  ),
                },
                ...props.documents,
              ]}
              value={props.documents.some((one) => one.value === fields.from)
                ? fields.from
                : ""}
            />
            <Caption>{translate("library.editor.notify.from.help")}</Caption>
          </div>
        )
        : null}
      <FormField
        hint={translate("library.editor.notify.note.help")}
        htmlFor={`${base}-note`}
        label={translate("library.editor.notify.note.label")}
      >
        <Input
          aria-describedby={`${base}-note-hint`}
          autoComplete="off"
          id={`${base}-note`}
          name="note"
          onChange={(event) => {
            const typed = event.currentTarget.value.slice(0, NOTE_MAX);
            setNote(typed);
            onChange({ ...fields, note: typed }, "note");
          }}
          type="text"
          value={note}
        />
      </FormField>
      <div className="flex flex-col gap-2">
        <SwitchField
          checked={fields.wait}
          disabled={fields.need !== "review"}
          id={`${base}-wait`}
          label={translate("library.editor.notify.wait.label")}
          onChange={(wait) =>
            onChange({ ...fields, wait, next: wait ? fields.next : null })}
        />
        <Caption>
          {translate(
            fields.need !== "review"
              ? "library.editor.notify.wait.unavailable"
              : fields.wait
              ? "library.editor.notify.wait.on"
              : "library.editor.notify.wait.off",
          )}
        </Caption>
      </div>
      {fields.wait
        ? (
          <div className="flex flex-col gap-2">
            <SwitchField
              checked={next !== null}
              id={`${base}-escalate`}
              label={translate("library.editor.notify.next.label")}
              onChange={(on) =>
                onChange({
                  ...fields,
                  next: on
                    ? props.remembered ??
                      { after: DEFAULT_AFTER_HOURS, who: "" }
                    : null,
                })}
            />
            <Caption>{translate("library.editor.notify.next.help")}</Caption>
            {next === null ? null : (
              <div className="flex flex-col gap-2">
                <SelectField
                  id={`${base}-after`}
                  label={translate("library.editor.notify.next.after")}
                  onChange={(value) =>
                    setNext({ ...next, after: Number(value) })}
                  options={(AFTER_HOURS.includes(next.after)
                    ? AFTER_HOURS
                    : [...AFTER_HOURS, next.after]).map((hours) => ({
                      value: String(hours),
                      label: afterName(hours, translate),
                    }))}
                  value={String(next.after)}
                />
                {offline && isStillBeingRead(next.who, choices, props.lists)
                  ? <OfflineRead />
                  : (
                    <SelectField
                      error={props.nextProblem}
                      id={nextId}
                      label={translate("library.editor.notify.next.who")}
                      onChange={(who) => setNext({ ...next, who })}
                      options={[
                        {
                          value: "",
                          label: translate("library.editor.notify.next.choose"),
                        },
                        ...options(next.who),
                      ]}
                      value={next.who}
                    />
                  )}
                {props.nextWarning === undefined
                  ? null
                  : <Notice tone="warning">{props.nextWarning}</Notice>}
              </div>
            )}
            <EndNote escalates={next !== null} />
          </div>
        )
        : null}
    </div>
  );
}
