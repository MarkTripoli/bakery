import { useEffect, useId, useState } from "react";
import type { ReactNode } from "react";
import { Button } from "../atoms/Button.tsx";
import { Radio } from "../atoms/Radio.tsx";
import { Skeleton } from "../atoms/Skeleton.tsx";
import { Stack } from "../atoms/Stack.tsx";
import { EmptyState } from "../molecules/EmptyState.tsx";
import { ErrorState } from "../molecules/ErrorState.tsx";
import { InlineNotice } from "../molecules/InlineNotice.tsx";
import { Panel } from "../molecules/Panel.tsx";
import { PanelHead } from "../molecules/PanelHead.tsx";
import { PageHeader } from "../organisms/PageHeader.tsx";
import "./installation-settings.css";

export type InstallationPolicyChoice = {
  readonly value: string;
  readonly label: string;
  readonly description: string;
  readonly disabled?: boolean;
  readonly disabledHint?: string;
};

export type InstallationPolicyGroup = {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly value: string;
  readonly choices: readonly InstallationPolicyChoice[];
  readonly onChange: (value: string) => void;
};

export type InstallationSettingsFormProps = {
  readonly title: string;
  readonly description: string;
  readonly groups: readonly InstallationPolicyGroup[];
  readonly state:
    | "default"
    | "loading"
    | "saving"
    | "error"
    | "conflict"
    | "forbidden";
  readonly notice?: ReactNode;
  readonly noticeTitle?: string;
  readonly noticeAction?: ReactNode;
  readonly keepEditingLabel?: string;
  readonly retryLabel?: string;
  readonly changedLabel: string;
  readonly saveLabel: string;
  readonly discardLabel: string;
  readonly dirty: boolean;
  readonly onSave: () => void;
  readonly onDiscard: () => void;
};

export function InstallationSettingsForm({
  title,
  description,
  groups,
  state,
  notice,
  noticeTitle,
  noticeAction,
  keepEditingLabel,
  retryLabel,
  changedLabel,
  saveLabel,
  discardLabel,
  dirty,
  onSave,
  onDiscard,
}: InstallationSettingsFormProps) {
  const instanceId = useId();
  const [editingFailure, setEditingFailure] = useState(false);
  useEffect(() => setEditingFailure(false), [state]);
  const busy = state === "saving" || state === "loading";
  const blocked = busy || state === "forbidden";
  const hasForm = groups.length > 0 && state !== "forbidden";
  const conflict = state === "conflict" && !editingFailure;
  const saveFailed = state === "error" && groups.length > 0;
  return (
    <div
      aria-busy={busy || undefined}
      className="ui-installation-settings"
      data-state={state}
      data-ui-component="installationSettingsForm"
      data-variant="policy"
    >
      <PageHeader
        description={description}
        flush
        title={title}
        variant="list"
      />
      {state === "loading"
        ? (
          <Panel>
            <div
              aria-label={typeof notice === "string" ? notice : undefined}
              className="ui-installation-settings__loading"
              role="status"
            >
              <Skeleton shape="row" />
              <Skeleton shape="row" />
              <Skeleton shape="row" />
            </div>
          </Panel>
        )
        : null}
      {state === "forbidden"
        ? (
          <EmptyState
            description={notice}
            layout="centered"
            title={noticeTitle ?? title}
            variant="filtered"
          />
        )
        : null}
      {state === "error" && groups.length === 0
        ? (
          <ErrorState
            action={noticeAction}
            description={notice}
            title={noticeTitle ?? title}
          />
        )
        : null}
      {hasForm
        ? (
          <form
            className="ui-installation-settings__form"
            onSubmit={(event) => {
              event.preventDefault();
              if (!blocked && dirty && state !== "conflict") onSave();
            }}
          >
            {groups.map((group) => {
              const descriptionId = `${instanceId}-${group.id}-description`;
              return (
                <Panel
                  data-policy-group={group.id}
                  data-policy-value={group.value}
                  key={group.id}
                >
                  <fieldset
                    className="ui-installation-settings__group"
                    disabled={blocked}
                  >
                    <legend className="ui-installation-settings__legend">
                      {group.title}
                    </legend>
                    <div aria-hidden="true">
                      <PanelHead title={group.title} />
                    </div>
                    <p
                      className="ui-installation-settings__lead"
                      id={descriptionId}
                    >
                      {group.description}
                    </p>
                    <div className="ui-installation-settings__choices">
                      {group.choices.map((choice) => (
                        <Radio
                          aria-describedby={descriptionId}
                          checked={group.value === choice.value}
                          disabled={blocked || choice.disabled}
                          key={choice.value}
                          name={`${instanceId}-${group.id}`}
                          onChange={() => group.onChange(choice.value)}
                          title={choice.disabledHint}
                          value={choice.value}
                        >
                          <span
                            aria-hidden="true"
                            className="ui-installation-settings__radio-glyph"
                          />
                          <span className="ui-installation-settings__choice-copy">
                            <strong>{choice.label}</strong>
                            <span>
                              {choice.disabled
                                ? choice.disabledHint ?? choice.description
                                : choice.description}
                            </span>
                          </span>
                        </Radio>
                      ))}
                    </div>
                  </fieldset>
                </Panel>
              );
            })}
            {conflict
              ? (
                <InlineNotice
                  action={
                    <div className="ui-installation-settings__actions">
                      {noticeAction}
                      <Button
                        onClick={() => setEditingFailure(true)}
                        variant="secondary"
                      >
                        {keepEditingLabel ?? discardLabel}
                      </Button>
                    </div>
                  }
                  actionLayout="below"
                  role="alert"
                  tone="warning"
                >
                  <Stack gap="tight">
                    <strong>{noticeTitle}</strong>
                    <span>{notice}</span>
                  </Stack>
                </InlineNotice>
              )
              : null}
            {state === "conflict" && editingFailure
              ? (
                <InlineNotice
                  action={noticeAction}
                  actionLayout="below"
                  tone="warning"
                >
                  {notice}
                </InlineNotice>
              )
              : null}
            {saveFailed
              ? (
                <InlineNotice
                  action={
                    <Button onClick={onSave} variant="secondary">
                      {retryLabel ?? saveLabel}
                    </Button>
                  }
                  actionLayout="below"
                  role="alert"
                  tone="error"
                >
                  <Stack gap="tight">
                    <strong>{noticeTitle}</strong>
                    <span>{notice}</span>
                  </Stack>
                </InlineNotice>
              )
              : null}
            {state === "default" && notice
              ? <InlineNotice tone="success">{notice}</InlineNotice>
              : null}
            <div className="ui-installation-settings__footer">
              <span>{changedLabel}</span>
              <div className="ui-installation-settings__actions">
                <Button
                  disabled={blocked || !dirty}
                  onClick={onDiscard}
                  variant="secondary"
                >
                  {discardLabel}
                </Button>
                <Button
                  disabled={blocked || !dirty || state === "conflict"}
                  loading={state === "saving"}
                  type="submit"
                  variant="primary"
                >
                  {saveLabel}
                </Button>
              </div>
            </div>
          </form>
        )
        : null}
    </div>
  );
}
