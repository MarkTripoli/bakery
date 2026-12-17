import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { BusyButton } from "./settings-kit/busy-button.tsx";
import { SwitchField } from "./settings-kit/toggle-field.tsx";
import { SettingsEmpty } from "./settings-kit/settings-empty.tsx";
import { SkeletonRows } from "./settings-kit/skeleton-rows.tsx";
import { Panel, Notice } from "@/components/page-layout";
import { FormField, fieldDescription } from "@/components/form-field";
import { SettingsContent, PageHeader } from "@/components/ui/page-header";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { changedWhen } from "../pages/library/skills-state.ts";
import {
  type EventRow,
  isWholeMinutes,
  limitMax,
  type RuleRow,
} from "./monitoring/alerts-display.ts";
import { ruleName, ruleSentence } from "./monitoring/alerts-words.ts";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";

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
      <SettingsEmpty
        headingLevel={1}
        action={
          <Button onClick={props.onBack} type="button" variant="outline">
            {translate(`${A}rule.notFound.back`)}
          </Button>
        }
        description={translate(`${A}rule.notFound.body`)}
        title={translate(`${A}rule.notFound.title`)}
      />
    );
  }
  if (state === "loading" || rule === null) {
    return (
      <SettingsContent data-page="installation-alert-rule">
        {state === "error"
          ? (
            <LoadFailed
              action={
                <Button onClick={props.onRetry} type="button" variant="outline">
                  {translate(`${A}retry`)}
                </Button>
              }
              headingLevel={1}
              title={translate(`${A}error`)}
            />
          )
          : (
            <LoadingArea page>
              <SkeletonRows rows={2} />
            </LoadingArea>
          )}
      </SettingsContent>
    );
  }

  const name = ruleName(rule.rule, rule.label, translate);
  const hasLimit = rule.unit !== null && rule.maxThreshold !== null;
  const max = limitMax(rule);
  const savedSeconds = rule.threshold;
  const showSavedAs = rule.unit === "seconds" && savedSeconds !== null &&
    !isWholeMinutes(savedSeconds);
  const now = new Date();
  const readingLine = `${props.reading ?? translate(`${A}rule.readingQuiet`)} ${
    translate(`${A}rule.recovery`)
  }`;

  return (
    <SettingsContent data-page="installation-alert-rule">
      <PageHeader
        subtitle={ruleSentence(rule, translate)}
        summary={
          <SwitchField
            checked={rule.enabled}
            disabled={props.togglePending}
            onCheckedChange={(checked) => props.onToggle(checked)}
            pending={props.togglePending}
          >
            {translate(`${A}rule.on`)}
          </SwitchField>
        }
        title={name}
        variant="split"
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
                  {translate(`${A}rule.reload`)}
                </Button>
              )
              : undefined}
            tone="error"
          >
            {translate(
              props.notice === "conflict"
                ? `${A}rule.conflict`
                : `${A}saveFailed`,
            )}
          </Notice>
        )
        : null}
      <div className="flex min-w-0 flex-wrap items-center gap-6 flex-col items-stretch lg:flex-row lg:flex-nowrap lg:items-start [&>*]:min-w-0 [&>*]:lg:flex-1">
        <div className="flex min-w-0 flex-col gap-6">
          {hasLimit
            ? (
              <Panel title={translate(`${A}rule.limitHeading`)}>
                <FormField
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
                  <Input
                    aria-describedby={fieldDescription(
                      "alert-rule-limit",
                      props.invalid
                        ? translate(`${A}rule.limitError`, { max })
                        : undefined,
                      translate(
                        rule.unit === "records"
                          ? `${A}rule.limitHelpRecords`
                          : `${A}rule.limitHelp`,
                        { max },
                      ),
                    )}
                    autoComplete="off"
                    id="alert-rule-limit"
                    inputMode="numeric"
                    aria-invalid={props.invalid || undefined}
                    name="limit"
                    onChange={(event) =>
                      props.onChange(event.currentTarget.value)}
                    type="text"
                    value={props.entered}
                    className="pointer-coarse:h-11"
                  />
                </FormField>
                <p className="m-0 break-words text-sm text-muted-foreground">
                  {readingLine}
                </p>
                {showSavedAs
                  ? (
                    <p className="m-0 break-words text-sm text-muted-foreground">
                      {translate(`${A}rule.savedAs`, { n: savedSeconds })}
                    </p>
                  )
                  : null}
              </Panel>
            )
            : (
              <p className="m-0 break-words text-sm text-muted-foreground">
                {readingLine}
              </p>
            )}
          {hasLimit
            ? (
              <div
                className="flex min-w-0 flex-wrap items-center gap-2 max-sm:flex-col max-sm:items-stretch"
                data-form-actions
              >
                <BusyButton
                  disabled={!props.dirty || props.invalid}
                  busy={props.saving}
                  onClick={props.onSave}
                  type="button"
                >
                  {translate(`${A}rule.save`)}
                </BusyButton>
                <Button onClick={props.onCancel} type="button" variant="ghost">
                  {translate(`${A}rule.cancel`)}
                </Button>
              </div>
            )
            : null}
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <Panel title={translate(`${A}rule.lastHeading`)}>
            {props.lastFirings.length === 0
              ? (
                <p className="m-0 break-words text-sm text-muted-foreground">
                  {translate(`${A}rule.lastEmpty`)}
                </p>
              )
              : (
                <div className="flex min-w-0 flex-col gap-2" role="list">
                  {props.lastFirings.map((event) => (
                    <div key={event.id} role="listitem">
                      <p className="m-0 break-words text-sm font-medium text-foreground">
                        {changedWhen(event.occurredAt, now, locale, timeZone)}
                      </p>
                      <p className="m-0 break-words text-sm text-muted-foreground">
                        {event.text}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            <div className="flex min-w-0 flex-wrap items-center gap-3 max-sm:flex-col max-sm:items-stretch">
              <Button onClick={props.onSeeAll} type="button" variant="outline">
                {translate(`${A}rule.seeAll`)}
              </Button>
            </div>
          </Panel>
        </div>
      </div>
    </SettingsContent>
  );
}
