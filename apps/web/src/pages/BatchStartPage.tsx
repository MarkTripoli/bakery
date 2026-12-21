import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { InlineLink } from "@/components/ui/inline-link";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { RadioGroup } from "@/components/ui/radio-group";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { fieldDescription, FormField } from "../components/form-field.tsx";
import { Notice } from "../components/page-layout.tsx";
import { PageHero } from "@/components/ui/page-hero";
import { IssueEmpty, IssueNoAccess } from "./issues/issue-states.tsx";
import { useBakeryApi } from "../api/context.tsx";
import {
  batchStartableQueryOptions,
  workflowPresetsQueryOptions,
} from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { ShellActiveNavigation } from "../shell/shell-slots.tsx";
import { LeaveGuard } from "./repository-rules/leave-guard.tsx";
import {
  askedIssueIds,
  chosenIssueIds,
  type ContinueMode,
  isDirty,
  planValues,
  smallestSpend,
  START_DEFAULTS,
  startableView,
  startBody,
  type StartForm,
  timeAgo,
  unlistedIssueCount,
  validateStart,
} from "./batches/batch-display.ts";
import {
  CREATE_REFUSAL_KEY,
  type CreateRefusal,
  createRefusal,
  createRefusalPlace,
} from "./batches/batch-refusal.ts";
import { BatchBreadcrumbs } from "./batches/BatchBreadcrumbs.tsx";
import { useBatchLookups } from "./batches/use-batch-lookups.ts";
import { ChoiceRadio, TouchButton } from "./batches/batch-parts.tsx";
import { SOURCE_PRESETS } from "./issue-sources.ts";
import {
  composerLabels,
  composerSetupReasons,
  presetCopy,
} from "./task-composer-labels.ts";
import { WorkflowChoice } from "./WorkflowChoice.tsx";
import { useSpendLimits } from "./use-spend-limits.ts";
import { LoadingArea, OfflineRead } from "../shell/offline-read.tsx";

const BATCHES_PATH = "/tasks/issues/batches";

const STOP_KEYS: Readonly<Record<string, string>> = {
  IHS: "batches.start.summary.stop",
  IH: "batches.start.summary.stopIssuesHours",
  IS: "batches.start.summary.stopIssuesSpend",
  HS: "batches.start.summary.stopHoursSpend",
  I: "batches.start.summary.stopIssues",
  H: "batches.start.summary.stopHours",
  S: "batches.start.summary.stopSpend",
  "": "batches.start.summary.stopNone",
};
const NEW_BATCH_PATH = "/tasks/issues/batches/new";

/** The words the leave question uses; the guard is the repository rules' own. */
const LEAVE_COPY = {
  title: "batches.start.leave.title",
  body: "batches.start.leave.body",
  stay: "batches.start.leave.keep",
  confirm: "batches.start.leave.confirm",
} as const;

export function BatchStartPage() {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate, locale } = useI18n();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const lookups = useBatchLookups();

  // Only repositories that are taking issues can run a batch, however many there are.
  const choices = lookups.takingIssues;
  const asked = typeof search.repository === "string" ? search.repository : "";
  const preselected = choices.some((repository) => repository.id === asked)
    ? asked
    : "";

  const [typed, setTyped] = useState<StartForm>(START_DEFAULTS);
  const [presetTouched, setPresetTouched] = useState(false);
  const [workflowAsks, setWorkflowAsks] = useState(0);
  const [setupAsks, setSetupAsks] = useState(0);
  useEffect(() => {
    if (setupAsks === 0) return;
    document.getElementById("batch-workflow-setup")?.focus();
  }, [setupAsks]);
  useEffect(() => {
    if (workflowAsks === 0) return;
    document.getElementById("batch-workflow")?.focus();
  }, [workflowAsks]);
  // Until the person picks one, the repository the address named is the choice.
  const [repositoryTouched, setRepositoryTouched] = useState(false);
  const repositoryChosen = repositoryTouched ? typed.repositoryId : preselected;
  const presetDefault = lookups.presetOf(repositoryChosen) ?? "";
  const form: StartForm = {
    ...typed,
    repositoryId: repositoryChosen,
    presetId: presetTouched ? typed.presetId : presetDefault,
  };
  const [attempted, setAttempted] = useState(false);
  const [refusal, setRefusal] = useState<CreateRefusal | null>(null);
  const [left, setLeft] = useState(false);
  // Where to go once the guard has been told the form is done: moving on is not leaving a draft.
  const [moveOn, setMoveOn] = useState<
    { batchId: string } | { repository: string } | null
  >(null);
  useEffect(() => {
    if (moveOn === null || !left) return;
    void ("batchId" in moveOn
      ? navigate({
        to: "/tasks/issues/batches/$batchId",
        params: { batchId: moveOn.batchId },
      })
      : navigate({
        to: BATCHES_PATH,
        search: { repository: moveOn.repository },
      }));
  }, [moveOn, left, navigate]);

  const startable = useQuery(
    batchStartableQueryOptions(api, scope, form.repositoryId),
  );
  const presets = useQuery({
    ...workflowPresetsQueryOptions(api, scope, form.repositoryId || null),
    enabled: form.repositoryId !== "",
  });
  const chosenAvailability = presets.data?.items.find((item) =>
    item.id === form.presetId
  )?.availability;
  const setupReasons = chosenAvailability?.status === "setup_required"
    ? composerSetupReasons(
      chosenAvailability.reasons,
      "",
      chosenAvailability.minimumBudgetLimitUsd ?? null,
    )
    : [];
  const setupLabels = composerLabels(translate as never);
  const smallest = smallestSpend(startable.data);
  const [picked, setPicked] = useState<string[] | null>(null);
  const chosen = chosenIssueIds(picked ?? askedIssueIds(search.issues));
  const view = startable.data === undefined
    ? null
    : startableView(startable.data, chosen);
  const toggleIssue = (id: string, on: boolean) =>
    setPicked(
      on
        ? [...chosen.filter((other) => other !== id), id]
        : chosen.filter((other) => other !== id),
    );
  const firstIssue =
    view?.issues.find((issue) => chosen.includes(issue.externalTicketId)) ??
      view?.issues[0];

  const { limited: spendLimited, pending: spendPending } = useSpendLimits();
  const spendRequired = startable.data?.spendRequired ?? spendLimited;
  const spendUnknown = startable.data?.spendRequired === undefined &&
    spendPending;
  const entered = spendRequired ? form : { ...form, maxSpend: "" };
  const errors = validateStart(entered, smallest, spendRequired);
  const shown = attempted ? errors : {};
  const change = (patch: Partial<StartForm>) => {
    setTyped((current) => ({ ...current, ...patch }));
    setRefusal(null);
  };

  const repositoryName =
    choices.find((repository) => repository.id === form.repositoryId)?.name ??
      null;

  const start = useMutation({
    mutationKey: ["batches.create"],
    mutationFn: async () => {
      const input = startBody(entered, spendRequired, chosen);
      if (input === null) throw new Error("form is not valid");
      const result = await api.batches.create({
        organizationId: scope.organizationId as string,
        input,
        idempotencyKey: crypto.randomUUID(),
      });
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSuccess: (batch) => {
      void queryClient.invalidateQueries({ queryKey: ["protected"] });
      // The guard is told first; the effect below moves on once it has the news.
      setLeft(true);
      setMoveOn({ batchId: batch.id });
    },
    onError: (error) => {
      const refused = createRefusal(error);
      setRefusal(refused);
      if (refused === "spendLow" || refused === "spendRequired") {
        void startable.refetch();
      }
    },
  });

  /** The batch already running in the chosen repository is the newest one there. */
  const openRunning = async () => {
    const result = await api.batches.list({
      organizationId: scope.organizationId as string,
      repositoryId: form.repositoryId,
      limit: 1,
    });
    const id = result.ok ? result.data.items[0]?.id : undefined;
    setLeft(true);
    setMoveOn(
      id === undefined ? { repository: form.repositoryId } : { batchId: id },
    );
  };

  const submit = () => {
    if (spendUnknown) return;
    setAttempted(true);
    if (Object.keys(errors).length > 0) {
      if (errors.presetId !== undefined && errors.repositoryId === undefined) {
        setWorkflowAsks((count) => count + 1);
      }
      return;
    }
    if (setupReasons.length > 0) {
      setSetupAsks((count) => count + 1);
      return;
    }
    start.mutate();
  };

  const chosenPreset = SOURCE_PRESETS.find((id) => id === form.presetId) ??
    null;
  const workflowHint = repositoryChosen === ""
    ? translate("batches.start.workflow.helpNone" as never)
    : chosenPreset === "content-factory"
    ? translate("batches.start.workflow.helpContentFactory" as never, {
      repository: repositoryName ?? "",
    })
    : presetDefault === ""
    ? translate("batches.start.workflow.helpUnset" as never, {
      repository: repositoryName ?? "",
    })
    : translate("batches.start.workflow.helpSet" as never, {
      repository: repositoryName ?? "",
    });
  const dirty = isDirty(form, preselected, presetDefault) && !left;
  const refusalText = refusal === null ? null : translate(
    CREATE_REFUSAL_KEY[refusal] as never,
    { repository: repositoryName ?? "" },
  );
  const refusalAtRepository = refusal !== null &&
    createRefusalPlace(refusal) === "repository";
  const refusalAtSpend = refusal !== null &&
    createRefusalPlace(refusal) === "spend";
  /** The smallest spend when it is known, in the person's currency format. */
  const smallestText = smallest === null ? null : lookups.money(smallest);
  const spendProblem = shown.maxSpend !== undefined
    ? translate(
      shown.maxSpend as never,
      { amount: smallestText ?? "" },
    )
    : refusal === "spendRequired"
    ? translate(CREATE_REFUSAL_KEY[refusal] as never)
    : refusalAtSpend
    ? translate(
      (smallestText === null
        ? "batches.start.error.maxSpendLowNoAmount"
        : "batches.start.error.maxSpendLow") as never,
      { amount: smallestText ?? "" },
    )
    : undefined;
  const repositoryProblem = shown.repositoryId !== undefined
    ? translate(shown.repositoryId as never)
    : refusalAtRepository
    ? refusalText
    : null;

  const plan = planValues(entered, repositoryName, locale, chosen);
  const issuesPart = plan.issues === "…" ? null : translate(
    "batches.start.summary.issuesPart" as never,
    { count: Number(plan.issues) },
  );
  const hoursPart = plan.hours === "…" ? null : translate(
    "batches.start.summary.hoursPart" as never,
    { count: Number(plan.hours) },
  );
  const spendPart = plan.spend === "…" ? null : plan.spend;
  const stopKey = STOP_KEYS[
    `${issuesPart === null ? "" : "I"}${hoursPart === null ? "" : "H"}${
      spendPart === null ? "" : "S"
    }`
  ];
  const modeLabel = plan.mode === "carry_on"
    ? translate("batches.start.mode.carryOn" as never)
    : plan.mode === "ask_first"
    ? translate("batches.start.mode.askFirst" as never)
    : null;

  const numberField = (
    name: "maxIssues" | "maxHours",
    label: string,
    unit: string,
    hint: string,
    min: number,
    max: number,
  ) => (
    <FormField
      htmlFor={`batch-${name}`}
      label={label}
      hint={hint}
      error={shown[name] === undefined
        ? undefined
        : translate(shown[name] as never)}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Input
          className="w-24 pointer-coarse:h-11"
          autoComplete="off"
          id={`batch-${name}`}
          name={name}
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          step={1}
          aria-invalid={shown[name] !== undefined || undefined}
          aria-describedby={fieldDescription(
            `batch-${name}`,
            shown[name],
            hint,
          )}
          value={form[name]}
          onChange={(event) => change({ [name]: event.target.value })}
        />
        <p className="m-0 text-sm text-subtle">{unit}</p>
      </div>
    </FormField>
  );

  const startableSection = (() => {
    if (form.repositoryId === "") return null;
    if (startable.isPending) {
      return (
        <LoadingArea>
          <div
            className="flex flex-col gap-1"
            aria-busy="true"
            aria-label={translate("batches.start.startable.loading" as never)}
            data-testid="batch-startable-loading"
          >
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
          </div>
        </LoadingArea>
      );
    }
    if (startable.isError) {
      return (
        <div
          className="flex flex-col gap-1"
          data-testid="batch-startable-failed"
        >
          <p className="m-0 text-sm text-destructive" role="alert">
            {translate("batches.start.startable.failed" as never)}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <TouchButton
              variant="outline"
              onClick={() => void startable.refetch()}
            >
              {translate("batches.start.startable.retry" as never)}
            </TouchButton>
          </div>
        </div>
      );
    }
    if (view === null) return null;
    if (view.issues.length === 0) {
      return (
        <Notice
          tone="warning"
          data-testid="batch-startable-nothing"
        >
          <div className="flex flex-col gap-1">
            <p className="m-0 text-sm font-medium">
              {translate("batches.start.startable.nothing.title" as never, {
                repository: repositoryName ?? "",
              })}
            </p>
            <p className="m-0 text-sm">
              {translate("batches.start.startable.nothing.body" as never)}
            </p>
            <InlineLink
              href="/tasks/issues"
              onClick={(event) => {
                event.preventDefault();
                void navigate({
                  to: "/tasks/issues",
                  search: { choose: undefined },
                });
              }}
            >
              {translate("batches.start.startable.nothing.link" as never, {
                repository: repositoryName ?? "",
              })}
            </InlineLink>
          </div>
        </Notice>
      );
    }
    const checked = view.checkedAt === null
      ? ""
      : timeAgo(view.checkedAt, Date.now(), locale);
    return (
      <div className="flex flex-col gap-1" data-testid="batch-startable">
        <p className="m-0 text-sm font-medium" id="batch-startable-label">
          {translate("batches.start.startable.label" as never)}
        </p>
        <div
          className="flex flex-col gap-1"
          role="list"
          aria-labelledby="batch-startable-label"
        >
          {view.issues.map((issue, index) => (
            <div
              className="flex flex-wrap items-center gap-2"
              key={issue.externalTicketId}
              role="listitem"
            >
              <Checkbox
                id={`batch-issue-${issue.externalTicketId}`}
                checked={chosen.includes(issue.externalTicketId)}
                onCheckedChange={(on) =>
                  toggleIssue(issue.externalTicketId, on === true)}
                aria-label={`#${issue.number} ${
                  issue.title ??
                    translate("batches.start.startable.untitled" as never)
                }`}
              />
              <p className="m-0 text-sm text-subtle">{index + 1}.</p>
              <p className="m-0 min-w-0 flex-1 text-sm break-words">
                <InlineLink
                  href={`/tasks/issues/${issue.externalTicketId}`}
                  onClick={(event) => {
                    event.preventDefault();
                    void navigate({
                      to: "/tasks/issues/$issueId",
                      params: { issueId: issue.externalTicketId },
                    });
                  }}
                >
                  {`#${issue.number} ${
                    issue.title ??
                      translate("batches.start.startable.untitled" as never)
                  }`}
                </InlineLink>
              </p>
            </div>
          ))}
        </div>
        {unlistedIssueCount(chosen, view.issues) > 0
          ? (
            <p className="m-0 text-sm" data-testid="batch-startable-unlisted">
              {translate("batches.start.startable.unlisted" as never, {
                count: unlistedIssueCount(chosen, view.issues),
              })}
            </p>
          )
          : null}
        <p className="m-0 text-xs text-subtle">
          {translate(
            (view.more
              ? "batches.start.startable.more"
              : "batches.start.startable.checked") as never,
            { time: checked },
          )}
        </p>
      </div>
    );
  })();

  const modeOption = (
    value: ContinueMode,
    title: string,
    description: string,
  ) => <ChoiceRadio value={value} title={title} description={description} />;

  if (lookups.refused) {
    return (
      <>
        <ShellActiveNavigation id="work" />
        <BatchBreadcrumbs current={translate("batches.start.title" as never)} />
        <div className="flex flex-col gap-6" data-testid="batch-start-page">
          <PageHero title={translate("batches.start.title" as never)} />
          <IssueNoAccess page={translate("batches.title" as never)} />
        </div>
      </>
    );
  }

  if (lookups.sourcesReady && choices.length === 0) {
    return (
      <>
        <ShellActiveNavigation id="work" />
        <BatchBreadcrumbs current={translate("batches.start.title" as never)} />
        <div className="flex flex-col gap-6" data-testid="batch-start-page">
          <PageHero
            title={translate("batches.start.title" as never)}
            lead={translate("batches.start.description" as never)}
          />
          <IssueEmpty
            title={translate("batches.start.empty.title" as never)}
            body={lookups.accessSettled
              ? translate(
                (lookups.isAdmin
                  ? "batches.start.empty.description"
                  : "batches.start.empty.descriptionMember") as never,
              )
              : ""}
            action={lookups.isAdmin
              ? (
                <InlineLink
                  href="/tasks/issues/settings"
                  onClick={(event) => {
                    event.preventDefault();
                    void navigate({ to: "/tasks/issues/settings" });
                  }}
                >
                  {translate("batches.start.spend.blocked.link" as never)}
                </InlineLink>
              )
              : undefined}
          />
        </div>
      </>
    );
  }

  return (
    <>
      <ShellActiveNavigation id="work" />
      <BatchBreadcrumbs current={translate("batches.start.title" as never)} />
      <LeaveGuard
        count={dirty ? 1 : 0}
        discard={() => setLeft(true)}
        path={NEW_BATCH_PATH}
        copy={LEAVE_COPY}
      />
      <div className="flex flex-col gap-6" data-testid="batch-start-page">
        <PageHero
          title={translate("batches.start.title" as never)}
          lead={translate("batches.start.description" as never)}
        />
        {lookups.unread ? <OfflineRead /> : null}
        <div
          data-testid="batch-start-form"
          className="grid w-full max-w-155 gap-8 xl:max-w-none xl:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]"
        >
          <div className="flex min-w-0 flex-col gap-6">
            <div className="flex flex-col gap-2">
              <h2 className="m-0 text-base font-medium">
                {translate("batches.start.repository.heading" as never)}
              </h2>
              <div className="flex flex-col gap-1">
                <Label htmlFor="batch-repository" className="sr-only">
                  {translate("batches.start.repository.label" as never)}
                </Label>
                <NativeSelect
                  id="batch-repository"
                  className="min-w-64"
                  aria-describedby="batch-repository-note"
                  aria-invalid={repositoryProblem !== null || undefined}
                  value={form.repositoryId}
                  onChange={(event) => {
                    setRepositoryTouched(true);
                    setPicked([]);
                    change({ repositoryId: event.target.value });
                  }}
                >
                  <NativeSelectOption value="">
                    {translate("batches.start.repository.placeholder" as never)}
                  </NativeSelectOption>
                  {choices.map((repository) => (
                    <NativeSelectOption
                      key={repository.id}
                      value={repository.id}
                    >
                      {repository.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                <p
                  id="batch-repository-note"
                  className={repositoryProblem === null
                    ? "m-0 text-xs text-subtle"
                    : "m-0 text-xs text-destructive"}
                  role={repositoryProblem === null ? undefined : "alert"}
                >
                  {repositoryProblem ??
                    translate("batches.start.repository.help" as never)}
                </p>
                {form.repositoryId !== "" && startable.isSuccess &&
                    smallest === null && setupReasons.length === 0
                  ? (
                    <Notice tone="warning">
                      <div className="flex flex-col gap-1">
                        <p className="m-0 text-sm font-medium">
                          {translate(
                            "batches.start.spend.blocked.title" as never,
                            { repository: repositoryName ?? "" },
                          )}
                        </p>
                        <p className="m-0 text-sm">
                          {translate(
                            "batches.start.spend.blocked.body" as never,
                          )}
                        </p>
                        <InlineLink
                          href="/tasks/issues/settings"
                          onClick={(event) => {
                            event.preventDefault();
                            void navigate({ to: "/tasks/issues/settings" });
                          }}
                        >
                          {translate(
                            "batches.start.spend.blocked.link" as never,
                          )}
                        </InlineLink>
                      </div>
                    </Notice>
                  )
                  : null}
                {startableSection}
              </div>
            </div>
            <Separator />
            <div
              className="flex flex-col gap-2"
              data-testid="batch-workflow-choice"
            >
              <h2 className="m-0 text-base font-medium">
                {translate("batches.start.workflow.heading" as never)}
              </h2>
              <WorkflowChoice
                id="batch-workflow"
                label={translate("batches.start.workflow.label" as never)}
                labelHidden
                items={SOURCE_PRESETS.map((id) => ({
                  id,
                  title: presetCopy(translate, id).title,
                  description: presetCopy(translate, id).description,
                }))}
                value={form.presetId}
                onChange={(id) => {
                  setPresetTouched(true);
                  change({ presetId: id });
                }}
                placeholder={translate(
                  "batches.start.workflow.placeholder" as never,
                )}
                error={shown.presetId === undefined
                  ? undefined
                  : translate(shown.presetId as never)}
              />
              {setupReasons.length === 0 ? null : (
                <Notice
                  id="batch-workflow-setup"
                  role="none"
                  tabIndex={-1}
                  tone="warning"
                  title={setupLabels.setupHeading}
                >
                  {setupReasons.length === 1
                    ? (
                      <p className="m-0" data-reason={setupReasons[0]}>
                        {setupLabels.setupRequired[setupReasons[0]!] ??
                          setupLabels.setupUnknown}
                      </p>
                    )
                    : (
                      <ul className="m-0 flex list-disc flex-col gap-1 pl-5">
                        {setupReasons.map((reason) => (
                          <li data-reason={reason} key={reason}>
                            {setupLabels.setupRequired[reason] ??
                              setupLabels.setupUnknown}
                          </li>
                        ))}
                      </ul>
                    )}
                </Notice>
              )}
              <p className="m-0 text-xs text-subtle">
                {workflowHint}
              </p>
            </div>
            <Separator />
            <div className="flex flex-col gap-2">
              <h2 className="m-0 text-base font-medium">
                {translate("batches.start.limits.heading" as never)}
              </h2>
              <div className="flex flex-wrap items-center gap-4">
                {numberField(
                  "maxIssues",
                  translate("batches.start.limits.issues" as never),
                  translate("batches.start.limits.issuesUnit" as never),
                  translate("batches.start.limits.issuesHelp" as never),
                  1,
                  20,
                )}
                {numberField(
                  "maxHours",
                  translate("batches.start.limits.hours" as never),
                  translate("batches.start.limits.hoursUnit" as never),
                  translate("batches.start.limits.hoursHelp" as never),
                  1,
                  24,
                )}
                {spendRequired
                  ? (
                    <FormField
                      htmlFor="batch-maxSpend"
                      label={translate("batches.start.limits.spend" as never)}
                      hint={smallestText === null
                        ? translate("batches.start.limits.spendHelp" as never)
                        : translate(
                          "batches.start.limits.spendHelpFrom" as never,
                          { amount: smallestText },
                        )}
                      error={spendProblem}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="m-0 text-sm text-subtle">$</p>
                        <Input
                          className="w-28 pointer-coarse:h-11"
                          autoComplete="off"
                          id="batch-maxSpend"
                          name="maxSpend"
                          type="text"
                          inputMode="decimal"
                          aria-invalid={spendProblem !== undefined || undefined}
                          aria-describedby={fieldDescription(
                            "batch-maxSpend",
                            spendProblem,
                            true,
                          )}
                          value={form.maxSpend}
                          onChange={(event) =>
                            change({ maxSpend: event.target.value })}
                        />
                      </div>
                    </FormField>
                  )
                  : null}
              </div>
              {!spendRequired || smallestText === null ||
                  spendProblem !== undefined
                ? null
                : (
                  <p className="m-0 text-xs text-subtle">
                    {translate("batches.start.limits.smallestNote" as never, {
                      amount: smallestText,
                    })}
                  </p>
                )}
              <p className="m-0 text-sm text-subtle">
                {translate(
                  (spendRequired
                    ? "batches.start.limits.note"
                    : "batches.start.limits.noteWithoutSpend") as never,
                )}
              </p>
            </div>
            <Separator />
            <div className="flex flex-col gap-2">
              <h2 className="m-0 text-base font-medium" id="batch-mode-heading">
                {translate("batches.start.mode.heading" as never)}
              </h2>
              <RadioGroup
                className="gap-2"
                name="batch-continue-mode"
                value={form.continueMode ?? ""}
                onValueChange={(value) =>
                  change({ continueMode: value as ContinueMode })}
                aria-labelledby="batch-mode-heading"
              >
                {modeOption(
                  "carry_on",
                  translate("batches.start.mode.carryOn" as never),
                  translate("batches.start.mode.carryOnHelp" as never),
                )}
                {modeOption(
                  "ask_first",
                  translate("batches.start.mode.askFirst" as never),
                  translate("batches.start.mode.askFirstHelp" as never),
                )}
              </RadioGroup>
              {shown.continueMode === undefined
                ? null
                : (
                  <p className="m-0 text-sm text-destructive" role="alert">
                    {translate(shown.continueMode as never)}
                  </p>
                )}
            </div>
            {refusal !== null && !refusalAtRepository && !refusalAtSpend
              ? (
                <Notice
                  tone="error"
                  action={refusal === "alreadyRunning"
                    ? (
                      <TouchButton
                        variant="outline"
                        onClick={() => void openRunning()}
                      >
                        {translate("batches.start.error.openIt" as never)}
                      </TouchButton>
                    )
                    : undefined}
                >
                  {refusalText}
                </Notice>
              )
              : null}
            <div className="flex flex-wrap justify-end gap-2">
              <>
                <TouchButton
                  variant="outline"
                  disabled={start.isPending}
                  onClick={() =>
                    void navigate({
                      to: BATCHES_PATH,
                      search: { repository: undefined },
                    })}
                >
                  {translate("batches.start.cancel" as never)}
                </TouchButton>
                <TouchButton
                  variant="default"
                  disabled={start.isPending || spendUnknown}
                  aria-busy={start.isPending || undefined}
                  onClick={submit}
                >
                  {translate(
                    (start.isPending
                      ? "batches.start.submitting"
                      : "batches.start.submit") as never,
                  )}
                </TouchButton>
              </>
            </div>
          </div>
          <aside className="flex min-w-0 flex-col gap-6">
            <>
              <div className="flex flex-col gap-2" data-testid="batch-plan">
                <h2 className="m-0 text-base font-medium">
                  {translate("batches.start.summary.title" as never)}
                </h2>
                <p className="m-0 text-sm">
                  {plan.repository === null
                    ? translate(
                      "batches.start.summary.workNoRepository" as never,
                    )
                    : firstIssue !== undefined
                    ? translate("batches.start.summary.workFrom" as never, {
                      repository: plan.repository,
                      number: `#${firstIssue.number}`,
                    })
                    : translate("batches.start.summary.work" as never, {
                      repository: plan.repository,
                    })}
                </p>
                {chosenPreset === null && shown.presetId !== undefined
                  ? null
                  : (
                    <p className="m-0 text-sm">
                      {chosenPreset === null
                        ? translate(
                          "batches.start.summary.workflowUnset" as never,
                        )
                        : translate("batches.start.summary.workflow" as never, {
                          workflow: presetCopy(translate, chosenPreset).title,
                        })}
                    </p>
                  )}
                <p className="m-0 text-sm">
                  {translate(stopKey as never, {
                    issues: issuesPart,
                    hours: hoursPart,
                    spend: spendPart,
                  })}
                </p>
                {modeLabel === null && shown.continueMode !== undefined
                  ? null
                  : (
                    <p className="m-0 text-sm">
                      {modeLabel === null
                        ? translate("batches.start.summary.modeNone" as never)
                        : translate("batches.start.summary.mode" as never, {
                          mode: modeLabel,
                        })}
                    </p>
                  )}
                <p className="m-0 text-sm">
                  {translate("batches.start.summary.approvals" as never)}
                </p>
              </div>
              <div className="flex flex-col gap-2">
                <h2 className="m-0 text-base font-medium">
                  {translate("batches.start.takes.title" as never)}
                </h2>
                <p className="m-0 text-sm">
                  {translate("batches.start.takes.body" as never)}
                </p>
              </div>
            </>
          </aside>
        </div>
      </div>
    </>
  );
}
