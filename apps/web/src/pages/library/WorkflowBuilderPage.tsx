import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  BookIcon,
  CircleCheckIcon,
  CircleXIcon,
  FlaskConicalIcon,
  LoaderCircleIcon,
  RotateCcwIcon,
} from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { LoadFailedState } from "@/components/states";
import {
  effectiveAccessQueryOptions,
  workflowQueryOptions,
  workflowStepOutputsQueryOptions,
  workflowVersionsQueryOptions,
} from "../../api/query.ts";
import type {
  WorkflowTestRunInput,
  WorkflowTestRunResponse,
  WorkflowVersionResponse,
} from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { asyncKindForError, failureStatus } from "../../app/async-state.ts";
import { focusAfterPaint } from "../../app/focus.ts";
import { NoAccess, useAccessRefusal } from "../../app/no-access.tsx";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useShellViewport } from "../../app/responsive.ts";
import { RouterLink } from "../../app/router-link.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LoadFailed, LoadingArea } from "../../shell/offline-read.tsx";
import { ShellSlot } from "../../shell/shell-slots.tsx";
import {
  builderActionOf,
  builderBase,
  builderDefinition,
  type BuilderStep,
  builderStepsOf,
  type BuilderTrigger,
  type BuilderValue,
  FINISHED_OUTCOME,
  HAND_TRIGGER,
  moveStep,
  newBuilderStep,
  pickableStepsBefore,
  stepResultsOf,
  tallyOf,
  withoutStep,
  withValue,
  workflowProblemsOf,
} from "./builder-draft.ts";
import type { Say } from "./builder-labels.ts";
import {
  AddStep,
  BuilderPicker,
  type PickerKind,
  StepCard,
  TriggerCard,
} from "./BuilderFlow.tsx";
import {
  BuilderPanel,
  type FieldChoices,
  type FieldFocus,
  fieldInputId,
  PANEL_TITLE_ID,
  type PanelTarget,
} from "./BuilderPanel.tsx";
import { problemSentence } from "./editor-validation.ts";

const TRIGGER_TARGET = "@trigger";

type BuilderState = Readonly<{
  trigger: BuilderTrigger | null;
  steps: readonly BuilderStep[];
}>;

type FinishedRun = Readonly<{
  run: WorkflowTestRunResponse;
  key: string;
  steps: readonly BuilderStep[];
}>;

function sourceVersion(
  items: readonly WorkflowVersionResponse[],
  activeVersionId: string | null,
): WorkflowVersionResponse | null {
  return items.find((item) => item.status === "draft") ??
    items.find((item) => item.id === activeVersionId) ??
    items[0] ??
    null;
}

function testRunDefinition(
  definition: Record<string, unknown>,
): WorkflowTestRunInput["definition"] {
  return definition as WorkflowTestRunInput["definition"];
}

export function WorkflowBuilderPage(
  { workflowId }: Readonly<{ workflowId: string }>,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate } = useI18n();
  const say: Say = translate;
  const viewport = useShellViewport();
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const canEdit = access.data?.role === "admin";
  const workflow = useQuery(workflowQueryOptions(api, scope, workflowId));
  const versions = useQuery(
    workflowVersionsQueryOptions(api, scope, workflowId),
  );

  const source = useMemo(
    () =>
      sourceVersion(
        versions.data?.items ?? [],
        workflow.data?.activeVersionId ?? null,
      ),
    [versions.data, workflow.data?.activeVersionId],
  );
  const read = useMemo(
    () =>
      versions.data === undefined
        ? undefined
        : builderStepsOf(source?.normalizedSpec),
    [versions.data, source],
  );
  const base = useMemo(
    () =>
      builderBase(source?.normalizedSpec, {
        name: workflow.data?.name ?? "",
        description: workflow.data?.description ?? null,
      }),
    [source, workflow.data?.name, workflow.data?.description],
  );

  const [draft, setDraft] = useState<BuilderState | null>(null);
  useEffect(() => {
    if (draft !== null || read === undefined || read === null) return;
    setDraft({ trigger: read.length > 0 ? HAND_TRIGGER : null, steps: read });
  }, [draft, read]);
  const steps = draft?.steps ?? [];
  const trigger = draft?.trigger ?? null;
  const setSteps = (next: readonly BuilderStep[]) =>
    setDraft((now) => ({ trigger: now?.trigger ?? null, steps: next }));

  const [selected, setSelected] = useState<string | null>(null);
  const [picker, setPicker] = useState<PickerKind | null>(null);
  const [focus, setFocus] = useState<FieldFocus | null>(null);
  const [pickingFor, setPickingFor] = useState<string | null>(null);
  const [lastRun, setLastRun] = useState<FinishedRun | null>(null);
  const focusGoesToField = useRef(false);

  const definition = useMemo(
    () => builderDefinition(base, steps),
    [base, steps],
  );
  const definitionKey = useMemo(() => JSON.stringify(definition), [definition]);

  const testRun = useMutation({
    mutationKey: ["workflowTestRuns.create"],
    mutationFn: async (
      sent: Readonly<{
        definition: Record<string, unknown>;
        key: string;
        steps: readonly BuilderStep[];
      }>,
    ): Promise<FinishedRun> => {
      const result = await api.testRunWorkflow({
        organizationId: scope.organizationId as string,
        input: { definition: testRunDefinition(sent.definition) },
        idempotencyKey: crypto.randomUUID(),
      });
      if (!result.ok) throw result.error;
      return { run: result.data, key: sent.key, steps: sent.steps };
    },
    onSuccess: setLastRun,
  });
  const running = testRun.isPending;
  const startRun = () =>
    testRun.mutate({ definition, key: definitionKey, steps });

  const pickingIndex = steps.findIndex((step) => step.id === pickingFor);
  const earlier = useMemo(
    () => pickingIndex <= 0 ? [] : steps.slice(0, pickingIndex),
    [steps, pickingIndex],
  );
  const earlierDefinition = useMemo(
    () => builderDefinition(base, earlier),
    [base, earlier],
  );
  const outputs = useQuery({
    ...workflowStepOutputsQueryOptions(
      api,
      scope,
      JSON.stringify(earlierDefinition),
      testRunDefinition(earlierDefinition),
    ),
    enabled: pickingFor !== null && earlier.length > 0 &&
      scope.organizationId !== null,
  });
  const choices = useMemo<FieldChoices>(() => {
    if (pickingFor === null || earlier.length === 0) return { state: "none" };
    if (outputs.isError) {
      return { state: "failed", onRetry: () => void outputs.refetch() };
    }
    if (outputs.data === undefined) return { state: "loading" };
    if (
      outputs.data.outcome === "invalid" &&
      outputs.data.declaredOutputs.length === 0
    ) {
      return { state: "invalid" };
    }
    const offered = pickableStepsBefore(
      outputs.data.declaredOutputs,
      steps,
      pickingFor,
    );
    return offered.length === 0
      ? { state: "noFields" }
      : { state: "ready", steps: offered };
  }, [pickingFor, earlier.length, outputs, steps]);

  const results = useMemo(
    () => lastRun === null ? null : stepResultsOf(lastRun.run, lastRun.steps),
    [lastRun],
  );
  const stale = lastRun !== null && lastRun.key !== definitionKey;

  const failure = workflow.error ?? versions.error;
  const status = failureStatus(failure);
  const refuses = useAccessRefusal();
  const forbidden = failure !== null && refuses(failure);
  const missing = !forbidden && workflow.data === undefined && status === 404;
  const offline = asyncKindForError(failure) === "offline";
  const neverArrived = workflow.data === undefined ||
    versions.data === undefined;
  const loadFailed = !forbidden && !missing && !offline && neverArrived &&
    failure !== null;
  const loading = !forbidden && !missing && !offline && !loadFailed &&
    (neverArrived || (draft === null && read !== null));
  const unsupported = !loading && !loadFailed && read === null;
  const ready = !forbidden && !missing && !offline && !loadFailed &&
    !loading && !unsupported && draft !== null;
  const fetching = workflow.isFetching || versions.isFetching;
  const reload = () => {
    void workflow.refetch();
    void versions.refetch();
  };

  const revealPanel = () => {
    if (viewport === "desktop") return;
    focusAfterPaint(() => document.getElementById(PANEL_TITLE_ID));
  };
  const select = (id: string) => {
    setSelected(id);
    setFocus(null);
    revealPanel();
  };
  const selectField = (stepId: string, field: string) => {
    setSelected(stepId);
    setFocus({ field, request: Date.now() });
  };
  const pickTrigger = () => {
    setDraft((now) => ({ trigger: HAND_TRIGGER, steps: now?.steps ?? [] }));
    setPicker(null);
    setSelected(TRIGGER_TARGET);
    focusAfterPaint(() =>
      document.querySelector<HTMLElement>("[data-testid='builder-add-step']")
    );
  };
  const pickStep = (uses: string) => {
    const step = newBuilderStep(uses, steps);
    setSteps([...steps, step]);
    setPicker(null);
    setSelected(step.id);
    const first = builderActionOf(uses)?.fields[0];
    if (first !== undefined) {
      focusGoesToField.current = true;
      focusAfterPaint(() =>
        document.getElementById(fieldInputId(step.id, first.name))
      );
    }
  };
  const closeFocus = (event: Event) => {
    if (!focusGoesToField.current) return;
    focusGoesToField.current = false;
    event.preventDefault();
  };
  const changeValue = (stepId: string, field: string, value: BuilderValue) =>
    setSteps(withValue(steps, stepId, field, value));
  const move = (stepId: string, by: -1 | 1) =>
    setSteps(moveStep(steps, stepId, by));
  const remove = (stepId: string) => {
    setSteps(withoutStep(steps, stepId));
    setSelected(null);
    focusAfterPaint(() =>
      document.querySelector<HTMLElement>("[data-testid='builder-add-step']")
    );
  };

  const selectedStep = steps.find((step) => step.id === selected);
  const target: PanelTarget = selected === TRIGGER_TARGET && trigger !== null
    ? { kind: "trigger" }
    : selectedStep === undefined
    ? { kind: "none" }
    : { kind: "step", step: selectedStep };

  const breadcrumbs = (
    <ShellSlot name="breadcrumbs">
      <Breadcrumb aria-label={say("shell.navigation.breadcrumb")}>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink href="/library">
              {say("library.title")}
            </BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbLink href={`/library/workflows/${workflowId}`}>
              {workflow.data?.name ?? say("library.builder.title")}
            </BreadcrumbLink>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
    </ShellSlot>
  );

  const openEditor = (
    <RouterLink
      params={{ workflowId }}
      to="/library/workflows/$workflowId/edit"
      variant="button"
    >
      {say("library.builder.openEditor")}
    </RouterLink>
  );

  const runLabel = running
    ? (
      <>
        <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
        {say("library.builder.testRunning")}
      </>
    )
    : (
      <>
        <FlaskConicalIcon aria-hidden="true" />
        {say("library.builder.testRun")}
      </>
    );
  const runButton = steps.length === 0
    ? (
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <span data-testid="builder-test-run-empty" tabIndex={0}>
              <Button disabled type="button">{runLabel}</Button>
            </span>
          </TooltipTrigger>
          <TooltipContent>
            {say("library.builder.testRun.emptyWhy")}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    )
    : (
      <Button
        aria-busy={running || undefined}
        className="pointer-coarse:h-11"
        data-testid="builder-test-run"
        disabled={running}
        onClick={startRun}
        type="button"
      >
        {runLabel}
      </Button>
    );

  const actions = ready
    ? (
      <div className="flex flex-wrap items-center gap-2">
        {openEditor}
        {runButton}
      </div>
    )
    : loading
    ? <Skeleton className="motion-reduce:animate-none h-9 w-40" />
    : null;

  const runNotice = (() => {
    if (!ready) return null;
    if (testRun.isError && !running) {
      return (
        <Alert data-run-notice="error" variant="destructive">
          <CircleXIcon aria-hidden="true" />
          <AlertDescription className="flex flex-wrap items-center gap-3 text-destructive">
            <span>{say("library.builder.run.error")}</span>
            <Button
              onClick={startRun}
              size="sm"
              type="button"
              variant="outline"
            >
              <RotateCcwIcon aria-hidden="true" />
              {say("library.builder.run.again")}
            </Button>
          </AlertDescription>
        </Alert>
      );
    }
    if (lastRun === null || results === null || running) return null;
    if (stale) {
      return (
        <Alert data-run-notice="stale" role="status">
          <RotateCcwIcon aria-hidden="true" />
          <AlertDescription className="flex flex-wrap items-center gap-3">
            <span>{say("library.builder.run.stale")}</span>
            <Button
              onClick={startRun}
              size="sm"
              type="button"
              variant="outline"
            >
              {say("library.builder.run.again")}
            </Button>
          </AlertDescription>
        </Alert>
      );
    }
    const tally = tallyOf(results);
    const passed = lastRun.run.outcome === FINISHED_OUTCOME &&
      tally.failed === 0;
    const problems = workflowProblemsOf(lastRun.run, lastRun.steps);
    const engine = lastRun.run.engineError;
    return (
      <Alert
        data-run-notice={passed ? "passed" : "failed"}
        role="status"
        variant={passed ? "default" : "destructive"}
      >
        {passed
          ? <CircleCheckIcon aria-hidden="true" className="text-success" />
          : <CircleXIcon aria-hidden="true" />}
        <AlertDescription
          className={passed ? "text-foreground" : "text-destructive"}
        >
          <p className="m-0">
            {passed
              ? say("library.builder.run.passed")
              : say("library.builder.run.failed", {
                passed: tally.passed,
                failed: tally.failed,
              })}
          </p>
          {problems.map((code, index) => (
            <p className="m-0" key={`${code}-${index}`}>
              {problemSentence(code)}
            </p>
          ))}
          {engine === null ? null : (
            <p className="m-0">
              {say("library.builder.run.engineError", {
                message: engine.message,
              })}
            </p>
          )}
        </AlertDescription>
      </Alert>
    );
  })();

  const notices = ready
    ? (
      <div className="flex flex-col gap-2" data-ui-region="builder-notices">
        <p className="m-0 text-sm text-muted-foreground">
          {say("library.builder.testRun.note")}
        </p>
        {access.data === undefined || canEdit ? null : (
          <p
            className="m-0 text-sm text-foreground/70"
            data-builder-read-only=""
          >
            {say("library.builder.readOnly")}
          </p>
        )}
        {runNotice}
      </div>
    )
    : null;

  const pickerFor = (kind: PickerKind) => (
    <BuilderPicker
      kind={kind}
      onClose={() => setPicker(null)}
      onPick={kind === "triggers" ? pickTrigger : pickStep}
      say={say}
    />
  );

  const body = forbidden
    ? <NoAccess page={say("library.title")} />
    : missing
    ? (
      <Empty className="gap-4 p-8 md:p-8" role="alert">
        <EmptyHeader>
          <EmptyTitle>{say("library.builder.notFound.title")}</EmptyTitle>
          <EmptyDescription>
            {say("library.builder.notFound.description")}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
    : offline
    ? (
      <LoadFailedState
        description={say("library.builder.offline.description")}
        scene="offline"
        title={say("library.builder.offline.title")}
      />
    )
    : loadFailed
    ? (
      <LoadFailed
        action={
          <Button
            aria-busy={fetching}
            disabled={fetching}
            onClick={reload}
            type="button"
            variant="outline"
          >
            {say("library.retry")}
          </Button>
        }
        description={say("library.builder.loadFailed.description")}
        error={failure}
        title={say("library.builder.loadFailed.title")}
      />
    )
    : loading
    ? (
      <LoadingArea page>
        <span aria-busy="true" className="sr-only" role="status">
          {say("library.builder.loading")}
        </span>
        <div
          className="flex flex-col gap-6 lg:flex-row lg:items-start"
          data-ui-region="builder-surface"
        >
          <div className="mx-auto flex w-full max-w-(--layout-measure-prose) flex-col gap-6">
            {[0, 1, 2].map((row) => (
              <Skeleton
                className="motion-reduce:animate-none h-24 w-full rounded-xl"
                key={row}
              />
            ))}
          </div>
          <Skeleton className="motion-reduce:animate-none h-40 w-full rounded-xl lg:w-80 xl:w-96" />
        </div>
      </LoadingArea>
    )
    : unsupported
    ? (
      <Empty className="gap-4 p-8 md:p-8" data-state="unsupported">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <BookIcon aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>{say("library.builder.unsupported.title")}</EmptyTitle>
          <EmptyDescription>
            {say("library.builder.unsupported.description")}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>{openEditor}</EmptyContent>
      </Empty>
    )
    : (
      <div
        className="flex flex-col gap-6 lg:flex-row lg:items-start"
        data-state={steps.length === 0 && trigger === null ? "empty" : "draft"}
        data-ui-region="builder-surface"
      >
        <section
          aria-label={say("library.builder.flow")}
          className="flex min-w-0 flex-1 justify-center"
          data-ui-region="builder-flow"
        >
          <div className="flex w-full max-w-(--layout-measure-prose) flex-col items-center">
            <ol className="m-0 flex w-full list-none flex-col items-center p-0">
              <TriggerCard
                canEdit={canEdit}
                onCloseFocus={closeFocus}
                onPickerChange={(open) => setPicker(open ? "triggers" : null)}
                onSelect={() => select(TRIGGER_TARGET)}
                picker={pickerFor("triggers")}
                pickerOpen={picker === "triggers"}
                say={say}
                selected={selected === TRIGGER_TARGET}
                trigger={trigger}
              />
              {steps.map((step) => (
                <StepCard
                  key={step.id}
                  onChip={(field) => selectField(step.id, field)}
                  onSelect={() => select(step.id)}
                  result={results?.get(step.id)}
                  running={running}
                  say={say}
                  selected={selected === step.id}
                  stale={stale}
                  step={step}
                  steps={steps}
                />
              ))}
            </ol>
            {trigger === null ? null : (
              <AddStep
                disabled={!canEdit || running}
                onCloseFocus={closeFocus}
                onOpenChange={(open) => setPicker(open ? "steps" : null)}
                open={picker === "steps"}
                picker={pickerFor("steps")}
                say={say}
              />
            )}
          </div>
        </section>
        <BuilderPanel
          canEdit={canEdit && !running}
          choices={choices}
          focus={focus}
          onChange={changeValue}
          onChoicesOpen={(stepId, open) => setPickingFor(open ? stepId : null)}
          onClose={() => setSelected(null)}
          onMove={move}
          onRemove={remove}
          say={say}
          steps={steps}
          target={target}
        />
      </div>
    );

  return (
    <>
      <div className="flex flex-col gap-2" data-ui-region="builder-head">
        <p
          className="m-0 text-xs tracking-(--tracking-eyebrow) text-muted-foreground uppercase"
          data-testid="builder-eyebrow"
        >
          {say("library.builder.eyebrow")}
        </p>
        <PageHeader
          actions={actions}
          flush
          heroActions
          title={workflow.data?.name ??
            (loading
              ? <Skeleton className="motion-reduce:animate-none h-4 w-full" />
              : say("library.builder.title"))}
          variant="list"
        />
        {notices}
      </div>
      {breadcrumbs}
      {body}
    </>
  );
}
