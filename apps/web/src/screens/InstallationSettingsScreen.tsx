import { useEffect, useId, useState } from "react";
import {
  type InstallationSettingsUpdate,
  InstallationSettingsUpdateSchema,
} from "@bakery/contracts/installation-settings";
import { Notice, PageFrame, PageTitle, Panel } from "@/components/page-layout";
import { Button } from "@/components/ui/button";
import { LoadFailedAction, LoadFailedState } from "@/components/load-failed";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { OfflineRead, useOffline } from "../shell/offline-read.tsx";
import { BusyButton } from "./settings-kit/busy-button.tsx";
import { RadioGroup } from "@/components/ui/radio-group";
import { RadioChoice } from "./settings-kit/choices.tsx";
import { SettingsEmpty } from "./settings-kit/settings-empty.tsx";
import { SkeletonRows } from "./settings-kit/skeleton-rows.tsx";

export type InstallationSettingsState =
  | "default"
  | "loading"
  | "saving"
  | "error"
  | "conflict"
  | "forbidden";

export type InstallationSettingsScreenProps = {
  readonly draft: InstallationSettingsUpdate | null;
  readonly state: InstallationSettingsState;
  readonly saved: boolean;
  readonly dirty: boolean;
  readonly changedLabel: string;
  readonly onChange: (draft: InstallationSettingsUpdate) => void;
  readonly onSave: () => void;
  readonly onDiscard: () => void;
  readonly onReload: () => void;
};

type PolicyChoice = {
  readonly value: string;
  readonly label: string;
  readonly description: string;
  readonly disabled?: boolean;
  readonly disabledHint?: string;
};

type PolicyGroup = {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly value: string;
  readonly choices: readonly PolicyChoice[];
  readonly onChange: (value: string) => void;
};

export function InstallationSettingsScreen(
  {
    draft,
    state,
    saved,
    dirty,
    changedLabel,
    onChange,
    onSave,
    onDiscard,
    onReload,
  }: InstallationSettingsScreenProps,
) {
  const { translate } = useI18n();
  const offline = useOffline();
  const instanceId = useId();
  const [editingFailure, setEditingFailure] = useState(false);
  useEffect(() => setEditingFailure(false), [state]);
  const update = (patch: Partial<InstallationSettingsUpdate>) => {
    if (!draft) return;
    const parsed = InstallationSettingsUpdateSchema.safeParse({
      ...draft,
      ...patch,
    });
    if (parsed.success) onChange(parsed.data);
  };
  const title = translate("settings.installation.title");
  const description = translate("settings.installation.description");
  const notice = state === "conflict"
    ? translate("settings.installation.conflict")
    : state === "forbidden"
    ? translate("settings.installation.forbidden")
    : state === "error"
    ? translate(
      draft ? "settings.installation.error" : "settings.installation.loadError",
    )
    : state === "loading"
    ? translate("settings.installation.loading")
    : saved
    ? translate("settings.installation.saved")
    : undefined;
  if (offline && state === "loading") {
    return (
      <PageFrame data-testid="installation-settings">
        <PageTitle subtitle={description} title={title} />
        <OfflineRead page />
      </PageFrame>
    );
  }
  const groups: readonly PolicyGroup[] = draft
    ? [{
      id: "registration",
      title: translate("settings.installation.registration"),
      description: translate(
        "settings.installation.registration.description",
      ),
      value: draft.registrationMode,
      onChange: (registrationMode) =>
        update({
          registrationMode: registrationMode === "closed"
            ? "closed"
            : "invitation",
        }),
      choices: [
        {
          value: "invitation",
          label: translate("settings.installation.invitation"),
          description: translate(
            "settings.installation.invitation.description",
          ),
        },
        {
          value: "open",
          label: translate("settings.installation.open"),
          description: translate("settings.installation.open.description"),
          disabled: true,
          disabledHint: translate("settings.installation.open.unavailable"),
        },
        {
          value: "closed",
          label: translate("settings.installation.closed"),
          description: translate(
            "settings.installation.closed.description",
          ),
        },
      ],
    }, {
      id: "organizations",
      title: translate("settings.installation.organizations"),
      description: translate(
        "settings.installation.organizations.description",
      ),
      value: draft.organizationCreationPolicy,
      onChange: (organizationCreationPolicy) =>
        update({
          organizationCreationPolicy: organizationCreationPolicy === "any_user"
            ? "any_user"
            : "installation_admins",
        }),
      choices: [
        {
          value: "any_user",
          label: translate("settings.installation.anyUser"),
          description: translate("settings.installation.anyUser.description"),
        },
        {
          value: "installation_admins",
          label: translate("settings.installation.administrators"),
          description: translate(
            "settings.installation.administrators.description",
          ),
        },
      ],
    }]
    : [];
  const noticeTitle = translate(
    state === "conflict"
      ? "settings.installation.conflictTitle"
      : state === "forbidden"
      ? "settings.installation.forbiddenTitle"
      : draft
      ? "settings.installation.errorTitle"
      : "settings.installation.loadErrorTitle",
  );
  const reloadLabel = translate(
    state === "conflict"
      ? "settings.installation.reload"
      : "settings.installation.retry",
  );
  const reloadButton = (
    <Button onClick={onReload} type="button" variant="outline">
      {reloadLabel}
    </Button>
  );
  const busy = state === "saving" || state === "loading";
  const blocked = busy || state === "forbidden";
  const hasForm = groups.length > 0 && state !== "forbidden";
  const conflict = state === "conflict" && !editingFailure;
  const saveFailed = state === "error" && groups.length > 0;
  return (
    <PageFrame data-testid="installation-settings">
      <div
        aria-busy={busy || undefined}
        className="flex min-w-0 flex-col gap-6"
        data-slot="installation-settings-form"
        data-state={state}
      >
        <PageTitle subtitle={description} title={title} />
        {state === "loading"
          ? (
            <Panel>
              <SkeletonRows
                label={notice}
                role="status"
                rows={3}
              />
            </Panel>
          )
          : null}
        {state === "forbidden"
          ? <SettingsEmpty description={notice} title={noticeTitle} />
          : null}
        {state === "error" && groups.length === 0
          ? (
            <LoadFailedState
              action={
                <LoadFailedAction onClick={onReload} type="button">
                  {reloadLabel}
                </LoadFailedAction>
              }
              description={notice}
              title={noticeTitle}
            />
          )
          : null}
        {hasForm
          ? (
            <form
              className="flex min-w-0 flex-col gap-4"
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
                      className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0"
                      disabled={blocked}
                    >
                      <legend
                        className="mb-1 p-0 text-base font-medium text-foreground"
                        id={`${descriptionId}-legend`}
                      >
                        {group.title}
                      </legend>
                      <p
                        className="m-0 text-sm text-muted-foreground"
                        id={descriptionId}
                      >
                        {group.description}
                      </p>
                      <RadioGroup
                        aria-describedby={descriptionId}
                        aria-labelledby={`${descriptionId}-legend`}
                        className="flex flex-col gap-2"
                        disabled={blocked}
                        name={`${instanceId}-${group.id}`}
                        onValueChange={group.onChange}
                        value={group.value}
                      >
                        {group.choices.map((choice) => (
                          <RadioChoice
                            description={choice.disabled
                              ? choice.disabledHint ?? choice.description
                              : choice.description}
                            disabled={blocked || choice.disabled}
                            key={choice.value}
                            label={choice.label}
                            title={choice.disabledHint}
                            value={choice.value}
                          />
                        ))}
                      </RadioGroup>
                    </fieldset>
                  </Panel>
                );
              })}
              {conflict
                ? (
                  <Notice
                    action={
                      <>
                        {reloadButton}
                        <Button
                          onClick={() => setEditingFailure(true)}
                          type="button"
                          variant="outline"
                        >
                          {translate("settings.installation.keepEditing")}
                        </Button>
                      </>
                    }
                    role="alert"
                    title={noticeTitle}
                    tone="warning"
                  >
                    {notice}
                  </Notice>
                )
                : null}
              {state === "conflict" && editingFailure
                ? (
                  <Notice action={reloadButton} tone="warning">
                    {notice}
                  </Notice>
                )
                : null}
              {saveFailed
                ? (
                  <Notice
                    action={
                      <Button onClick={onSave} type="button" variant="outline">
                        {translate("settings.installation.retry")}
                      </Button>
                    }
                    role="alert"
                    title={noticeTitle}
                    tone="error"
                  >
                    {notice}
                  </Notice>
                )
                : null}
              {state === "default" && notice
                ? <Notice tone="success">{notice}</Notice>
                : null}
              <div className="flex flex-col gap-3 border-t pt-4 md:flex-row md:items-center md:justify-between">
                <span className="text-sm text-muted-foreground">
                  {changedLabel}
                </span>
                <div className="flex flex-col-reverse gap-2 md:flex-row">
                  <Button
                    className="h-11 md:h-9"
                    disabled={blocked || !dirty}
                    onClick={onDiscard}
                    type="button"
                    variant="outline"
                  >
                    {translate("settings.installation.discard")}
                  </Button>
                  <BusyButton
                    busy={state === "saving"}
                    className="h-11 md:h-9"
                    disabled={blocked || !dirty || state === "conflict"}
                    type="submit"
                  >
                    {translate("settings.installation.save")}
                  </BusyButton>
                </div>
              </div>
            </form>
          )
          : null}
      </div>
    </PageFrame>
  );
}
