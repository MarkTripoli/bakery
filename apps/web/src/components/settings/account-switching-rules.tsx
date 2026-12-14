import { type FormEvent, type ReactNode, useId, useState } from "react";
import {
  type AccountSwitchingRule,
  BEHAVIOUR_RULE_CONDITIONS,
  type BehaviourRuleCondition,
} from "@bakery/contracts/behaviour-rules";
import type { MessageKey } from "@bakery/i18n";
import { LockIcon, PlusIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import type { AsyncKind } from "../../app/async-state.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  draftOf,
  type DraftProblem,
  draftProblems,
  effectOf,
  newDraft,
  RULE_EFFECTS,
  type RuleDraft,
  type RuleEffect,
  ruleOf,
  setAside,
} from "../../pages/account-switching/model.ts";

export type AccountSwitchingOutcome =
  | "idle"
  | "saved"
  | "changed"
  | "forbidden"
  | "failed";

export type AccountSwitchingRulesProps = {
  readonly async: AsyncKind | null;
  readonly canEdit: boolean;
  readonly rules: readonly AccountSwitchingRule[];
  readonly unsaved: boolean;
  readonly outcome: AccountSwitchingOutcome;
  readonly pending: boolean;
  readonly onPut: (rule: AccountSwitchingRule) => void;
  readonly onRemove: (id: string) => void;
  readonly onSave: () => void;
  readonly onReload: () => void;
};

const CONDITION_KEYS: Readonly<Record<BehaviourRuleCondition, MessageKey>> = {
  usage_limit_reached: "settings.accountSwitching.condition.usageLimitReached",
  rate_limited: "settings.accountSwitching.condition.rateLimited",
  credential_invalid: "settings.accountSwitching.condition.credentialInvalid",
  provider_unavailable:
    "settings.accountSwitching.condition.providerUnavailable",
};

const EFFECT_KEYS: Readonly<Record<RuleEffect, MessageKey>> = {
  stay: "settings.accountSwitching.effect.stay",
  organizationApiKey: "settings.accountSwitching.effect.organizationApiKey",
  requesterSubscription:
    "settings.accountSwitching.effect.requesterSubscription",
  organizationThenRequester:
    "settings.accountSwitching.effect.organizationThenRequester",
  requesterThenOrganization:
    "settings.accountSwitching.effect.requesterThenOrganization",
};

const CHOICE_KEYS: Readonly<Record<RuleEffect, MessageKey>> = {
  stay: "settings.accountSwitching.choice.stay",
  organizationApiKey: "settings.accountSwitching.choice.organizationApiKey",
  requesterSubscription:
    "settings.accountSwitching.choice.requesterSubscription",
  organizationThenRequester:
    "settings.accountSwitching.choice.organizationThenRequester",
  requesterThenOrganization:
    "settings.accountSwitching.choice.requesterThenOrganization",
};

const PROBLEM_KEYS: Readonly<Record<DraftProblem, MessageKey>> = {
  whenRequired: "settings.accountSwitching.dialog.whenRequired",
  pipelineRequired: "settings.accountSwitching.dialog.pipelineRequired",
};

const PIPELINE_KEY_LIMIT = 128;

function useConditionList() {
  const { locale, translate } = useI18n();
  const either = new Intl.ListFormat(locale, { type: "disjunction" });
  return (conditions: readonly BehaviourRuleCondition[]) =>
    either.format(
      conditions.map((condition) => translate(CONDITION_KEYS[condition])),
    );
}

function useRuleSentence() {
  const { translate } = useI18n();
  const conditionList = useConditionList();
  return (rule: AccountSwitchingRule) =>
    translate("settings.accountSwitching.rule.sentence", {
      conditions: conditionList(rule.when),
      effect: translate(EFFECT_KEYS[effectOf(rule)]),
    });
}

function Notice(
  { action, children, title, tone = "information", ...props }: {
    readonly title: ReactNode;
    readonly children?: ReactNode;
    readonly action?: ReactNode;
    readonly tone?: "information" | "error";
    readonly "data-testid"?: string;
  },
) {
  return (
    <Alert
      className="box-border flex flex-wrap items-center justify-between gap-3"
      role={tone === "error" ? "alert" : "status"}
      variant={tone === "error" ? "destructive" : "default"}
      {...props}
    >
      <div className="flex min-w-0 flex-1 basis-64 flex-col gap-0.5">
        <AlertTitle>{title}</AlertTitle>
        {children === undefined
          ? null
          : <AlertDescription>{children}</AlertDescription>}
      </div>
      {action}
    </Alert>
  );
}

function RuleRow(
  { canEdit, onEdit, onRemove, rule, rules }: {
    readonly rule: AccountSwitchingRule;
    readonly rules: readonly AccountSwitchingRule[];
    readonly canEdit: boolean;
    readonly onEdit: () => void;
    readonly onRemove: () => void;
  },
) {
  const { translate } = useI18n();
  const sentence = useRuleSentence()(rule);
  const conditionList = useConditionList();
  const lost = setAside(rules, rule);
  return (
    <li
      className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between"
      data-testid="account-switching-rule"
    >
      <div className="flex min-w-0 flex-col gap-2">
        <p className="m-0 text-sm font-medium wrap-anywhere">{sentence}</p>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs text-muted-foreground">
          <Badge
            className="max-w-full"
            variant={rule.scope.level === "organization"
              ? "secondary"
              : "outline"}
          >
            <span className="truncate">
              {rule.scope.level === "organization"
                ? translate("settings.accountSwitching.scope.organization")
                : translate("settings.accountSwitching.scope.pipeline", {
                  pipeline: rule.scope.pipeline,
                })}
            </span>
          </Badge>
          {rule.locked
            ? (
              <>
                <Badge variant="outline">
                  <LockIcon aria-hidden="true" />
                  {translate("settings.accountSwitching.locked")}
                </Badge>
                <span>{translate("settings.accountSwitching.lockedHint")}</span>
              </>
            )
            : null}
        </div>
        {lost === null ? null : (
          <p
            className="m-0 text-xs text-muted-foreground wrap-anywhere"
            data-testid="account-switching-set-aside"
          >
            {translate(
              lost.by === "lock"
                ? "settings.accountSwitching.rule.lockWins"
                : "settings.accountSwitching.rule.otherRuleWins",
              { conditions: conditionList(lost.conditions) },
            )}
          </p>
        )}
      </div>
      {canEdit
        ? (
          <div className="flex shrink-0 gap-1">
            <Button
              aria-label={translate("settings.accountSwitching.editLabel", {
                rule: sentence,
              })}
              className="pointer-coarse:h-11"
              onClick={onEdit}
              size="sm"
              type="button"
              variant="ghost"
            >
              {translate("settings.accountSwitching.edit")}
            </Button>
            <Button
              aria-label={translate("settings.accountSwitching.removeLabel", {
                rule: sentence,
              })}
              className="pointer-coarse:h-11"
              onClick={onRemove}
              size="sm"
              type="button"
              variant="ghost"
            >
              {translate("settings.accountSwitching.remove")}
            </Button>
          </div>
        )
        : null}
    </li>
  );
}

function RuleDialog(
  { adding, initial, onClose, onPut }: {
    readonly initial: RuleDraft;
    readonly adding: boolean;
    readonly onClose: () => void;
    readonly onPut: (rule: AccountSwitchingRule) => void;
  },
) {
  const { translate } = useI18n();
  const id = useId();
  const [draft, setDraft] = useState(initial);
  const [checked, setChecked] = useState(false);
  const problems = checked ? draftProblems(draft) : [];
  const whenProblem = problems.includes("whenRequired");
  const pipelineProblem = problems.includes("pipelineRequired");
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setChecked(true);
    if (draftProblems(draft).length > 0) return;
    onPut(ruleOf(draft));
    onClose();
  };
  const toggle = (condition: BehaviourRuleCondition, on: boolean) =>
    setDraft((held) => ({
      ...held,
      when: on
        ? [...held.when, condition]
        : held.when.filter((kept) => kept !== condition),
    }));
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
    >
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto font-sans"
        data-testid="account-switching-dialog"
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle className="text-base">
            {translate(
              adding
                ? "settings.accountSwitching.dialog.addTitle"
                : "settings.accountSwitching.dialog.editTitle",
            )}
          </DialogTitle>
          <DialogDescription>
            {translate("settings.accountSwitching.dialog.description")}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-5"
          id={`${id}-form`}
          noValidate
          onSubmit={submit}
        >
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${id}-level`}>
              {translate("settings.accountSwitching.dialog.appliesTo")}
            </Label>
            <NativeSelect
              className="w-full"
              id={`${id}-level`}
              onChange={(event) => {
                const level = event.target.value === "pipeline"
                  ? "pipeline"
                  : "organization";
                setDraft((held) => ({ ...held, level }));
              }}
              value={draft.level}
            >
              <NativeSelectOption value="organization">
                {translate("settings.accountSwitching.dialog.everyPipeline")}
              </NativeSelectOption>
              <NativeSelectOption value="pipeline">
                {translate("settings.accountSwitching.dialog.onePipeline")}
              </NativeSelectOption>
            </NativeSelect>
          </div>
          {draft.level === "pipeline"
            ? (
              <div className="flex flex-col gap-2">
                <Label htmlFor={`${id}-pipeline`}>
                  {translate("settings.accountSwitching.dialog.pipeline")}
                </Label>
                <Input
                  aria-describedby={`${id}-pipeline-hint`}
                  aria-invalid={pipelineProblem || undefined}
                  autoComplete="off"
                  className="box-border pointer-coarse:h-11"
                  id={`${id}-pipeline`}
                  maxLength={PIPELINE_KEY_LIMIT}
                  onChange={(event) => {
                    const pipeline = event.target.value;
                    setDraft((held) => ({ ...held, pipeline }));
                  }}
                  value={draft.pipeline}
                />
                <p
                  className={pipelineProblem
                    ? "m-0 text-sm text-destructive"
                    : "m-0 text-sm text-muted-foreground"}
                  id={`${id}-pipeline-hint`}
                  role={pipelineProblem ? "alert" : undefined}
                >
                  {translate(
                    pipelineProblem
                      ? PROBLEM_KEYS.pipelineRequired
                      : "settings.accountSwitching.dialog.pipelineHint",
                  )}
                </p>
              </div>
            )
            : null}
          <fieldset
            aria-describedby={whenProblem ? `${id}-when-problem` : undefined}
            className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0"
          >
            <legend className="mb-3 p-0 text-sm leading-none font-medium">
              {translate("settings.accountSwitching.dialog.when")}
            </legend>
            {BEHAVIOUR_RULE_CONDITIONS.map((condition) => (
              <div
                className="flex items-center gap-2.5 pointer-coarse:min-h-11"
                key={condition}
              >
                <Checkbox
                  aria-invalid={whenProblem || undefined}
                  checked={draft.when.includes(condition)}
                  id={`${id}-${condition}`}
                  onCheckedChange={(on) => toggle(condition, on === true)}
                />
                <Label
                  className="leading-snug font-normal"
                  htmlFor={`${id}-${condition}`}
                >
                  {translate(CONDITION_KEYS[condition])}
                </Label>
              </div>
            ))}
            {whenProblem
              ? (
                <p
                  className="m-0 text-sm text-destructive"
                  id={`${id}-when-problem`}
                  role="alert"
                >
                  {translate(PROBLEM_KEYS.whenRequired)}
                </p>
              )
              : null}
          </fieldset>
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${id}-effect`}>
              {translate("settings.accountSwitching.dialog.then")}
            </Label>
            <NativeSelect
              className="w-full"
              id={`${id}-effect`}
              onChange={(event) => {
                const effect = RULE_EFFECTS.find((known) =>
                  known === event.target.value
                );
                if (effect) setDraft((held) => ({ ...held, effect }));
              }}
              value={draft.effect}
            >
              {RULE_EFFECTS.map((effect) => (
                <NativeSelectOption key={effect} value={effect}>
                  {translate(CHOICE_KEYS[effect])}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          {draft.level === "organization"
            ? (
              <div className="flex items-start gap-2.5">
                <Checkbox
                  aria-describedby={`${id}-lock-hint`}
                  checked={draft.locked}
                  className="mt-0.5"
                  id={`${id}-lock`}
                  onCheckedChange={(on) =>
                    setDraft((held) => ({ ...held, locked: on === true }))}
                />
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${id}-lock`}>
                    {translate("settings.accountSwitching.dialog.lock")}
                  </Label>
                  <p
                    className="m-0 text-sm text-muted-foreground"
                    id={`${id}-lock-hint`}
                  >
                    {translate("settings.accountSwitching.dialog.lockHint")}
                  </p>
                </div>
              </div>
            )
            : null}
        </form>
        <DialogFooter>
          <Button
            className="pointer-coarse:h-11"
            onClick={onClose}
            type="button"
            variant="outline"
          >
            {translate("core.actions.cancel")}
          </Button>
          <Button
            className="pointer-coarse:h-11"
            form={`${id}-form`}
            type="submit"
          >
            {translate(
              adding
                ? "settings.accountSwitching.dialog.add"
                : "settings.accountSwitching.dialog.update",
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Unavailable(
  { kind, onReload }: {
    readonly kind: Exclude<AsyncKind, "loading">;
    readonly onReload: () => void;
  },
) {
  const { translate } = useI18n();
  if (kind === "forbidden") {
    return (
      <Notice
        data-testid="account-switching-forbidden"
        title={translate("settings.accountSwitching.forbidden.title")}
      >
        {translate("settings.accountSwitching.forbidden.description")}
      </Notice>
    );
  }
  if (kind === "empty") {
    return (
      <Notice title={translate("organizationSettings.empty.title")}>
        {translate("organizationSettings.empty.description")}
      </Notice>
    );
  }
  return (
    <Notice
      action={
        <Button
          className="text-foreground"
          onClick={onReload}
          size="sm"
          type="button"
          variant="outline"
        >
          {translate("core.actions.retry")}
        </Button>
      }
      data-testid="account-switching-load-error"
      title={translate("settings.accountSwitching.loadFailed.title")}
      tone="error"
    >
      {translate(
        kind === "offline" || kind === "reconnecting"
          ? "settings.accountSwitching.loadFailed.offline"
          : "settings.accountSwitching.loadFailed.description",
      )}
    </Notice>
  );
}

export function AccountSwitchingRules(
  {
    async,
    canEdit,
    onPut,
    onReload,
    onRemove,
    onSave,
    outcome,
    pending,
    rules,
    unsaved,
  }: AccountSwitchingRulesProps,
) {
  const { translate } = useI18n();
  const [editing, setEditing] = useState<
    Readonly<{ draft: RuleDraft; adding: boolean }> | null
  >(null);
  const add = () =>
    setEditing({ draft: newDraft(crypto.randomUUID()), adding: true });
  const settled = async === null;
  return (
    <div
      className="mx-auto box-border flex w-full max-w-3xl flex-col gap-6 px-4 py-6 font-sans text-foreground antialiased sm:px-6"
      data-testid="account-switching-rules"
    >
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <h1
            className="m-0 text-xl font-semibold tracking-tight outline-none"
            tabIndex={-1}
          >
            {translate("settings.accountSwitching.title")}
          </h1>
          <p className="m-0 text-sm text-foreground/70">
            {translate("settings.accountSwitching.description")}
          </p>
        </div>
        {settled && canEdit && rules.length > 0
          ? (
            <Button
              className="pointer-coarse:h-11"
              onClick={add}
              type="button"
              variant="outline"
            >
              <PlusIcon aria-hidden="true" data-icon="inline-start" />
              {translate("settings.accountSwitching.add")}
            </Button>
          )
          : null}
      </header>
      {async === "loading"
        ? (
          <div
            aria-busy="true"
            aria-label={translate("settings.async.loading")}
            className="flex flex-col gap-3"
            data-testid="account-switching-loading"
            role="status"
          >
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        )
        : async !== null
        ? <Unavailable kind={async} onReload={onReload} />
        : (
          <>
            {canEdit ? null : (
              <Notice
                data-testid="account-switching-read-only"
                title={translate("settings.accountSwitching.readOnly")}
              />
            )}
            {outcome === "changed"
              ? (
                <Notice
                  action={
                    <Button
                      className="text-foreground"
                      onClick={onReload}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      {translate("settings.async.reload")}
                    </Button>
                  }
                  data-testid="account-switching-changed"
                  title={translate("settings.accountSwitching.changed.title")}
                  tone="error"
                >
                  {translate("settings.accountSwitching.changed.description")}
                </Notice>
              )
              : null}
            {outcome === "failed" || outcome === "forbidden"
              ? (
                <Notice
                  data-testid="account-switching-save-error"
                  title={translate(
                    outcome === "forbidden"
                      ? "settings.accountSwitching.readOnly"
                      : "settings.accountSwitching.saveFailed.title",
                  )}
                  tone="error"
                >
                  {translate(
                    "settings.accountSwitching.saveFailed.description",
                  )}
                </Notice>
              )
              : null}
            {rules.length === 0
              ? (
                <div
                  className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border px-6 py-10 text-center"
                  data-testid="account-switching-empty"
                >
                  <h2 className="m-0 text-base font-medium">
                    {translate("settings.accountSwitching.empty.title")}
                  </h2>
                  <p className="m-0 max-w-prose text-sm text-balance text-foreground/70">
                    {translate("settings.accountSwitching.empty.description")}
                  </p>
                  {canEdit
                    ? (
                      <Button
                        className="pointer-coarse:h-11"
                        onClick={add}
                        type="button"
                      >
                        <PlusIcon aria-hidden="true" data-icon="inline-start" />
                        {translate("settings.accountSwitching.add")}
                      </Button>
                    )
                    : null}
                </div>
              )
              : (
                <div className="flex flex-col gap-2">
                  <ul className="m-0 flex list-none flex-col divide-y divide-border rounded-xl border border-border bg-card p-0">
                    {rules.map((rule) => (
                      <RuleRow
                        canEdit={canEdit}
                        key={rule.id}
                        onEdit={() =>
                          setEditing({ draft: draftOf(rule), adding: false })}
                        onRemove={() => onRemove(rule.id)}
                        rule={rule}
                        rules={rules}
                      />
                    ))}
                  </ul>
                  <p className="m-0 text-sm text-foreground/70">
                    {translate("settings.accountSwitching.default")}
                  </p>
                </div>
              )}
            {canEdit
              ? (
                <div className="flex flex-wrap items-center justify-end gap-3">
                  <span
                    className="text-sm text-foreground/70"
                    data-testid="account-switching-save-state"
                    role="status"
                  >
                    {unsaved
                      ? translate("settings.accountSwitching.unsaved")
                      : outcome === "saved"
                      ? translate("settings.accountSwitching.saved")
                      : null}
                  </span>
                  <Button
                    aria-busy={pending || undefined}
                    className="pointer-coarse:h-11"
                    disabled={!unsaved || pending || outcome === "changed"}
                    onClick={onSave}
                    type="button"
                  >
                    {translate("settings.accountSwitching.save")}
                  </Button>
                </div>
              )
              : null}
          </>
        )}
      {editing === null ? null : (
        <RuleDialog
          adding={editing.adding}
          initial={editing.draft}
          key={editing.draft.id}
          onClose={() => setEditing(null)}
          onPut={onPut}
        />
      )}
    </div>
  );
}
