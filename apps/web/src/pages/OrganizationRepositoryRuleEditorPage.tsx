import { useQuery } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { type FormEvent, type ReactNode, useId, useRef, useState } from "react";
import type { MessageKey, Translator } from "@bakery/i18n";
import { Loader2Icon } from "lucide-react";
import { FormField, fieldDescription } from "@/components/form-field";
import {
  Breadcrumbs,
  PageHeader,
  SettingsContent,
} from "@/components/ui/page-header";
import { NoAccessState, NothingHereState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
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
  const messageId = `${id}-error`;

  if (field.kind === "choice") {
    return (
      <div className="flex flex-col gap-1">
        <p className="text-sm">{label}</p>
        <ChoiceGroup
          label={label}
          name={field.id}
          onChange={(next) => onChange(field.id, next)}
          options={field.values.map((choice) => ({
            label: choiceLabel(translate, field.id, choice),
            value: choice,
          }))}
          value={value}
        />
      </div>
    );
  }
  if (field.kind === "text" && field.multiline) {
    return (
      <FormField error={message} hint={hint} htmlFor={id} label={label}>
        <Textarea
          aria-describedby={message
            ? messageId
            : fieldDescription(id, undefined, hint)}
          aria-invalid={message ? true : undefined}
          id={id}
          name={field.id}
          onChange={(event) => onChange(field.id, event.target.value)}
          value={value}
        />
      </FormField>
    );
  }
  return (
    <FormField error={message} hint={hint} htmlFor={id} label={label}>
      <Input
        aria-describedby={message
          ? messageId
          : fieldDescription(id, undefined, hint)}
        aria-invalid={message ? true : undefined}
        autoComplete="off"
        id={id}
        inputMode={field.kind === "integer" ? "numeric" : "text"}
        name={field.id}
        onChange={(event) => onChange(field.id, event.target.value)}
        type="text"
        value={value}
      />
    </FormField>
  );
}

function ChoiceGroup(
  { label, name, onChange, options, value }: {
    label: string;
    name: string;
    onChange: (value: string) => void;
    options: readonly { label: string; value: string }[];
    value: string;
  },
) {
  return (
    <ToggleGroup
      aria-label={label}
      className="flex-wrap self-start"
      data-name={name}
      onValueChange={(next) => {
        if (next === "") return;
        onChange(next);
      }}
      type="single"
      value={value}
      variant="outline"
    >
      {options.map((option) => (
        <ToggleGroupItem key={option.value} value={option.value}>
          {option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

function SettingSwitch(
  { checked, label, name, onChange }: {
    checked: boolean;
    label: string;
    name: string;
    onChange: (checked: boolean) => void;
  },
) {
  const id = useId();
  return (
    <div className="flex items-center gap-2">
      <Switch
        checked={checked}
        id={id}
        name={name}
        onCheckedChange={onChange}
      />
      <Label htmlFor={id}>{label}</Label>
    </div>
  );
}

function RulePanel(
  { children, title }: { children: ReactNode; title: string },
) {
  return (
    <section className="flex flex-col gap-4 rounded-lg border bg-card p-4">
      <h2 className="text-base font-medium">{title}</h2>
      {children}
    </section>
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
      <div className="flex flex-col gap-4">
        <RulePanel
          title={translate("settings.repositoryRules.editor.panel.rule")}
        >
          <div className="flex flex-col gap-4">
            <SettingSwitch
              checked={enabled}
              label={translate("settings.repositoryRules.editor.enabled")}
              name="enabled"
              onChange={setEnabled}
            />
            <div className="flex flex-col gap-1">
              <p className="text-sm">
                {translate("settings.repositoryRules.editor.enforcement")}
              </p>
              <ChoiceGroup
                label={translate(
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
              <p className="text-sm text-muted-foreground">
                {translate("settings.repositoryRules.editor.modeHelp")}
              </p>
            </div>
            <SettingSwitch
              checked={canOverride}
              label={translate("settings.repositoryRules.editor.canOverride")}
              name="canOverride"
              onChange={setCanOverride}
            />
          </div>
        </RulePanel>
        {fields.length > 0
          ? (
            <RulePanel
              title={translate(
                "settings.repositoryRules.editor.panel.options",
              )}
            >
              <div className="flex flex-col gap-4">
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
              </div>
            </RulePanel>
          )
          : null}
        <p className="text-sm">
          {translate("settings.repositoryRules.editor.applyHint")}
        </p>
        <div className="flex flex-wrap items-center gap-2 justify-end">
          <Button onClick={onCancel} type="button" variant="outline">
            {translate("settings.repositoryRules.editor.cancel")}
          </Button>
          <Button disabled={!dirty} type="submit">
            {translate("settings.repositoryRules.editor.apply")}
          </Button>
        </div>
      </div>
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
        <div className="rounded-lg border bg-card p-4">
          <LoadingRows
            label={translate("settings.repositoryRules.loading")}
            rows={3}
          />
        </div>
      </LoadingArea>
    )
    : waiting && refused
    ? (
      <NoAccessState
        data-testid="org-rule-forbidden"
        size="panel"
        title={translate("settings.repositoryRules.forbidden")}
      />
    )
    : waiting && rules.isError
    ? (
      <div className="rounded-lg border bg-card" data-testid="org-rule-error">
        <LoadFailed
          action={
            <Button
              onClick={() => void rules.refetch()}
              aria-busy={rules.isFetching || undefined}
              disabled={rules.isFetching}
              type="button"
              variant="outline"
            >
              {rules.isFetching
                ? <Loader2Icon aria-hidden="true" className="animate-spin" />
                : null}
              {translate("core.actions.retry")}
            </Button>
          }
          error={rules.error}
          title={translate("settings.repositoryRules.loadError")}
        />
      </div>
    )
    : published && !ruleKey
    ? (
      <NothingHereState
        action={{
          label: translate("settings.repositoryRules.editor.back"),
          onClick: back,
        }}
        data-testid="org-rule-not-found"
        size="panel"
        title={translate("settings.repositoryRules.editor.notFound")}
      />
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
        <Breadcrumbs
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
      <SettingsContent data-testid="org-rule-editor">
        <PageHeader
          description={start && !isNew
            ? (
              <span data-testid="org-rule-summary">
                {summarize(start, translate)}
              </span>
            )
            : ruleKey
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
        {body}
        <LeaveGuard count={drafts.count} discard={drafts.discard} />
      </SettingsContent>
    </>
  );
}
