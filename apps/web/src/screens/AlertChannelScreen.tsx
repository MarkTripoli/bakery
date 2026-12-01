import { type ReactNode, useState } from "react";
import * as UI from "@bakery/ui";
import { formatDate } from "@bakery/i18n";
import type { AlertChannelTestResult } from "../api/client.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  type ChannelRow,
  type ChannelState,
  plainAnswer,
} from "./monitoring/alerts-display.ts";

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

const STATE_WORDS = {
  working: { key: `${A}channels.state.working`, tone: "success" },
  not_tested_yet: { key: `${A}channels.state.notTested`, tone: "neutral" },
  failing: { key: `${A}channels.state.failing`, tone: "danger" },
  off: { key: `${A}channels.state.off`, tone: "neutral" },
} as const satisfies Record<
  ChannelState,
  { readonly key: string; readonly tone: "success" | "neutral" | "danger" }
>;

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
      <UI.EmptyState
        action={
          <UI.Button onClick={props.onBack} type="button" variant="secondary">
            {translate(`${A}rule.notFound.back`)}
          </UI.Button>
        }
        align="start"
        description={translate(`${A}channel.notFound.body`)}
        inset="page"
        layout="centered"
        title={translate(`${A}channel.notFound.title`)}
        titleStyle="heading"
        variant="filtered"
      />
    );
  }
  if (state === "loading") {
    return (
      <UI.SettingsContent data-page="installation-alert-channel">
        <UI.Stack aria-busy="true" gap="compact">
          <UI.Skeleton shape="row" />
          <UI.Skeleton shape="row" />
        </UI.Stack>
      </UI.SettingsContent>
    );
  }
  if (state === "error") {
    return (
      <UI.SettingsContent data-page="installation-alert-channel">
        <UI.ErrorState
          action={
            <UI.Button
              onClick={props.onRetry}
              type="button"
              variant="secondary"
            >
              {translate(`${A}retry`)}
            </UI.Button>
          }
          headingLevel={1}
          title={translate(`${A}channel.error`)}
        />
      </UI.SettingsContent>
    );
  }

  const words = editing === null ? null : STATE_WORDS[editing.state];
  const missing = draft.name.trim() === "" || draft.address.trim() === "";
  const secretPanel = props.issued === null ? null : (
    <UI.SettingsSection
      title={translate(`${A}channel.secretHeading`)}
      variant="stack"
    >
      <UI.Text>{translate(`${A}channel.secretLine`)}</UI.Text>
      <UI.DataText>{props.issued.secret}</UI.DataText>
      <UI.Text variant="muted">{translate(`${A}channel.secretOnce`)}</UI.Text>
      <UI.Inline gap="standard">
        <UI.Button onClick={props.onCopy} type="button" variant="secondary">
          {translate(
            props.copied
              ? `${A}channel.secretCopied`
              : `${A}channel.secretCopy`,
          )}
        </UI.Button>
        <UI.Button onClick={props.onSecretDone} type="button">
          {translate(`${A}channel.secretDone`)}
        </UI.Button>
      </UI.Inline>
    </UI.SettingsSection>
  );

  if (props.issued?.created === true) {
    return (
      <UI.SettingsContent data-page="installation-alert-channel">
        <UI.PageHeader title={props.issued.name} variant="split" />
        {secretPanel}
      </UI.SettingsContent>
    );
  }

  const testSection = editing === null ? null : (
    <UI.SettingsSection
      title={translate(`${A}channel.test.heading`)}
      variant="stack"
    >
      <UI.Text variant="muted">{translate(`${A}channel.test.line`)}</UI.Text>
      <UI.Inline gap="standard">
        <UI.Button
          disabled={props.test?.state === "sending" || props.dirty}
          onClick={props.onTest}
          type="button"
          variant="secondary"
        >
          {translate(
            props.test?.state === "sending"
              ? `${A}channel.test.sending`
              : `${A}channel.test.button`,
          )}
        </UI.Button>
      </UI.Inline>
      {props.dirty
        ? (
          <UI.Text variant="muted">
            {translate(`${A}channel.test.needsSave`)}
          </UI.Text>
        )
        : null}
      <div aria-live="polite" role="status">
        <TestResult test={props.test} />
      </div>
    </UI.SettingsSection>
  );

  const fields = (
    <UI.SettingsSection
      title={translate(`${A}channel.connection`)}
      variant="stack"
    >
      <UI.Field
        error={issues?.name}
        hint={translate(`${A}channel.nameHelp`)}
        htmlFor="alert-channel-name"
        label={translate(`${A}channel.name`)}
      >
        <UI.TextInput
          autoComplete="off"
          id="alert-channel-name"
          invalid={issues?.name !== undefined}
          name="name"
          onChange={(value) => props.onChange({ ...draft, name: value })}
          type="text"
          value={draft.name}
        />
      </UI.Field>
      <UI.Field
        error={issues?.address}
        hint={translate(`${A}channel.addressHelp`)}
        htmlFor="alert-channel-address"
        label={translate(`${A}channel.address`)}
      >
        <UI.TextInput
          autoComplete="off"
          id="alert-channel-address"
          invalid={issues?.address !== undefined}
          name="address"
          onChange={(value) => props.onChange({ ...draft, address: value })}
          type="text"
          value={draft.address}
        />
      </UI.Field>
    </UI.SettingsSection>
  );
  const actions = (
    <UI.Inline data-form-actions gap="standard" variant="end">
      <UI.Button
        onClick={props.onCancel}
        type="button"
        variant="secondary"
      >
        {translate(`${A}channel.cancel`)}
      </UI.Button>
      <UI.Button
        disabled={missing || (editing !== null && !props.dirty)}
        loading={props.saving}
        onClick={props.onSave}
        type="button"
      >
        {translate(
          editing === null ? `${A}channel.save` : `${A}channel.saveEdit`,
        )}
      </UI.Button>
    </UI.Inline>
  );
  const removeSection = editing === null ? null : (
    <UI.SettingsSection
      title={translate(`${A}channel.removeHeading`)}
      variant="stack"
    >
      <UI.Text variant="muted">
        {translate(`${A}channel.removeBody`)}
      </UI.Text>
      <UI.Inline gap="standard">
        <UI.Button
          onClick={() => props.onRemoveAsk(true)}
          type="button"
          variant="destructive-outline"
        >
          {translate(`${A}channel.remove`)}
        </UI.Button>
      </UI.Inline>
    </UI.SettingsSection>
  );
  const secretSection = editing === null ? null : (
    <UI.SettingsSection
      title={translate(`${A}channel.secretHeading`)}
      variant="stack"
    >
      <UI.Text variant="muted">
        {translate(`${A}channel.secretLine`)}
      </UI.Text>
      {editing.signingSecretCreatedAt === null ? null : (
        <UI.Text>
          {translate(`${A}channel.secretMade`, {
            date: when(editing.signingSecretCreatedAt),
          })}
        </UI.Text>
      )}
      <UI.Inline gap="standard">
        <UI.Button
          onClick={() => props.onRotateAsk(true)}
          type="button"
          variant="secondary"
        >
          {translate(`${A}channel.secretNew`)}
        </UI.Button>
      </UI.Inline>
    </UI.SettingsSection>
  );
  const statusSection = editing === null ? null : (
    <UI.SettingsSection
      title={translate(`${A}channel.status.sectionHeading`)}
      variant="stack"
    >
      <UI.DescriptionList>
        <UI.DescriptionItem
          description={editing.lastAnswerAt === null
            ? translate(`${A}channel.status.never`)
            : `${when(editing.lastAnswerAt)}${
              editing.lastAnswerReason === null || editing.state === "failing"
                ? ""
                : ` · ${editing.lastAnswerReason}`
            }`}
          title={translate(`${A}channel.status.heading`)}
        />
      </UI.DescriptionList>
    </UI.SettingsSection>
  );
  return (
    <UI.SettingsContent data-page="installation-alert-channel">
      <UI.PageHeader
        subtitle={editing === null || words === null ? undefined : (
          <>
            <UI.Badge tone={words.tone}>{translate(words.key)}</UI.Badge>
            <span>{translate(`${A}channels.kind.webhook`)}</span>
          </>
        )}
        summary={editing === null ? undefined : (
          <UI.Switch
            checked={editing.enabled}
            disabled={props.togglePending}
            onChange={(event) => props.onToggle(event.currentTarget.checked)}
            pending={props.togglePending}
          >
            {translate(`${A}channel.sendingOn`)}
          </UI.Switch>
        )}
        title={editing === null
          ? translate(`${A}channel.titleNew`)
          : editing.name}
        variant="split"
      />
      {editing?.state === "failing"
        ? (
          <UI.AlertBanner tone="error">
            <strong>
              {translate(`${A}channel.failing`, { name: editing.name })}
            </strong>{" "}
            {editing.lastAnswerReason ?? ""}
          </UI.AlertBanner>
        )
        : null}
      {props.notice !== null
        ? (
          <UI.InlineNotice
            action={props.notice === "conflict"
              ? (
                <UI.Button
                  onClick={props.onReload}
                  type="button"
                  variant="secondary"
                >
                  {translate(`${A}channel.reload`)}
                </UI.Button>
              )
              : undefined}
            tone="error"
          >
            {translate(CHANNEL_NOTICE_KEYS[props.notice])}
          </UI.InlineNotice>
        )
        : null}
      {editing === null
        ? (
          <UI.Stack gap="spacious">
            {fields}
            {actions}
          </UI.Stack>
        )
        : (
          <ChannelTabs
            dirty={props.dirty}
            failing={editing.state === "failing"}
            settings={
              <UI.Stack gap="spacious">
                {fields}
                {actions}
                <UI.Divider />
                {removeSection}
              </UI.Stack>
            }
            test={
              <UI.Stack gap="spacious">
                {statusSection}
                {testSection}
              </UI.Stack>
            }
            secret={props.issued === null ? secretSection : secretPanel}
          />
        )}
      <UI.AlertDialog
        cancelAction={
          <UI.Button
            onClick={() => props.onRemoveAsk(false)}
            type="button"
            variant="secondary"
          >
            {translate(`${A}channel.removeCancel`)}
          </UI.Button>
        }
        confirmAction={
          <UI.Button
            disabled={props.togglePending}
            loading={props.togglePending}
            onClick={props.onRemove}
            type="button"
          >
            {translate(`${A}channel.removeConfirm`)}
          </UI.Button>
        }
        onOpenChange={(open) => {
          if (!open) props.onRemoveAsk(false);
        }}
        open={props.removing}
        title={translate(`${A}channel.removeTitle`, {
          name: editing?.name ?? "",
        })}
        variant="destructive"
      >
        {translate(`${A}channel.removeBody`)}
      </UI.AlertDialog>
      <UI.AlertDialog
        cancelAction={
          <UI.Button
            onClick={() => props.onRotateAsk(false)}
            type="button"
            variant="secondary"
          >
            {translate(`${A}channel.removeCancel`)}
          </UI.Button>
        }
        confirmAction={
          <UI.Button
            disabled={props.togglePending}
            loading={props.togglePending}
            onClick={props.onRotate}
            type="button"
          >
            {translate(`${A}channel.secretNewConfirm`)}
          </UI.Button>
        }
        onOpenChange={(open) => {
          if (!open) props.onRotateAsk(false);
        }}
        open={props.rotating}
        title={translate(`${A}channel.secretNew`)}
      >
        {translate(`${A}channel.secretNewBody`)}
      </UI.AlertDialog>
    </UI.SettingsContent>
  );
}

function TestResult({ test }: { readonly test: ChannelTest }) {
  const { translate } = useI18n();
  if (test === null || test.state === "sending") return null;
  if (test.state === "failed") {
    return (
      <UI.InlineNotice tone="error">
        {translate(CHANNEL_NOTICE_KEYS[test.notice])}
      </UI.InlineNotice>
    );
  }
  const result = test.result;
  const answer = plainAnswer(result.answer);
  return result.ok
    ? (
      <UI.InlineNotice tone="success">
        <strong>{translate(`${A}channel.test.passed`)}</strong>{" "}
        {translate(`${A}channel.test.passedBody`, {
          status: result.status ?? 0,
          ms: result.tookMs,
        })}
      </UI.InlineNotice>
    )
    : (
      <UI.InlineNotice tone="error">
        <strong>{translate(`${A}channel.test.failed`)}</strong>{" "}
        {result.status === null
          ? `${result.reason ?? ""} ${
            translate(`${A}channel.test.took`, { ms: result.tookMs })
          }`
          : translate(`${A}channel.test.failedBody`, {
            status: result.status,
            ms: result.tookMs,
          })}
        {answer !== null ? <UI.DataText>{answer}</UI.DataText> : null}
      </UI.InlineNotice>
    );
}

function ChannelTabs(
  { dirty, failing, settings, test, secret }: {
    readonly dirty: boolean;
    readonly failing: boolean;
    readonly settings: ReactNode;
    readonly test: ReactNode;
    readonly secret: ReactNode;
  },
) {
  const { translate } = useI18n();
  const [selected, setSelected] = useState(failing ? "test" : "settings");
  return (
    <UI.Tabs
      aria-label={translate(`${A}channel.tabs.label`)}
      onSelect={setSelected}
      selectedId={selected}
      tabs={[
        {
          id: "settings",
          label: translate(
            dirty
              ? `${A}channel.tabs.settingsUnsaved`
              : `${A}channel.tabs.settings`,
          ),
          content: settings,
        },
        {
          id: "test",
          label: translate(`${A}channel.tabs.test`),
          content: test,
        },
        {
          id: "secret",
          label: translate(`${A}channel.tabs.secret`),
          content: secret,
        },
      ]}
      variant="view"
    />
  );
}
