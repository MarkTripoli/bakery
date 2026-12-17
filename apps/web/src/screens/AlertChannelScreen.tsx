import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { BusyButton } from "./settings-kit/busy-button.tsx";
import { SwitchField } from "./settings-kit/toggle-field.tsx";
import { SettingsEmpty } from "./settings-kit/settings-empty.tsx";
import { SkeletonRows } from "./settings-kit/skeleton-rows.tsx";
import { ConfirmDialog } from "./settings-kit/confirm-dialog.tsx";
import {
  Panel,
  Notice,
  DetailList,
  DetailItem,
  DataText,
} from "@/components/page-layout";
import { FormField, fieldDescription } from "@/components/form-field";
import { ToneBadge } from "@/components/tone-badge";
import { SettingsContent, PageHeader } from "@/components/ui/page-header";
import { formatDate } from "@bakery/i18n";
import type { MessageKey } from "@bakery/i18n";
import type { AlertChannelTestResult } from "../api/client.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import type { ChannelRow } from "./monitoring/alerts-display.ts";
import { CHANNEL_STATE_WORDS } from "./monitoring/alerts-words.ts";
import { TestResult } from "./monitoring/TestResult.tsx";
import { ViewTabs } from "./monitoring/ViewTabs.tsx";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";

const A = "installation.monitoring.alerts." as const;

export type ChannelNotice =
  | "failed"
  | "conflict"
  | "nameTaken"
  | "limit"
  | "noKey"
  | "offline";

export const CHANNEL_NOTICE_KEYS = {
  failed: `${A}channel.notice.failed`,
  conflict: `${A}channel.notice.conflict`,
  nameTaken: `${A}channel.notice.nameTaken`,
  limit: `${A}channel.notice.limit`,
  noKey: `${A}channel.notice.noKey`,
  offline: `${A}channel.notice.offline`,
} as const satisfies Record<ChannelNotice, string>;

const CHANNEL_TEST_WORDS = {
  passed: `${A}channel.test.passed`,
  passedBody: `${A}channel.test.passedBody`,
  failed: `${A}channel.test.failed`,
  failedBody: `${A}channel.test.failedBody`,
  took: `${A}channel.test.took`,
} as const satisfies Record<string, MessageKey>;

export type ChannelTest =
  | { readonly state: "sending" }
  | { readonly state: "done"; readonly result: AlertChannelTestResult }
  | { readonly state: "failed"; readonly notice: ChannelNotice }
  | null;

export type ChannelDraft = { readonly name: string; readonly address: string };

export type ChannelIssues = {
  readonly name?: string;
  readonly address?: string;
};

export type IssuedSecret = {
  readonly name: string;
  readonly secret: string;
  readonly created: boolean;
};

export type AlertChannelScreenProps = {
  readonly state: "loading" | "error" | "notFound" | "ready";
  readonly editing: ChannelRow | null;
  readonly draft: ChannelDraft;
  readonly dirty: boolean;
  readonly issues: ChannelIssues | null;
  readonly notice: ChannelNotice | null;
  readonly test: ChannelTest;
  readonly saving: boolean;
  readonly togglePending: boolean;
  readonly removing: boolean;
  readonly rotating: boolean;
  readonly issued: IssuedSecret | null;
  readonly copied: boolean;
  readonly onChange: (draft: ChannelDraft) => void;
  readonly onCancel: () => void;
  readonly onSave: () => void;
  readonly onTest: () => void;
  readonly onToggle: (enabled: boolean) => void;
  readonly onRemoveAsk: (open: boolean) => void;
  readonly onRemove: () => void;
  readonly onRotateAsk: (open: boolean) => void;
  readonly onRotate: () => void;
  readonly onCopy: () => void;
  readonly onSecretDone: () => void;
  readonly onReload: () => void;
  readonly onRetry: () => void;
  readonly onBack: () => void;
};

export function AlertChannelScreen(props: AlertChannelScreenProps) {
  const { translate, locale, timeZone } = useI18n();
  const { state, editing, draft, issues } = props;
  const when = (iso: string) =>
    formatDate(new Date(iso), locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    });

  if (state === "notFound") {
    return (
      <SettingsEmpty
        headingLevel={1}
        action={
          <Button onClick={props.onBack} type="button" variant="outline">
            {translate(`${A}rule.notFound.back`)}
          </Button>
        }
        description={translate(`${A}channel.notFound.body`)}
        title={translate(`${A}channel.notFound.title`)}
      />
    );
  }
  if (state === "loading") {
    return (
      <SettingsContent data-page="installation-alert-channel">
        <LoadingArea page>
          <SkeletonRows rows={2} />
        </LoadingArea>
      </SettingsContent>
    );
  }
  if (state === "error") {
    return (
      <SettingsContent data-page="installation-alert-channel">
        <LoadFailed
          action={
            <Button onClick={props.onRetry} type="button" variant="outline">
              {translate(`${A}retry`)}
            </Button>
          }
          headingLevel={1}
          title={translate(`${A}channel.error`)}
        />
      </SettingsContent>
    );
  }

  const words = editing === null ? null : CHANNEL_STATE_WORDS[editing.state];
  const missing = draft.name.trim() === "" || draft.address.trim() === "";
  const secretPanel = props.issued === null
    ? null
    : (
      <Panel title={translate(`${A}channel.secretHeading`)}>
        <p className="m-0 break-words text-sm text-foreground">
          {translate(`${A}channel.secretLine`)}
        </p>
        <DataText>{props.issued.secret}</DataText>
        <p className="m-0 break-words text-sm text-muted-foreground">
          {translate(`${A}channel.secretOnce`)}
        </p>
        <div className="flex min-w-0 flex-wrap items-center gap-3 max-sm:flex-col max-sm:items-stretch">
          <Button onClick={props.onCopy} type="button" variant="outline">
            {translate(
              props.copied
                ? `${A}channel.secretCopied`
                : `${A}channel.secretCopy`,
            )}
          </Button>
          <Button onClick={props.onSecretDone} type="button">
            {translate(`${A}channel.secretDone`)}
          </Button>
        </div>
      </Panel>
    );

  if (props.issued?.created === true) {
    return (
      <SettingsContent data-page="installation-alert-channel">
        <PageHeader title={props.issued.name} variant="split" />
        {secretPanel}
      </SettingsContent>
    );
  }

  const testSection = editing === null
    ? null
    : (
      <Panel title={translate(`${A}channel.test.heading`)}>
        <p className="m-0 break-words text-sm text-muted-foreground">
          {translate(`${A}channel.test.line`)}
        </p>
        <div className="flex min-w-0 flex-wrap items-center gap-3 max-sm:flex-col max-sm:items-stretch">
          <Button
            disabled={props.test?.state === "sending" || props.dirty}
            onClick={props.onTest}
            type="button"
            variant="outline"
          >
            {translate(
              props.test?.state === "sending"
                ? `${A}channel.test.sending`
                : `${A}channel.test.button`,
            )}
          </Button>
        </div>
        {props.dirty
          ? (
            <p className="m-0 break-words text-sm text-muted-foreground">
              {translate(`${A}channel.test.needsSave`)}
            </p>
          )
          : null}
        <div aria-live="polite" role="status">
          <TestResult
            notices={CHANNEL_NOTICE_KEYS}
            test={props.test}
            words={CHANNEL_TEST_WORDS}
          />
        </div>
      </Panel>
    );

  const fields = (
    <Panel title={translate(`${A}channel.connection`)}>
      <FormField
        error={issues?.name}
        hint={translate(`${A}channel.nameHelp`)}
        htmlFor="alert-channel-name"
        label={translate(`${A}channel.name`)}
      >
        <Input
          aria-describedby={fieldDescription(
            "alert-channel-name",
            issues?.name,
            translate(`${A}channel.nameHelp`),
          )}
          autoComplete="off"
          id="alert-channel-name"
          aria-invalid={issues?.name !== undefined || undefined}
          name="name"
          onChange={({ currentTarget: { value } }) =>
            props.onChange({ ...draft, name: value })}
          type="text"
          value={draft.name}
          className="pointer-coarse:h-11"
        />
      </FormField>
      <FormField
        error={issues?.address}
        hint={translate(`${A}channel.addressHelp`)}
        htmlFor="alert-channel-address"
        label={translate(`${A}channel.address`)}
      >
        <Input
          aria-describedby={fieldDescription(
            "alert-channel-address",
            issues?.address,
            translate(`${A}channel.addressHelp`),
          )}
          autoComplete="off"
          id="alert-channel-address"
          aria-invalid={issues?.address !== undefined || undefined}
          name="address"
          onChange={({ currentTarget: { value } }) =>
            props.onChange({ ...draft, address: value })}
          type="text"
          value={draft.address}
          className="pointer-coarse:h-11"
        />
      </FormField>
    </Panel>
  );
  const actions = (
    <div
      className="flex min-w-0 flex-wrap items-center gap-2 max-sm:flex-col max-sm:items-stretch"
      data-form-actions
    >
      <BusyButton
        disabled={missing || (editing !== null && !props.dirty)}
        busy={props.saving}
        onClick={props.onSave}
        type="button"
      >
        {translate(
          editing === null ? `${A}channel.save` : `${A}channel.saveEdit`,
        )}
      </BusyButton>
      <Button onClick={props.onCancel} type="button" variant="ghost">
        {translate(`${A}channel.cancel`)}
      </Button>
    </div>
  );
  const removeSection = editing === null
    ? null
    : (
      <Panel title={translate(`${A}channel.removeHeading`)}>
        <p className="m-0 break-words text-sm text-muted-foreground">
          {translate(`${A}channel.removeBody`)}
        </p>
        <div className="flex min-w-0 flex-wrap items-center gap-3 max-sm:flex-col max-sm:items-stretch">
          <Button
            onClick={() => props.onRemoveAsk(true)}
            type="button"
            variant="destructive"
          >
            {translate(`${A}channel.remove`)}
          </Button>
        </div>
      </Panel>
    );
  const secretSection = editing === null
    ? null
    : (
      <Panel title={translate(`${A}channel.secretHeading`)}>
        <p className="m-0 break-words text-sm text-muted-foreground">
          {translate(`${A}channel.secretLine`)}
        </p>
        {editing.signingSecretCreatedAt === null
          ? null
          : (
            <p className="m-0 break-words text-sm text-foreground">
              {translate(`${A}channel.secretMade`, {
                date: when(editing.signingSecretCreatedAt),
              })}
            </p>
          )}
        <div className="flex min-w-0 flex-wrap items-center gap-3 max-sm:flex-col max-sm:items-stretch">
          <Button
            onClick={() => props.onRotateAsk(true)}
            type="button"
            variant="outline"
          >
            {translate(`${A}channel.secretNew`)}
          </Button>
        </div>
      </Panel>
    );
  const statusSection = editing === null
    ? null
    : (
      <Panel title={translate(`${A}channel.status.sectionHeading`)}>
        <DetailList>
          <DetailItem title={translate(`${A}channel.status.heading`)}>
            {editing.lastAnswerAt === null
              ? translate(`${A}channel.status.never`)
              : `${when(editing.lastAnswerAt)}${
                editing.lastAnswerReason === null || editing.state === "failing"
                  ? ""
                  : ` · ${editing.lastAnswerReason}`
              }`}
          </DetailItem>
        </DetailList>
      </Panel>
    );
  return (
    <SettingsContent data-page="installation-alert-channel">
      <PageHeader
        subtitle={editing === null || words === null ? undefined : (
          <>
            <ToneBadge tone={words.tone}>{translate(words.key)}</ToneBadge>
            <span>{translate(`${A}channels.kind.webhook`)}</span>
          </>
        )}
        summary={editing === null ? undefined : (
          <SwitchField
            checked={editing.enabled}
            disabled={props.togglePending}
            onCheckedChange={(checked) => props.onToggle(checked)}
            pending={props.togglePending}
          >
            {translate(`${A}channel.sendingOn`)}
          </SwitchField>
        )}
        title={editing === null
          ? translate(`${A}channel.titleNew`)
          : editing.name}
        variant="split"
      />
      {editing?.state === "failing"
        ? (
          <Notice tone="error">
            <strong>
              {translate(`${A}channel.failing`, { name: editing.name })}
            </strong>{" "}
            {editing.lastAnswerReason ?? ""}
          </Notice>
        )
        : null}
      {props.notice !== null
        ? (
          <Notice
            action={props.notice === "conflict"
              ? (
                <Button
                  onClick={props.onReload}
                  type="button"
                  variant="outline"
                >
                  {translate(`${A}channel.reload`)}
                </Button>
              )
              : undefined}
            tone="error"
          >
            {translate(CHANNEL_NOTICE_KEYS[props.notice])}
          </Notice>
        )
        : null}
      {editing === null
        ? (
          <div className="flex min-w-0 flex-col gap-6">
            {fields}
            {actions}
          </div>
        )
        : (
          <ViewTabs
            failing={editing.state === "failing"}
            label={translate(`${A}channel.tabs.label`)}
            tabs={[
              {
                id: "settings",
                label: translate(
                  props.dirty
                    ? `${A}channel.tabs.settingsUnsaved`
                    : `${A}channel.tabs.settings`,
                ),
                content: (
                  <div className="flex min-w-0 flex-col gap-6">
                    {fields}
                    {actions}
                    {removeSection}
                  </div>
                ),
              },
              {
                id: "test",
                label: translate(`${A}channel.tabs.test`),
                content: (
                  <div className="flex min-w-0 flex-col gap-6">
                    {statusSection}
                    {testSection}
                  </div>
                ),
              },
              {
                id: "secret",
                label: translate(`${A}channel.tabs.secret`),
                content: props.issued === null ? secretSection : secretPanel,
              },
            ]}
          />
        )}
      <ConfirmDialog
        cancelAction={
          <Button
            onClick={() => props.onRemoveAsk(false)}
            type="button"
            variant="outline"
          >
            {translate(`${A}channel.removeCancel`)}
          </Button>
        }
        confirmAction={
          <BusyButton
            disabled={props.togglePending}
            busy={props.togglePending}
            onClick={props.onRemove}
            type="button"
          >
            {translate(`${A}channel.removeConfirm`)}
          </BusyButton>
        }
        onOpenChange={(open) => {
          if (!open) props.onRemoveAsk(false);
        }}
        open={props.removing}
        title={translate(`${A}channel.removeTitle`, {
          name: editing?.name ?? "",
        })}
      >
        {translate(`${A}channel.removeBody`)}
      </ConfirmDialog>
      <ConfirmDialog
        cancelAction={
          <Button
            onClick={() => props.onRotateAsk(false)}
            type="button"
            variant="outline"
          >
            {translate(`${A}channel.removeCancel`)}
          </Button>
        }
        confirmAction={
          <BusyButton
            disabled={props.togglePending}
            busy={props.togglePending}
            onClick={props.onRotate}
            type="button"
          >
            {translate(`${A}channel.secretNewConfirm`)}
          </BusyButton>
        }
        onOpenChange={(open) => {
          if (!open) props.onRotateAsk(false);
        }}
        open={props.rotating}
        title={translate(`${A}channel.secretNew`)}
      >
        {translate(`${A}channel.secretNewBody`)}
      </ConfirmDialog>
    </SettingsContent>
  );
}
