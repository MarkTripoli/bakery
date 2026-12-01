import * as UI from "@bakery/ui";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { changedWhen } from "../pages/library/skills-state.ts";
import {
  type EventRow,
  isWholeMinutes,
  limitMax,
  type RuleRow,
} from "./monitoring/alerts-display.ts";
import { ruleName, ruleSentence } from "./monitoring/alerts-words.ts";

const A = "installation.monitoring.alerts." as const;

export type RuleNotice = "failed" | "conflict";

export type AlertRuleScreenProps = {
  readonly state: "loading" | "error" | "notFound" | "ready";
  readonly rule: RuleRow | null;
  readonly entered: string;
  readonly invalid: boolean;
  readonly dirty: boolean;
  readonly reading: string | null;
  readonly lastFirings: readonly EventRow[];
  readonly notice: RuleNotice | null;
  readonly saving: boolean;
  readonly togglePending: boolean;
  readonly onChange: (entered: string) => void;
  readonly onSave: () => void;
  readonly onCancel: () => void;
  readonly onToggle: (enabled: boolean) => void;
  readonly onSeeAll: () => void;
  readonly onReload: () => void;
  readonly onRetry: () => void;
  readonly onBack: () => void;
};

export function AlertRuleScreen(props: AlertRuleScreenProps) {
  const { translate, locale, timeZone } = useI18n();
  const { state, rule } = props;

  if (state === "notFound") {
    return (
      <UI.EmptyState
        action={
          <UI.Button onClick={props.onBack} type="button" variant="secondary">
            {translate(`${A}rule.notFound.back`)}
          </UI.Button>
        }
        align="start"
        description={translate(`${A}rule.notFound.body`)}
        inset="page"
        layout="centered"
        title={translate(`${A}rule.notFound.title`)}
        titleStyle="heading"
        variant="filtered"
      />
    );
  }
  if (state === "loading" || rule === null) {
    return (
      <UI.SettingsContent data-page="installation-alert-rule">
        {state === "error"
          ? (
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
              title={translate(`${A}error`)}
            />
          )
          : (
            <UI.Stack aria-busy="true" gap="compact">
              <UI.Skeleton shape="row" />
              <UI.Skeleton shape="row" />
            </UI.Stack>
          )}
      </UI.SettingsContent>
    );
  }

  const name = ruleName(rule.rule, rule.label, translate);
  const hasLimit = rule.unit !== null && rule.maxThreshold !== null;
  const max = limitMax(rule);
  const savedSeconds = rule.threshold;
  const showSavedAs = rule.unit === "seconds" && savedSeconds !== null &&
    !isWholeMinutes(savedSeconds);
  const now = new Date();

  return (
    <UI.SettingsContent data-page="installation-alert-rule">
      <UI.PageHeader
        subtitle={ruleSentence(rule, translate)}
        summary={
          <UI.Switch
            checked={rule.enabled}
            disabled={props.togglePending}
            onChange={(event) => props.onToggle(event.currentTarget.checked)}
            pending={props.togglePending}
          >
            {translate(`${A}rule.on`)}
          </UI.Switch>
        }
        title={name}
        variant="split"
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
                  {translate(`${A}rule.reload`)}
                </UI.Button>
              )
              : undefined}
            tone="error"
          >
            {translate(
              props.notice === "conflict"
                ? `${A}rule.conflict`
                : `${A}saveFailed`,
            )}
          </UI.InlineNotice>
        )
        : null}
      <UI.Inline gap="spacious" variant="split">
        <UI.Stack gap="spacious">
          {hasLimit
            ? (
              <UI.SettingsSection
                title={translate(`${A}rule.limitHeading`)}
                variant="stack"
              >
                <UI.Field
                  error={props.invalid
                    ? translate(`${A}rule.limitError`, { max })
                    : undefined}
                  hint={translate(
                    rule.unit === "records"
                      ? `${A}rule.limitHelpRecords`
                      : `${A}rule.limitHelp`,
                    { max },
                  )}
                  htmlFor="alert-rule-limit"
                  label={translate(
                    rule.unit === "records"
                      ? `${A}rule.limitRecords`
                      : `${A}rule.limitLabel`,
                  )}
                >
                  <UI.TextInput
                    autoComplete="off"
                    id="alert-rule-limit"
                    inputMode="numeric"
                    invalid={props.invalid}
                    name="limit"
                    onChange={props.onChange}
                    type="text"
                    value={props.entered}
                  />
                </UI.Field>
                {props.reading === null
                  ? (
                    <UI.Text variant="muted">
                      {translate(`${A}rule.readingQuiet`)}
                    </UI.Text>
                  )
                  : <UI.Text variant="muted">{props.reading}</UI.Text>}
                {showSavedAs
                  ? (
                    <UI.Text variant="muted">
                      {translate(`${A}rule.savedAs`, { n: savedSeconds })}
                    </UI.Text>
                  )
                  : null}
              </UI.SettingsSection>
            )
            : (
              <UI.Text variant="muted">
                {props.reading ?? translate(`${A}rule.readingQuiet`)}
              </UI.Text>
            )}
          <UI.Text variant="muted">{translate(`${A}rule.recovery`)}</UI.Text>
          {hasLimit
            ? (
              <UI.Inline data-form-actions gap="standard" variant="end">
                <UI.Button
                  onClick={props.onCancel}
                  type="button"
                  variant="secondary"
                >
                  {translate(`${A}rule.cancel`)}
                </UI.Button>
                <UI.Button
                  disabled={!props.dirty || props.invalid}
                  loading={props.saving}
                  onClick={props.onSave}
                  type="button"
                >
                  {translate(`${A}rule.save`)}
                </UI.Button>
              </UI.Inline>
            )
            : null}
        </UI.Stack>
        <UI.Stack gap="spacious">
          <UI.SettingsSection
            title={translate(`${A}rule.lastHeading`)}
            variant="stack"
          >
            {props.lastFirings.length === 0
              ? (
                <UI.Text variant="muted">
                  {translate(`${A}rule.lastEmpty`)}
                </UI.Text>
              )
              : (
                <UI.Stack gap="compact" role="list">
                  {props.lastFirings.map((event) => (
                    <div key={event.id} role="listitem">
                      <UI.Text variant="strong">
                        {changedWhen(event.occurredAt, now, locale, timeZone)}
                      </UI.Text>
                      <UI.Text variant="muted">{event.text}</UI.Text>
                    </div>
                  ))}
                </UI.Stack>
              )}
            <UI.Inline gap="standard">
              <UI.Button
                onClick={props.onSeeAll}
                type="button"
                variant="secondary"
              >
                {translate(`${A}rule.seeAll`)}
              </UI.Button>
            </UI.Inline>
          </UI.SettingsSection>
        </UI.Stack>
      </UI.Inline>
    </UI.SettingsContent>
  );
}
