import * as UI from "@bakery/ui";
import type { SandboxProvider } from "../api/client.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";
import {
  MAX_SPEND_CAP_USD,
  MAX_TIME_LIMIT_HOURS,
  type ProviderChoice,
  SANDBOX_STATUS_WORDS,
  type SandboxDraft,
  type SandboxField,
  type SandboxIssues,
  type SandboxTestOutcome,
} from "./sandbox/sandbox-display.ts";

const S = "installation.sandbox." as const;

export type SandboxNotice =
  | "failed"
  | "conflict"
  | "taken"
  | "noKey"
  | "offline";

export const SANDBOX_NOTICE_KEYS = {
  failed: `${S}notice.failed`,
  conflict: `${S}notice.conflict`,
  taken: `${S}notice.taken`,
  noKey: `${S}notice.noKey`,
  offline: `${S}notice.offline`,
} as const satisfies Record<SandboxNotice, string>;

export type SandboxTest =
  | { readonly state: "testing" }
  | { readonly state: "done"; readonly outcome: SandboxTestOutcome }
  | { readonly state: "failed"; readonly notice: SandboxNotice }
  | null;

export type SandboxProviderScreenProps = {
  readonly state:
    | "loading"
    | "error"
    | "notFound"
    | "forbidden"
    | "nothingToAdd"
    | "allAdded"
    | "ready";
  readonly editing: SandboxProvider | null;
  readonly choices: readonly ProviderChoice[];
  readonly draft: SandboxDraft;
  readonly dirty: boolean;
  readonly issues: SandboxIssues;
  readonly notice: SandboxNotice | null;
  readonly test: SandboxTest;
  readonly saving: boolean;
  readonly onChange: (draft: SandboxDraft) => void;
  readonly onCancel: () => void;
  readonly onSave: () => void;
  readonly onTest: () => void;
  readonly onReload: () => void;
  readonly onRetry: () => void;
  readonly onBack: () => void;
};

const EMPTY_COPY = {
  notFound: {
    title: `${S}provider.notFound.title`,
    body: `${S}provider.notFound.body`,
  },
  forbidden: { title: `${S}notFound.title`, body: `${S}notFound.body` },
  nothingToAdd: { title: `${S}empty.title`, body: `${S}empty.noneToAdd` },
  allAdded: {
    title: `${S}form.allAdded.title`,
    body: `${S}form.allAdded.body`,
  },
} as const;

function TestLine({ test }: { readonly test: SandboxTest }) {
  const { translate } = useI18n();
  if (test === null) return null;
  if (test.state === "testing") {
    return (
      <UI.Text aria-live="polite" variant="muted">
        {translate(`${S}test.testing`)}
      </UI.Text>
    );
  }
  if (test.state === "failed") {
    return (
      <UI.InlineNotice tone="error">
        {translate(SANDBOX_NOTICE_KEYS[test.notice])}
      </UI.InlineNotice>
    );
  }
  if (test.outcome.kind === "worked") {
    return (
      <UI.InlineNotice tone="success">
        {translate(`${S}test.worked`, { seconds: test.outcome.seconds })}
      </UI.InlineNotice>
    );
  }
  return (
    <UI.InlineNotice tone="error">
      {test.outcome.reason === ""
        ? translate(`${S}test.noReason`)
        : test.outcome.reason}
    </UI.InlineNotice>
  );
}

export function SandboxProviderScreen(props: SandboxProviderScreenProps) {
  const { translate } = useI18n();
  const { state, editing, draft, issues } = props;

  if (state !== "loading" && state !== "error" && state !== "ready") {
    const copy = EMPTY_COPY[state];
    return (
      <UI.SettingsContent data-page="installation-sandbox-provider">
        <UI.EmptyState
          action={
            <UI.Button onClick={props.onBack} type="button" variant="secondary">
              {translate(`${S}back`)}
            </UI.Button>
          }
          align="start"
          description={translate(copy.body)}
          headingLevel={1}
          layout="centered"
          title={translate(copy.title)}
          titleStyle="heading"
          variant="filtered"
        />
      </UI.SettingsContent>
    );
  }
  if (state === "loading") {
    return (
      <UI.SettingsContent data-page="installation-sandbox-provider">
        <LoadingArea page>
          <UI.Stack aria-busy="true" gap="compact">
            <UI.Skeleton shape="row" />
            <UI.Skeleton shape="row" />
          </UI.Stack>
        </LoadingArea>
      </UI.SettingsContent>
    );
  }
  if (state === "error") {
    return (
      <UI.SettingsContent data-page="installation-sandbox-provider">
        <LoadFailed
          action={
            <UI.Button
              onClick={props.onRetry}
              type="button"
              variant="secondary"
            >
              {translate(`${S}retry`)}
            </UI.Button>
          }
          headingLevel={1}
          title={translate(`${S}provider.error`)}
        />
      </UI.SettingsContent>
    );
  }

  const choice = props.choices.find((entry) => entry.slug === draft.provider);
  const showKey = choice?.needsHostedAccount === true ||
    editing?.apiKeySet === true;
  const keySaved = editing?.apiKeySet === true;
  const set = (field: SandboxField, value: string) =>
    props.onChange({ ...draft, [field]: value });
  const words = editing === null ? null : SANDBOX_STATUS_WORDS[editing.status];

  const providerSection = editing === null
    ? (
      <UI.Panel>
        <UI.PanelHead title={translate(`${S}form.heading`)} />
        {editing === null
          ? (
            <UI.Combobox
              error={issues.provider}
              id="sandbox-provider"
              label={translate(`${S}form.provider`)}
              onChange={(event) => set("provider", event.target.value)}
              options={[
                { value: "", label: translate(`${S}form.providerPick`) },
                ...props.choices.map((entry) => ({
                  value: entry.slug,
                  label: entry.name,
                })),
              ]}
              required
              value={draft.provider}
              width="short"
            />
          )
          : null}
      </UI.Panel>
    )
    : null;
  const limitsSection = (
    <UI.Panel>
      <UI.PanelHead title={translate(`${S}form.limits`)} />
      <UI.Field
        error={issues.region}
        hint={translate(`${S}form.regionHelp`)}
        htmlFor="sandbox-region"
        label={translate(`${S}form.region`)}
      >
        <UI.TextInput
          autoComplete="off"
          id="sandbox-region"
          invalid={issues.region !== undefined}
          name="region"
          onChange={(value) => set("region", value)}
          type="text"
          value={draft.region}
        />
      </UI.Field>
      <UI.Field
        error={issues.timeLimitHours}
        hint={translate(`${S}form.timeLimitHelp`, {
          max: MAX_TIME_LIMIT_HOURS,
        })}
        htmlFor="sandbox-time-limit"
        label={translate(`${S}form.timeLimit`)}
      >
        <UI.TextInput
          autoComplete="off"
          id="sandbox-time-limit"
          inputMode="numeric"
          invalid={issues.timeLimitHours !== undefined}
          max={MAX_TIME_LIMIT_HOURS}
          min={1}
          name="timeLimitHours"
          onChange={(value) => set("timeLimitHours", value)}
          step={1}
          type="number"
          value={draft.timeLimitHours}
        />
      </UI.Field>
      <UI.Field
        error={issues.spendCapUsd}
        hint={translate(`${S}form.spendCapHelp`)}
        htmlFor="sandbox-spend-cap"
        label={translate(`${S}form.spendCap`)}
      >
        <UI.TextInput
          autoComplete="off"
          id="sandbox-spend-cap"
          inputMode="decimal"
          invalid={issues.spendCapUsd !== undefined}
          max={MAX_SPEND_CAP_USD}
          min={0.01}
          name="spendCapUsd"
          onChange={(value) => set("spendCapUsd", value)}
          step={0.01}
          type="number"
          value={draft.spendCapUsd}
        />
      </UI.Field>
    </UI.Panel>
  );
  const actions = (
    <UI.Inline data-form-actions gap="compact">
      <UI.Button
        disabled={editing !== null && !props.dirty}
        loading={props.saving}
        onClick={props.onSave}
        type="button"
      >
        {translate(`${S}form.save`)}
      </UI.Button>
      <UI.Button onClick={props.onCancel} type="button" variant="quiet">
        {translate(`${S}form.cancel`)}
      </UI.Button>
    </UI.Inline>
  );
  const credentialsSection = showKey || editing !== null
    ? (
      <UI.Panel>
        <UI.PanelHead title={translate(`${S}form.credentials`)} />
        {showKey
          ? (
            <UI.Field
              error={issues.apiKey}
              hint={keySaved
                ? translate(`${S}form.apiKeySaved`)
                : translate(`${S}form.apiKeyHelp`)}
              htmlFor="sandbox-api-key"
              label={translate(`${S}form.apiKey`)}
            >
              <UI.PasswordInput
                autoComplete="new-password"
                id="sandbox-api-key"
                invalid={issues.apiKey !== undefined}
                name="apiKey"
                onChange={(value) => set("apiKey", value)}
                revealLabels={{
                  hide: translate(`${S}form.hide`),
                  show: translate(`${S}form.show`),
                }}
                value={draft.apiKey}
              />
            </UI.Field>
          )
          : null}
        {editing === null ? null : (
          <>
            <UI.Text variant="muted">{translate(`${S}test.line`)}</UI.Text>
            <UI.Inline gap="standard">
              <UI.Button
                disabled={props.test?.state === "testing" || props.dirty}
                loading={props.test?.state === "testing"}
                onClick={props.onTest}
                type="button"
                variant="secondary"
              >
                {translate(`${S}test.button`)}
              </UI.Button>
            </UI.Inline>
            {props.dirty
              ? (
                <UI.Text variant="muted">
                  {translate(`${S}test.needsSave`)}
                </UI.Text>
              )
              : null}
            <div aria-live="polite" role="status">
              <TestLine test={props.test} />
            </div>
          </>
        )}
      </UI.Panel>
    )
    : null;

  return (
    <UI.SettingsContent data-page="installation-sandbox-provider">
      <UI.PageHeader
        subtitle={words === null
          ? undefined
          : <UI.Badge tone={words.tone}>{translate(words.key)}</UI.Badge>}
        flush
        ruled={false}
        title={editing === null
          ? translate(`${S}form.titleNew`)
          : editing.providerName}
        variant="list"
      />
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
                  {translate(`${S}reload`)}
                </UI.Button>
              )
              : undefined}
            tone="error"
          >
            {translate(SANDBOX_NOTICE_KEYS[props.notice])}
          </UI.InlineNotice>
        )
        : null}
      <UI.Stack gap="spacious">
        {providerSection}
        {credentialsSection}
        {limitsSection}
        {actions}
      </UI.Stack>
    </UI.SettingsContent>
  );
}
