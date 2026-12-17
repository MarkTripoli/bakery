import { useEffect, useId, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { fieldDescription, FormField } from "@/components/form-field";
import { ArtifactNotice } from "../ArtifactPublish.tsx";
import { focusAfterPaint } from "../../app/focus.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  LoadingArea,
  OfflineRead,
  useOffline,
} from "../../shell/offline-read.tsx";
import {
  APPROVAL_LABEL_MAX,
  APPROVAL_MAX_PEOPLE,
  APPROVAL_PROMPT_MAX,
  type ApprovalFields,
  type ApprovalPerson,
} from "./approval-step.ts";

export type ApprovalFocus = {
  readonly field: "prompt" | "audience";
  readonly request: number;
};

export type ApprovalPanelProps = {
  readonly stepId: string;
  readonly fields: ApprovalFields;
  readonly onChange:
    | ((fields: ApprovalFields, typing?: string) => void)
    | undefined;
  readonly people: {
    readonly state: "loading" | "failed" | "ready";
    readonly list: readonly ApprovalPerson[];
    readonly onRetry: () => void;
  };
  readonly promptProblem: string | undefined;
  readonly audienceProblems: readonly string[];
  readonly focus: ApprovalFocus | null;
};

type TextField = "prompt" | "approveLabel" | "rejectLabel";

export function ApprovalPanelBody(props: ApprovalPanelProps) {
  return props.onChange === undefined
    ? <ReadOnlyApproval {...props} />
    : <EditableApproval {...props} onChange={props.onChange} />;
}

function useApprovalCopy() {
  const { translate } = useI18n();
  return (key: string, values?: Record<string, string | number>) =>
    translate(`library.editor.ask.${key}` as never, values as never);
}

function personName(
  people: ApprovalPanelProps["people"],
  id: string,
  copy: ReturnType<typeof useApprovalCopy>,
): string {
  return people.list.find((one) => one.principalId === id)?.displayName ??
    copy("unknownPerson");
}

function ExpiryNote() {
  const copy = useApprovalCopy();
  return (
    <ArtifactNotice tone="information">
      <div className="flex flex-col gap-1">
        <p className="text-sm font-medium text-foreground">
          {copy("expiryTitle")}
        </p>
        <p className="text-sm">{copy("expiryBody")}</p>
      </div>
    </ArtifactNotice>
  );
}

function ReadOnlyApproval({ fields, people }: ApprovalPanelProps) {
  const copy = useApprovalCopy();
  const asked = fields.audience.length === 0
    ? copy("owner")
    : fields.audience.map((id) => personName(people, id, copy)).join(", ");
  const namesUnread = people.state === "loading" &&
    fields.audience.some((id) =>
      people.list.every((one) => one.principalId !== id)
    );
  return (
    <div className="flex flex-col gap-2">
      {namesUnread
        ? (
          <LoadingArea>
            <p className="text-sm">{copy("loading")}</p>
          </LoadingArea>
        )
        : <p className="text-sm">{copy("readAsks", { who: asked })}</p>}
      <p className="text-sm">{copy("readWhat", { prompt: fields.prompt })}</p>
      <p className="text-sm">
        {copy(fields.allowRequestChanges ? "readThree" : "readTwo")}
      </p>
      {fields.approveLabel === "" && fields.rejectLabel === ""
        ? null
        : (
          <p className="text-sm">
            {copy("readButtons", {
              approve: fields.approveLabel || copy("approvePlaceholder"),
              reject: fields.rejectLabel || copy("rejectPlaceholder"),
            })}
          </p>
        )}
      <ExpiryNote />
    </div>
  );
}

function EditableApproval(
  props: ApprovalPanelProps & {
    readonly onChange: (fields: ApprovalFields, typing?: string) => void;
  },
) {
  const { fields, onChange, people, focus } = props;
  const copy = useApprovalCopy();
  const offline = useOffline();
  const base = useId();
  const promptId = `${base}-prompt`;
  const audienceId = `${base}-audience`;
  const [draft, setDraft] = useState(fields);
  const [seen, setSeen] = useState(fields);
  if (seen !== fields) {
    setSeen(fields);
    setDraft(fields);
  }
  useEffect(() => {
    if (focus === null) return;
    focusAfterPaint(() =>
      globalThis.document.getElementById(
        focus.field === "prompt" ? promptId : audienceId,
      )
    );
  }, [focus, promptId, audienceId]);
  const type = (field: TextField, value: string, max: number) => {
    const next = value.slice(0, max);
    setDraft((held) => ({ ...held, [field]: next }));
    onChange({ ...fields, [field]: next }, field);
  };
  const promptError = draft.prompt.trim() === ""
    ? props.promptProblem
    : undefined;
  const free = people.list.filter((one) =>
    one.active && !fields.audience.includes(one.principalId)
  );
  const label = (field: "approveLabel" | "rejectLabel", name: string) => (
    <FormField
      htmlFor={`${base}-${field}`}
      label={copy(`${name}Label`)}
    >
      <Input
        autoComplete="off"
        className="pointer-coarse:h-11"
        id={`${base}-${field}`}
        name={field}
        onChange={(event) =>
          type(field, event.currentTarget.value, APPROVAL_LABEL_MAX)}
        placeholder={copy(`${name}Placeholder`)}
        type="text"
        value={draft[field]}
      />
    </FormField>
  );
  return (
    <div className="flex flex-col gap-4" data-testid="approval-fields">
      <div className="flex flex-col gap-1">
        {offline && people.state === "loading" ? <OfflineRead /> : (
          <Combobox
            disabled={people.state !== "ready" ||
              fields.audience.length >= APPROVAL_MAX_PEOPLE}
            error={props.audienceProblems.length === 0
              ? undefined
              : props.audienceProblems.join(" ")}
            id={audienceId}
            label={copy("who")}
            onChange={(event) => {
              const id = event.currentTarget.value;
              if (id === "") return;
              onChange({ ...fields, audience: [...fields.audience, id] });
            }}
            options={[
              {
                value: "",
                label: copy(
                  people.state === "loading"
                    ? "loading"
                    : free.length === 0
                    ? "nobodyLeft"
                    : "add",
                ),
              },
              ...free.map((one) => ({
                value: one.principalId,
                label: one.displayName,
              })),
            ]}
            value=""
          />
        )}
        {people.state === "failed"
          ? (
            <ArtifactNotice
              tone="error"
              action={
                <Button
                  className="pointer-coarse:h-11"
                  onClick={people.onRetry}
                  variant="secondary"
                >
                  {copy("retry")}
                </Button>
              }
            >
              {copy("failed")}
            </ArtifactNotice>
          )
          : null}
        <div
          className="flex flex-wrap items-center gap-2"
          data-testid="approval-people"
        >
          {fields.audience.length === 0
            ? <Badge variant="secondary">{copy("ownerChip")}</Badge>
            : fields.audience.map((id) => {
              const name = personName(people, id, copy);
              return (
                <div
                  className="flex flex-wrap items-center gap-2"
                  data-controls="person"
                  key={id}
                >
                  <Badge title={name} variant="secondary">{name}</Badge>
                  <Button
                    aria-label={copy("removeNamed", { name })}
                    className="pointer-coarse:h-11"
                    size="sm"
                    onClick={() => {
                      onChange({
                        ...fields,
                        audience: fields.audience.filter((one) => one !== id),
                      });
                      focusAfterPaint(() =>
                        globalThis.document.getElementById(audienceId)
                      );
                    }}
                    variant="ghost"
                  >
                    {copy("remove")}
                  </Button>
                </div>
              );
            })}
        </div>
        <p className="text-xs text-muted-foreground">{copy("whoHelp")}</p>
      </div>
      <FormField
        error={promptError}
        hint={copy("promptHelp")}
        htmlFor={promptId}
        label={copy("prompt")}
        required
      >
        <Textarea
          aria-describedby={fieldDescription(
            promptId,
            promptError,
            copy("promptHelp"),
          )}
          aria-invalid={promptError === undefined ? undefined : true}
          id={promptId}
          maxLength={APPROVAL_PROMPT_MAX}
          onChange={(event) =>
            type("prompt", event.target.value, APPROVAL_PROMPT_MAX)}
          required
          rows={4}
          value={draft.prompt}
        />
      </FormField>
      <div className="flex flex-col gap-1">
        <p className="text-sm font-medium">{copy("theyCan")}</p>
        <p className="text-sm">{copy("theyCanLine")}</p>
        <div className="flex items-center gap-2">
          <Checkbox
            checked={fields.allowRequestChanges}
            id={`${base}-request-changes`}
            onCheckedChange={(checked) =>
              onChange({
                ...fields,
                allowRequestChanges: checked === true,
              })}
          />
          <Label
            className="font-normal pointer-coarse:min-h-11"
            htmlFor={`${base}-request-changes`}
          >
            {copy("requestChanges")}
          </Label>
        </div>
        <p className="text-xs text-muted-foreground">
          {copy("requestChangesHelp")}
        </p>
      </div>
      <div className="flex flex-col gap-1">
        <p className="text-sm font-medium">{copy("buttons")}</p>
        {label("approveLabel", "approve")}
        {label("rejectLabel", "reject")}
        <p className="text-xs text-muted-foreground">{copy("buttonsHelp")}</p>
      </div>
      <ExpiryNote />
    </div>
  );
}
