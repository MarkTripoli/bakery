import { useQuery } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { type FormEvent, useId, useRef, useState } from "react";
import type { MessageKey, Translator } from "@bakery/i18n";
import * as UI from "@bakery/ui";
import { useBakeryApi } from "../api/context.tsx";
import { organizationRepositoryRulesQueryOptions } from "../api/query.ts";
import { failureStatus, isForbiddenFailure } from "../app/async-state.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { SETTINGS_HOME } from "../shell/breadcrumb-paths.ts";
import { ShellActiveNavigation, ShellSlot } from "../shell/shell-slots.tsx";
import { useRulesDraft } from "./repository-rules/draft.ts";
import { focusAfterPaint } from "./repository-rules/focus.ts";
import { LeaveGuard } from "./repository-rules/leave-guard.tsx";
import {
  blankEntry,
  type FieldError,
  fromForm,
  OPTION_FIELDS,
  type OptionField,
  type OptionForm,
  toForm,
} from "./repository-rules/options.ts";
import {
  isRuleKey,
  RULE_NAME,
  type RuleEntry,
  summarize,
} from "./repository-rules/presentation.ts";
import { useRulesScope } from "./repository-rules/use-rules-scope.ts";
import { LoadingRows } from "../shell/loading-rows.tsx";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";

const LIST_PAGE = "/settings/organization/repository-rules";
const MODES = ["guide", "warn", "require"] as const;
/** The fields that carry a hint line under them. */
const FIELDS_WITH_HINT = new Set([
  "types",
  "maxSubjectLength",
  "requiredSections",
  "writingGuidance",
  "allowedNumbers",
  "allowedLiterals",
  "excludedPaths",
  "checkBinding",
]);

/** The translated label of one of a field's fixed choices. */
function choiceLabel(
  translate: Translator,
  fieldId: string,
  value: string,
): string {
  return translate(
    `settings.repositoryRules.editor.option.${fieldId}.${value}` as MessageKey,
  );
}

function OptionInput(
  { error, field, form, onChange, translate }: {
    error: FieldError | undefined;
    field: OptionField;
    form: OptionForm;
    onChange: (id: string, value: string) => void;
    translate: Translator;
  },
) {
  const id = useId();
  const label = translate(
    `settings.repositoryRules.editor.option.${field.id}` as MessageKey,
  );
  const hintKey =
    `settings.repositoryRules.editor.option.${field.id}.hint` as MessageKey;
  const hint = FIELDS_WITH_HINT.has(field.id) ? translate(hintKey) : undefined;
  const value = form[field.id] ?? "";
  const message = error ? translate(error.key, error.values) : undefined;
  // The message has an id so the control can point at it: it is read on focus.
  const messageId = `${id}-error`;
  const shownMessage = message
    ? <span id={messageId}>{message}</span>
    : undefined;

  if (field.kind === "choice") {
    return (
      <UI.Stack gap="tight">
        <UI.Text>{label}</UI.Text>
        <UI.SegmentedControl
          aria-label={label}
          name={field.id}
          onChange={(next) => onChange(field.id, next)}
          options={field.values.map((choice) => ({
            label: choiceLabel(translate, field.id, choice),
            value: choice,
          }))}
          value={value}
        />
      </UI.Stack>
    );
  }
  if (field.kind === "text" && field.multiline) {
    return (
      <UI.Field
        error={shownMessage}
        hint={hint}
        htmlFor={id}
        label={label}
        state={message ? "invalid" : "default"}
        variant="textarea"
      >
        <textarea
          aria-describedby={message ? messageId : undefined}
          aria-invalid={message ? true : undefined}
          id={id}
          name={field.id}
          onChange={(event) => onChange(field.id, event.target.value)}
          value={value}
        />
      </UI.Field>
    );
  }
  return (
    <UI.Field
      error={shownMessage}
      hint={hint}
      htmlFor={id}
      label={label}
      state={message ? "invalid" : "default"}
    >
      <UI.TextInput
        autoComplete="off"
        id={id}
        inputMode={field.kind === "integer" ? "numeric" : "text"}
        invalid={Boolean(message)}
        name={field.id}
        onChange={(next) => onChange(field.id, next)}
        type="text"
        value={value}
      />
    </UI.Field>
  );
}

function RuleForm(
  { entry, isNew, onApply, onCancel }: {
    entry: RuleEntry;
    isNew: boolean;
    onApply: (entry: RuleEntry) => void;
    onCancel: () => void;
  },
) {
  const { translate } = useI18n();
  const [enabled, setEnabled] = useState(entry.enabled);
  const [mode, setMode] = useState<string>(entry.mode);
  const [canOverride, setCanOverride] = useState(!entry.locked);
  const [form, setForm] = useState<OptionForm>(() => toForm(entry));
  const [errors, setErrors] = useState<Record<string, FieldError>>({});
  const formRef = useRef<HTMLFormElement>(null);
  const fingerprint = (values: unknown) => JSON.stringify(values);
  const [initial] = useState(() =>
    fingerprint([entry.enabled, entry.mode, !entry.locked, toForm(entry)])
  );
  const dirty = isNew ||
    fingerprint([enabled, mode, canOverride, form]) !== initial;
  const fields = OPTION_FIELDS[entry.ruleKey];

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!dirty) return;
    const parsed = fromForm(entry.ruleKey, form);
    if ("errors" in parsed) {
      setErrors(parsed.errors);
      const refused = parsed.errors;
      focusAfterPaint(() =>
        Array.from(
          formRef.current?.querySelectorAll<HTMLInputElement>("[name]") ?? [],
        ).find((control) => control.name in refused)
      );
      return;
    }
    setErrors({});
    onApply(
      {
        ...entry,
        enabled,
        mode,
        locked: !canOverride,
        options: parsed.options,
      } as unknown as RuleEntry,
    );
  };

  return (
    <form noValidate onSubmit={submit} ref={formRef}>
      <UI.Stack gap="standard">
        <UI.Panel>
          <UI.PanelHead
            title={translate("settings.repositoryRules.editor.panel.rule")}
          />
          <UI.Stack>
            <UI.Switch
              checked={enabled}
              name="enabled"
              onChange={(event) => setEnabled(event.target.checked)}
            >
              {translate("settings.repositoryRules.editor.enabled")}
            </UI.Switch>
            <UI.Stack gap="tight">
              <UI.Text>
                {translate("settings.repositoryRules.editor.enforcement")}
              </UI.Text>
              <UI.SegmentedControl
                aria-label={translate(
                  "settings.repositoryRules.editor.enforcement",
                )}
                name="mode"
                onChange={setMode}
                options={MODES.map((value) => ({
                  label: translate(`settings.repositoryRules.mode.${value}`),
                  value,
                }))}
                value={mode}
              />
              <UI.Text variant="muted">
                {translate("settings.repositoryRules.editor.modeHelp")}
              </UI.Text>
            </UI.Stack>
            <UI.Switch
              checked={canOverride}
              name="canOverride"
              onChange={(event) => setCanOverride(event.target.checked)}
            >
              {translate("settings.repositoryRules.editor.canOverride")}
            </UI.Switch>
          </UI.Stack>
        </UI.Panel>
        {fields.length > 0
          ? (
            <UI.Panel>
              <UI.PanelHead
                title={translate(
                  "settings.repositoryRules.editor.panel.options",
                )}
              />
              <UI.Stack>
                {fields.map((field) => (
                  <OptionInput
                    error={errors[field.id]}
                    field={field}
                    form={form}
                    key={field.id}
                    onChange={(id, value) =>
                      setForm((current) => ({ ...current, [id]: value }))}
                    translate={translate}
                  />
                ))}
              </UI.Stack>
            </UI.Panel>
          )
          : null}
        <UI.Text variant="hint">
          {translate("settings.repositoryRules.editor.applyHint")}
        </UI.Text>
        <UI.Inline variant="end">
          <UI.Button onClick={onCancel} type="button" variant="secondary">
            {translate("settings.repositoryRules.editor.cancel")}
          </UI.Button>
          <UI.Button disabled={!dirty} type="submit">
            {translate("settings.repositoryRules.editor.apply")}
          </UI.Button>
        </UI.Inline>
      </UI.Stack>
    </form>
  );
}

export function OrganizationRepositoryRuleEditorPage() {
  const api = useBakeryApi();
  const { translate } = useI18n();
  const navigate = useNavigate();
  const { ruleKey: raw } = useParams({
    from: "/settings/organization/repository-rules/$ruleKey",
  });
  const { scope, waiting } = useRulesScope();
  const rules = useQuery(organizationRepositoryRulesQueryOptions(api, scope));
  const published = rules.isSuccess ? rules.data : undefined;
  const drafts = useRulesDraft(scope, published?.revision, published?.entries);
  const ruleKey = isRuleKey(raw) ? raw : null;
  const refused = rules.isError &&
    (isForbiddenFailure(rules.error) || failureStatus(rules.error) === 404);

  const existing = ruleKey && published
    ? published.entries.find((entry) => entry.ruleKey === ruleKey)
    : undefined;
  const start = ruleKey && published
    ? drafts.draft?.edited[ruleKey] ?? existing ?? blankEntry(ruleKey)
    : null;
  const isNew = Boolean(ruleKey && published && !existing);
  const name = ruleKey ? translate(RULE_NAME[ruleKey]) : "";
  const back = () => void navigate({ to: LIST_PAGE });

  const body = waiting && rules.isPending
    ? (
      <LoadingArea page>
        <UI.Panel>
          <LoadingRows
            label={translate("settings.repositoryRules.loading")}
            rows={3}
          />
        </UI.Panel>
      </LoadingArea>
    )
    : waiting && refused
    ? (
      <UI.Panel data-testid="org-rule-forbidden">
        <UI.EmptyState
          layout="centered"
          title={translate("settings.repositoryRules.forbidden")}
          variant="filtered"
        />
      </UI.Panel>
    )
    : waiting && rules.isError
    ? (
      <UI.Panel data-testid="org-rule-error">
        <LoadFailed
          action={
            <UI.Button
              loading={rules.isFetching}
              onClick={() => void rules.refetch()}
              type="button"
              variant="secondary"
            >
              {translate("core.actions.retry")}
            </UI.Button>
          }
          error={rules.error}
          layout="centered"
          title={translate("settings.repositoryRules.loadError")}
        />
      </UI.Panel>
    )
    : published && !ruleKey
    ? (
      <UI.Panel data-testid="org-rule-not-found">
        <UI.EmptyState
          action={
            <UI.Button onClick={back} type="button" variant="secondary">
              {translate("settings.repositoryRules.editor.back")}
            </UI.Button>
          }
          layout="centered"
          title={translate("settings.repositoryRules.editor.notFound")}
        />
      </UI.Panel>
    )
    : start
    ? (
      <RuleForm
        entry={start}
        isNew={isNew}
        key={`${start.ruleKey}:${drafts.draft ? "draft" : "published"}`}
        onApply={(entry) => {
          drafts.apply(entry);
          back();
        }}
        onCancel={back}
      />
    )
    : null;

  return (
    <>
      <ShellActiveNavigation id="settings" />
      <ShellSlot name="breadcrumbs">
        <UI.Breadcrumbs
          aria-label={translate("shell.navigation.breadcrumb")}
          items={[
            {
              href: SETTINGS_HOME,
              label: translate("shell.states.settingsTitle"),
            },
            {
              href: LIST_PAGE,
              label: translate("shell.navigation.repositoryRules"),
            },
            ...(ruleKey ? [{ label: name }] : []),
          ]}
        />
      </ShellSlot>
      <UI.SettingsContent data-testid="org-rule-editor">
        <UI.PageHeader
          description={ruleKey
            ? undefined
            : translate("settings.repositoryRules.description")}
          flush
          title={ruleKey
            ? translate(
              isNew
                ? "settings.repositoryRules.editor.addTitle"
                : "settings.repositoryRules.editor.title",
              { rule: name },
            )
            : translate("settings.repositoryRules.title")}
          variant="list"
        />
        {start && !isNew
          ? (
            <UI.Text data-testid="org-rule-summary" variant="muted">
              {summarize(start, translate)}
            </UI.Text>
          )
          : null}
        {body}
        <LeaveGuard count={drafts.count} discard={drafts.discard} />
      </UI.SettingsContent>
    </>
  );
}
