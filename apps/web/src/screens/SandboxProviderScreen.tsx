import { fieldDescription, FormField } from "@/components/form-field";
import { Notice, PageFrame, PageTitle, Panel } from "@/components/page-layout";
import { ToneBadge } from "@/components/tone-badge";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import type { SandboxProvider } from "../api/client.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";
import { BusyButton } from "./settings-kit/busy-button.tsx";
import { SecretInput } from "./settings-kit/secret-input.tsx";
import { SettingsEmpty } from "./settings-kit/settings-empty.tsx";
import { SkeletonRows } from "./settings-kit/skeleton-rows.tsx";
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
      <p aria-live="polite" className="m-0 text-sm text-muted-foreground">
        {translate(`${S}test.testing`)}
      </p>
    );
  }
  if (test.state === "failed") {
    return (
      <Notice tone="error">
        {translate(SANDBOX_NOTICE_KEYS[test.notice])}
      </Notice>
    );
  }
  if (test.outcome.kind === "worked") {
    return (
      <Notice tone="success">
        {translate(`${S}test.worked`, { seconds: test.outcome.seconds })}
      </Notice>
    );
  }
  return (
    <Notice tone="error">
      {test.outcome.reason === ""
        ? translate(`${S}test.noReason`)
        : test.outcome.reason}
    </Notice>
  );
}

function NumberField(
  { id, name, label, hint, error, value, onValueChange, ...limits }: {
    readonly id: string;
    readonly name: string;
    readonly label: string;
    readonly hint: string;
    readonly error: string | undefined;
    readonly value: string;
    readonly onValueChange: (value: string) => void;
    readonly inputMode: "numeric" | "decimal";
    readonly max: number;
    readonly min: number;
    readonly step: number;
  },
) {
  return (
    <FormField error={error} hint={hint} htmlFor={id} label={label}>
      <Input
        {...limits}
        aria-describedby={fieldDescription(id, error, hint)}
        aria-invalid={error !== undefined || undefined}
        autoComplete="off"
        className="md:max-w-xs"
        id={id}
        name={name}
        onChange={(event) => onValueChange(event.target.value)}
        type="number"
        value={value}
      />
    </FormField>
  );
}

export function SandboxProviderScreen(props: SandboxProviderScreenProps) {
  const { translate } = useI18n();
  const { state, editing, draft, issues } = props;

  if (state !== "loading" && state !== "error" && state !== "ready") {
    const copy = EMPTY_COPY[state];
    return (
      <PageFrame data-page="installation-sandbox-provider">
        <SettingsEmpty
          action={
            <Button onClick={props.onBack} type="button" variant="outline">
              {translate(`${S}back`)}
            </Button>
          }
          description={translate(copy.body)}
          headingLevel={1}
          title={translate(copy.title)}
        />
      </PageFrame>
    );
  }
  if (state === "loading") {
    return (
      <PageFrame data-page="installation-sandbox-provider">
        <LoadingArea page>
          <SkeletonRows rows={2} />
        </LoadingArea>
      </PageFrame>
    );
  }
  if (state === "error") {
    return (
      <PageFrame data-page="installation-sandbox-provider">
        <LoadFailed
          action={
            <Button onClick={props.onRetry} type="button" variant="outline">
              {translate(`${S}retry`)}
            </Button>
          }
          headingLevel={1}
          title={translate(`${S}provider.error`)}
        />
      </PageFrame>
    );
  }

  const choice = props.choices.find((entry) => entry.slug === draft.provider);
  const showKey = choice?.needsHostedAccount === true ||
    editing?.apiKeySet === true;
  const keySaved = editing?.apiKeySet === true;
  const set = (field: SandboxField, value: string) =>
    props.onChange({ ...draft, [field]: value });
  const words = editing === null ? null : SANDBOX_STATUS_WORDS[editing.status];
  const regionHint = translate(`${S}form.regionHelp`);
  const keyHint = keySaved
    ? translate(`${S}form.apiKeySaved`)
    : translate(`${S}form.apiKeyHelp`);

  const providerSection = editing === null
    ? (
      <Panel title={translate(`${S}form.heading`)}>
        <Combobox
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
      </Panel>
    )
    : null;
  const limitsSection = (
    <Panel title={translate(`${S}form.limits`)}>
      <FormField
        error={issues.region}
        hint={regionHint}
        htmlFor="sandbox-region"
        label={translate(`${S}form.region`)}
      >
        <Input
          aria-describedby={fieldDescription(
            "sandbox-region",
            issues.region,
            regionHint,
          )}
          aria-invalid={issues.region !== undefined || undefined}
          autoComplete="off"
          className="md:max-w-xs"
          id="sandbox-region"
          name="region"
          onChange={(event) => set("region", event.target.value)}
          type="text"
          value={draft.region}
        />
      </FormField>
      <NumberField
        error={issues.timeLimitHours}
        hint={translate(`${S}form.timeLimitHelp`, {
          max: MAX_TIME_LIMIT_HOURS,
        })}
        id="sandbox-time-limit"
        inputMode="numeric"
        label={translate(`${S}form.timeLimit`)}
        max={MAX_TIME_LIMIT_HOURS}
        min={1}
        name="timeLimitHours"
        onValueChange={(value) => set("timeLimitHours", value)}
        step={1}
        value={draft.timeLimitHours}
      />
      <NumberField
        error={issues.spendCapUsd}
        hint={translate(`${S}form.spendCapHelp`)}
        id="sandbox-spend-cap"
        inputMode="decimal"
        label={translate(`${S}form.spendCap`)}
        max={MAX_SPEND_CAP_USD}
        min={0.01}
        name="spendCapUsd"
        onValueChange={(value) => set("spendCapUsd", value)}
        step={0.01}
        value={draft.spendCapUsd}
      />
    </Panel>
  );
  const actions = (
    <div className="flex flex-wrap gap-2" data-form-actions>
      <BusyButton
        busy={props.saving}
        disabled={editing !== null && !props.dirty}
        onClick={props.onSave}
        type="button"
      >
        {translate(`${S}form.save`)}
      </BusyButton>
      <Button onClick={props.onCancel} type="button" variant="ghost">
        {translate(`${S}form.cancel`)}
      </Button>
    </div>
  );
  const credentialsSection = showKey || editing !== null
    ? (
      <Panel
        title={translate(
          showKey ? `${S}form.credentials` : `${S}test.heading`,
        )}
      >
        {showKey
          ? (
            <FormField
              error={issues.apiKey}
              hint={keyHint}
              htmlFor="sandbox-api-key"
              label={translate(`${S}form.apiKey`)}
            >
              <SecretInput
                aria-describedby={fieldDescription(
                  "sandbox-api-key",
                  issues.apiKey,
                  keyHint,
                )}
                autoComplete="new-password"
                id="sandbox-api-key"
                invalid={issues.apiKey !== undefined}
                name="apiKey"
                onValueChange={(value) => set("apiKey", value)}
                revealLabels={{
                  hide: translate(`${S}form.hide`),
                  show: translate(`${S}form.show`),
                }}
                value={draft.apiKey}
              />
            </FormField>
          )
          : null}
        {editing === null ? null : (
          <>
            <p className="m-0 text-sm text-muted-foreground">
              {translate(`${S}test.line`)}
            </p>
            <div className="flex flex-wrap gap-2">
              <BusyButton
                busy={props.test?.state === "testing"}
                disabled={props.dirty}
                onClick={props.onTest}
                type="button"
                variant="outline"
              >
                {translate(`${S}test.button`)}
              </BusyButton>
            </div>
            {props.dirty
              ? (
                <p className="m-0 text-sm text-muted-foreground">
                  {translate(`${S}test.needsSave`)}
                </p>
              )
              : null}
            <div aria-live="polite" role="status">
              <TestLine test={props.test} />
            </div>
          </>
        )}
      </Panel>
    )
    : null;

  return (
    <PageFrame data-page="installation-sandbox-provider">
      <PageTitle
        subtitle={words === null
          ? undefined
          : <ToneBadge tone={words.tone}>{translate(words.key)}</ToneBadge>}
        title={editing === null
          ? translate(`${S}form.titleNew`)
          : editing.providerName}
      />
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
                  {translate(`${S}reload`)}
                </Button>
              )
              : undefined}
            tone="error"
          >
            {translate(SANDBOX_NOTICE_KEYS[props.notice])}
          </Notice>
        )
        : null}
      <div className="flex min-w-0 flex-col gap-6">
        {providerSection}
        {credentialsSection}
        {limitsSection}
        {actions}
      </div>
    </PageFrame>
  );
}
