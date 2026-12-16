import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon, XIcon } from "lucide-react";
import { fieldDescription, FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { ArtifactNotice } from "../ArtifactPublish.tsx";
import type {
  EvaluationBatch,
  EvaluationDefinition,
} from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  agentVersionsQueryOptions,
  evaluationDatasetsQueryOptions,
  evaluationDefinitionsQueryOptions,
  libraryAgentsQueryOptions,
  libraryWorkflowsQueryOptions,
  workflowVersionsQueryOptions,
} from "../../api/query.ts";
import { failureStatus } from "../../app/async-state.ts";
import { useShellViewport } from "../../app/responsive.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  LoadingArea,
  OfflineRead,
  useOffline,
} from "../../shell/offline-read.tsx";
import {
  createInput,
  EMPTY_START_FORM,
  isCheck,
  isUsable,
  measurementCount,
  repeatsOf,
  RUN_LIMIT,
  type StartField,
  type StartForm,
  startFormFrom,
  type StartProblem,
  startProblems,
  startRefusal,
  subjectOf,
  subjectValue,
  summaryFactors,
} from "./evaluations-start.ts";
import { workflowTitle } from "./built-in-names.ts";
import { useSpendLimits } from "../use-spend-limits.ts";

type Refusal = { readonly field: StartField; readonly problem: StartProblem };

function SelectField(
  { id, label, value, error, disabled, options, onChange }: Readonly<{
    id: string;
    label: string;
    value: string;
    error: string | undefined;
    disabled: boolean;
    options: readonly { readonly value: string; readonly label: string }[];
    onChange: (value: string) => void;
  }>,
) {
  return (
    <FormField label={label} htmlFor={id} error={error} required>
      <NativeSelect
        aria-describedby={fieldDescription(id, error, undefined)}
        aria-invalid={error ? true : undefined}
        className="w-full"
        disabled={disabled}
        id={id}
        onChange={(event) => onChange(event.currentTarget.value)}
        required
        value={value}
      >
        {options.map((option) => (
          <NativeSelectOption key={option.value} value={option.value}>
            {option.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </FormField>
  );
}

function ShortTextField(
  { id, name, label, hint, error, inputMode, value, onChange }: Readonly<{
    id: string;
    name: string;
    label: string;
    hint?: string;
    error: string | undefined;
    inputMode: "numeric" | "decimal";
    value: string;
    onChange: (value: string) => void;
  }>,
) {
  return (
    <FormField label={label} htmlFor={id} hint={hint} error={error}>
      <Input
        aria-describedby={fieldDescription(id, error, hint)}
        aria-invalid={error !== undefined || undefined}
        autoComplete="off"
        className="max-w-xs"
        id={id}
        inputMode={inputMode}
        name={name}
        onChange={(event) => onChange(event.currentTarget.value)}
        type="text"
        value={value}
      />
    </FormField>
  );
}

export function EvaluationStartDialog(
  { onClose, from }: {
    readonly onClose: () => void;
    readonly from?: EvaluationBatch;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const phone = useShellViewport() === "phone";
  const { translate, locale, timeZone } = useI18n();
  const offline = useOffline();
  const { limited: spendLimited, pending: spendPending } = useSpendLimits();
  const organizationId = scope.organizationId as string;
  const workflows = useQuery(libraryWorkflowsQueryOptions(api, scope));
  const agents = useQuery(libraryAgentsQueryOptions(api, scope));
  const datasets = useQuery(evaluationDatasetsQueryOptions(api, scope));
  const definitions = useQuery(evaluationDefinitionsQueryOptions(api, scope));
  const [form, setForm] = useState<StartForm>(EMPTY_START_FORM);
  const [seeded, setSeeded] = useState(from === undefined);
  const [tried, setTried] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [failed, setFailed] = useState(false);
  const key = useRef<string | null>(null);
  const subject = subjectOf(form.subject);
  const ready = Boolean(scope.organizationId);
  const workflowVersions = useQuery({
    ...workflowVersionsQueryOptions(api, scope, subject?.id ?? ""),
    enabled: ready && subject?.kind === "workflow",
  });
  const agentVersions = useQuery({
    ...agentVersionsQueryOptions(api, scope, subject?.id ?? ""),
    enabled: ready && subject?.kind === "agent",
  });
  const versionsRead = subject?.kind === "agent"
    ? agentVersions
    : workflowVersions;

  const create = useMutation({
    mutationKey: ["evaluationBatches.create"],
    mutationFn: async (input: ReturnType<typeof createInput>) => {
      key.current ??= crypto.randomUUID();
      const made = await api.createEvaluationBatch({
        organizationId,
        input,
        idempotencyKey: key.current,
      });
      if (!made.ok) throw made.error;
      await api.runEvaluationBatch({
        organizationId,
        id: made.data.id,
        idempotencyKey: crypto.randomUUID(),
      });
      return made.data;
    },
  });
  const pending = create.isPending;

  const everyDefinition = definitions.data?.items ?? [];
  const usable = everyDefinition.filter(isUsable);
  if (
    !seeded && from !== undefined && datasets.data !== undefined &&
    definitions.data !== undefined
  ) {
    setSeeded(true);
    setForm(startFormFrom(from, datasets.data.items, usable));
  }
  const entered = spendLimited ? form : { ...form, stopAt: "" };
  const problems = startProblems(entered, usable);
  const patch = (next: Partial<StartForm>) => {
    setForm((current) => ({ ...current, ...next }));
    setRefusal(null);
    setFailed(false);
  };
  const toggleScorer = (id: string) =>
    patch({
      scorerIds: form.scorerIds.includes(id)
        ? form.scorerIds.filter((entry) => entry !== id)
        : [...form.scorerIds, id],
    });

  const textOf = (field: StartField): string | undefined => {
    const problem = refusal?.field === field && refusal.problem !== "tooLarge"
      ? refusal.problem
      : tried
      ? problems[field]
      : undefined;
    if (problem === undefined) return undefined;
    if (
      problem === "chooseScorer" && everyDefinition.every((d) => !isCheck(d))
    ) {
      return translate("library.evaluations.start.problem.noChecks");
    }
    return translate(`library.evaluations.start.problem.${problem}`);
  };

  const submit = async () => {
    if (spendPending) return;
    setTried(true);
    setFailed(false);
    if (Object.keys(problems).length > 0) return;
    try {
      const made = await create.mutateAsync(createInput(entered));
      key.current = null;
      void queryClient.invalidateQueries({ queryKey: ["protected"] });
      void navigate({
        to: "/library/evaluations/$batchId",
        params: { batchId: made.id },
      });
    } catch (error) {
      const status = failureStatus(error);
      if (status !== null && status < 500) key.current = null;
      const fresh = status === 404
        ? await Promise.all([datasets.refetch(), definitions.refetch()])
        : null;
      const found = startRefusal(error, {
        datasetId: form.datasetId,
        scorerIds: form.scorerIds,
        knownDatasetIds: (fresh?.[0].data?.items ?? datasets.data?.items ?? [])
          .map((dataset) => dataset.id),
        knownScorerIds: (fresh?.[1].data?.items ?? everyDefinition)
          .map((definition) => definition.id),
      });
      if (found.field === null) {
        setFailed(true);
        return;
      }
      setRefusal({ field: found.field, problem: found.problem });
      if (found.field === "stopAt" && !spendLimited) {
        void queryClient.invalidateQueries({ queryKey: ["protected"] });
      }
      if (found.reload) {
        patch(
          found.field === "scorers" ? { scorerIds: [] } : { datasetId: "" },
        );
        setRefusal({ field: found.field, problem: found.problem });
        void queryClient.invalidateQueries({ queryKey: ["protected"] });
      }
    }
  };

  const when = (iso: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone }).format(
      new Date(iso),
    );
  const subjectOptions = [
    {
      value: "",
      label: translate("library.evaluations.start.what.choose"),
    },
    ...(workflows.data?.items ?? []).map((workflow) => ({
      value: subjectValue({ kind: "workflow", id: workflow.id }),
      label: translate("library.evaluations.start.what.workflow", {
        name: workflowTitle(translate, workflow),
      }),
    })),
    ...(agents.data?.items ?? []).map((agent) => ({
      value: subjectValue({ kind: "agent", id: agent.id }),
      label: translate("library.evaluations.start.what.agent", {
        name: agent.name,
      }),
    })),
  ];
  const revisions = subject === null ? [] : (versionsRead.data?.items ?? [])
    .filter((version) =>
      !("status" in version) || version.status === "published"
    )
    .map((version) => version.revision)
    .sort((left, right) => right - left);
  const versionsLoading = subject !== null && versionsRead.isPending;
  const versionOptions = subject === null
    ? [{
      value: "",
      label: translate("library.evaluations.start.version.first"),
    }]
    : versionsLoading
    ? [{
      value: "",
      label: translate("library.evaluations.start.version.loading"),
    }]
    : [
      {
        value: "",
        label: translate("library.evaluations.start.version.choose"),
      },
      ...revisions.map((revision) => ({
        value: String(revision),
        label: translate("library.evaluations.start.version.option", {
          version: revision,
        }),
      })),
    ];
  const noVersions = subject !== null && versionsRead.isSuccess &&
    revisions.length === 0;
  const datasetList = datasets.data?.items ?? [];
  const datasetLabel = (dataset: (typeof datasetList)[number]) =>
    translate("library.evaluations.start.cases.option", {
      name: dataset.name,
      count: dataset.cases.length,
      date: when(dataset.createdAt),
    });
  const datasetOptions = [
    {
      value: "",
      label: translate("library.evaluations.start.cases.choose"),
    },
    ...datasetList.map((dataset) => ({
      value: dataset.id,
      label: datasetLabel(dataset),
    })),
  ];
  const chosenSet = datasetList.find((dataset) =>
    dataset.id === form.datasetId
  );
  const counts = {
    cases: chosenSet?.cases.length ?? 0,
    scorers: form.scorerIds.length,
    repeats: repeatsOf(form) ?? 1,
  };
  const total = measurementCount(counts);
  const summary = chosenSet !== undefined && counts.scorers > 0
    ? summaryFactors(counts)
      .map((factor) =>
        translate(`library.evaluations.start.summary.${factor.id}`, {
          count: factor.count,
        })
      )
      .reduce((left, right) =>
        translate("library.evaluations.start.summary.join", { left, right })
      )
    : null;
  const scorerList = [...everyDefinition].sort((left, right) =>
    Number(isCheck(right)) - Number(isCheck(left)) ||
    left.slug.localeCompare(right.slug)
  );
  const scorerHint = (definition: EvaluationDefinition) =>
    !isCheck(definition)
      ? translate("library.evaluations.start.scorers.model")
      : !definition.enabled
      ? translate("library.evaluations.start.scorers.off")
      : translate("library.evaluations.start.scorers.check", {
        revision: definition.revision,
      });

  const loading = workflows.isPending || agents.isPending ||
    datasets.isPending || definitions.isPending;
  const loadFailed = workflows.isError || agents.isError || datasets.isError ||
    definitions.isError;
  const reload = () => {
    void workflows.refetch();
    void agents.refetch();
    void datasets.refetch();
    void definitions.refetch();
  };
  const scorerError = textOf("scorers");
  const datasetError = textOf("dataset");

  const body = loading
    ? (
      <LoadingArea>
        <p className="text-sm text-foreground/70" role="status">
          {translate("library.loading")}
        </p>
      </LoadingArea>
    )
    : loadFailed
    ? (
      <ArtifactNotice
        tone="error"
        action={
          <Button type="button" variant="ghost" onClick={reload}>
            {translate("library.retry")}
          </Button>
        }
      >
        {translate("library.error.description")}
      </ArtifactNotice>
    )
    : (
      <div className="flex flex-col gap-4">
        {datasets.data?.truncated === true ||
            definitions.data?.truncated === true
          ? (
            <ArtifactNotice tone="warning">
              {translate("library.evaluations.start.truncated")}
            </ArtifactNotice>
          )
          : null}
        <SelectField
          id="evaluation-start-subject"
          label={translate("library.evaluations.start.what")}
          disabled={pending}
          value={form.subject}
          error={textOf("subject")}
          options={subjectOptions}
          onChange={(value) => patch({ subject: value, version: "" })}
        />
        {offline && versionsLoading ? <OfflineRead /> : (
          <SelectField
            id="evaluation-start-version"
            label={translate("library.evaluations.start.version")}
            disabled={pending || subject === null || versionsLoading}
            value={form.version}
            error={textOf("version")}
            options={versionOptions}
            onChange={(value) => patch({ version: value })}
          />
        )}
        <p className="text-xs text-foreground/70">
          {noVersions
            ? translate("library.evaluations.start.version.none")
            : translate("library.evaluations.start.version.hint")}
        </p>
        <div className="flex flex-col">
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={false} disabled />
            {translate("library.evaluations.start.older")}
          </label>
          <p className="text-xs text-foreground/70">
            {translate("library.evaluations.start.older.off")}
          </p>
        </div>
        {datasetList.length === 0
          ? (
            <div className="flex flex-col gap-1">
              <p className="text-sm font-medium">
                {translate("library.evaluations.start.cases")}
              </p>
              <p className="text-xs text-foreground/70">
                {translate("library.evaluations.start.cases.none")}
              </p>
              {datasetError === undefined
                ? null
                : (
                  <p className="text-xs text-destructive" role="alert">
                    {datasetError}
                  </p>
                )}
            </div>
          )
          : (
            <div className="flex flex-col gap-1">
              <SelectField
                id="evaluation-start-cases"
                label={translate("library.evaluations.start.cases")}
                disabled={pending}
                value={form.datasetId}
                error={datasetError}
                options={datasetOptions}
                onChange={(value) => patch({ datasetId: value })}
              />
              {chosenSet === undefined || !phone ? null : (
                <p
                  className="text-xs text-foreground/70"
                  data-testid="evaluation-start-set-name"
                >
                  {datasetLabel(chosenSet)}
                </p>
              )}
            </div>
          )}
        <div
          className="flex flex-col gap-1"
          role="group"
          aria-label={translate("library.evaluations.start.scorers")}
        >
          <p className="text-sm font-medium">
            {translate("library.evaluations.start.scorers")}
          </p>
          {everyDefinition.some(isCheck)
            ? null
            : (
              <p className="text-xs text-foreground/70">
                {translate("library.evaluations.start.scorers.none")}
              </p>
            )}
          {scorerList.map((definition) => (
            <div className="flex flex-col" key={definition.id}>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={form.scorerIds.includes(definition.id)}
                  disabled={pending || !isUsable(definition)}
                  onCheckedChange={() =>
                    toggleScorer(definition.id)}
                />
                {definition.slug}
              </label>
              <p className="text-xs text-foreground/70">
                {scorerHint(definition)}
              </p>
            </div>
          ))}
          {scorerError === undefined
            ? null
            : (
              <p className="text-xs text-destructive" role="alert">
                {scorerError}
              </p>
            )}
        </div>
        <RadioGroup
          className="flex flex-col gap-1"
          aria-label={translate("library.evaluations.start.gate")}
          disabled={pending}
          name="evaluation-start-gate"
          onValueChange={(value) =>
            patch({ gate: value === "rate" ? "rate" : "all" })}
          value={form.gate}
        >
          <p className="text-sm font-medium">
            {translate("library.evaluations.start.gate")}
          </p>
          <label className="flex items-center gap-2 text-sm">
            <RadioGroupItem value="all" />
            {translate("library.evaluations.start.gate.all")}
          </label>
          <label className="flex items-center gap-2 text-sm">
            <RadioGroupItem value="rate" />
            {translate("library.evaluations.start.gate.rate")}
          </label>
          {form.gate === "rate"
            ? (
              <ShortTextField
                id="evaluation-start-rate"
                name="rate"
                label={translate("library.evaluations.start.rate")}
                error={textOf("rate")}
                inputMode="numeric"
                value={form.rate}
                onChange={(value) => patch({ rate: value })}
              />
            )
            : null}
        </RadioGroup>
        <Collapsible
          defaultOpen={textOf("repeats") !== undefined ||
            textOf("stopAt") !== undefined ||
            form.repeats !== EMPTY_START_FORM.repeats ||
            entered.stopAt !== EMPTY_START_FORM.stopAt}
        >
          <CollapsibleTrigger className="group flex items-center gap-2 rounded-md py-1 text-left text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11">
            <ChevronRightIcon
              aria-hidden="true"
              className="size-4 shrink-0 group-data-[state=open]:rotate-90"
            />
            {translate("library.evaluations.start.more")}
          </CollapsibleTrigger>
          <CollapsibleContent className="flex flex-col gap-4 pt-2">
            <ShortTextField
              id="evaluation-start-repeats"
              name="repeats"
              label={translate("library.evaluations.start.repeats")}
              hint={translate("library.evaluations.start.repeats.hint")}
              error={textOf("repeats")}
              inputMode="numeric"
              value={form.repeats}
              onChange={(value) => patch({ repeats: value })}
            />
            {spendLimited
              ? (
                <ShortTextField
                  id="evaluation-start-stop-at"
                  name="stopAt"
                  label={translate("library.evaluations.start.stopAt")}
                  hint={translate("library.evaluations.start.stopAt.hint")}
                  error={textOf("stopAt")}
                  inputMode="decimal"
                  value={form.stopAt}
                  onChange={(value) => patch({ stopAt: value })}
                />
              )
              : null}
          </CollapsibleContent>
        </Collapsible>
        {summary === null ? null : (
          <div
            className="flex flex-col gap-1"
            data-testid="evaluation-start-summary"
          >
            <p className="text-sm">
              {translate("library.evaluations.start.summary", {
                total,
                breakdown: summary,
              })}
            </p>
            {total > RUN_LIMIT
              ? (
                <p className="text-xs text-foreground/70">
                  {translate("library.evaluations.start.summary.limit")}
                </p>
              )
              : null}
          </div>
        )}
        {refusal?.problem === "tooLarge"
          ? (
            <ArtifactNotice tone="error">
              {translate("library.evaluations.start.problem.tooLarge")}
            </ArtifactNotice>
          )
          : null}
        {failed
          ? (
            <ArtifactNotice tone="error">
              {translate("library.evaluations.start.failed")}
            </ArtifactNotice>
          )
          : null}
      </div>
    );

  const closeIfIdle = (next: boolean) => {
    if (!next && !pending) onClose();
  };

  return (
    <Dialog open onOpenChange={closeIfIdle}>
      <DialogContent
        aria-busy={pending || undefined}
        aria-describedby={undefined}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
        showCloseButton={false}
      >
        <DialogHeader className="flex-row items-center justify-between gap-2">
          <DialogTitle>
            {translate("library.evaluations.start.title")}
          </DialogTitle>
          <Button
            aria-label={translate("core.actions.close")}
            disabled={pending}
            onClick={() => closeIfIdle(false)}
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <XIcon aria-hidden="true" />
          </Button>
        </DialogHeader>
        <form
          noValidate
          data-testid="evaluation-start-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="flex flex-col gap-4">
            {body}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                disabled={pending}
                onClick={onClose}
                type="button"
              >
                {translate("core.actions.cancel")}
              </Button>
              <Button
                type="submit"
                aria-busy={pending || undefined}
                disabled={pending || loading || loadFailed || spendPending}
              >
                {translate("library.evaluations.start.submit")}
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
