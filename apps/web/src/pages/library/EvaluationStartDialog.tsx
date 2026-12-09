import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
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
        <UI.Text variant="muted" role="status">
          {translate("library.loading")}
        </UI.Text>
      </LoadingArea>
    )
    : loadFailed
    ? (
      <UI.InlineNotice
        tone="error"
        role="alert"
        action={
          <UI.Button type="button" variant="quiet" onClick={reload}>
            {translate("library.retry")}
          </UI.Button>
        }
      >
        {translate("library.error.description")}
      </UI.InlineNotice>
    )
    : (
      <UI.Stack gap="standard">
        {datasets.data?.truncated === true ||
            definitions.data?.truncated === true
          ? (
            <UI.InlineNotice tone="warning" role="status">
              {translate("library.evaluations.start.truncated")}
            </UI.InlineNotice>
          )
          : null}
        <UI.Combobox
          label={translate("library.evaluations.start.what")}
          required
          disabled={pending}
          value={form.subject}
          error={textOf("subject")}
          options={subjectOptions}
          onChange={(event) =>
            patch({ subject: event.target.value, version: "" })}
        />
        {offline && versionsLoading ? <OfflineRead /> : (
          <UI.Combobox
            label={translate("library.evaluations.start.version")}
            required
            disabled={pending || subject === null || versionsLoading}
            value={form.version}
            error={textOf("version")}
            options={versionOptions}
            onChange={(event) => patch({ version: event.target.value })}
          />
        )}
        <UI.Text variant="hint">
          {noVersions
            ? translate("library.evaluations.start.version.none")
            : translate("library.evaluations.start.version.hint")}
        </UI.Text>
        <UI.Stack gap="none">
          <UI.Switch checked={false} disabled onChange={() => undefined}>
            {translate("library.evaluations.start.older")}
          </UI.Switch>
          <UI.Text variant="hint">
            {translate("library.evaluations.start.older.off")}
          </UI.Text>
        </UI.Stack>
        {datasetList.length === 0
          ? (
            <UI.Stack gap="tight">
              <UI.Text variant="strong">
                {translate("library.evaluations.start.cases")}
              </UI.Text>
              <UI.Text variant="hint">
                {translate("library.evaluations.start.cases.none")}
              </UI.Text>
              {datasetError === undefined
                ? null
                : <UI.Text variant="error" role="alert">{datasetError}
                </UI.Text>}
            </UI.Stack>
          )
          : (
            <UI.Stack gap="tight">
              <UI.Combobox
                label={translate("library.evaluations.start.cases")}
                required
                disabled={pending}
                value={form.datasetId}
                error={datasetError}
                options={datasetOptions}
                onChange={(event) => patch({ datasetId: event.target.value })}
              />
              {chosenSet === undefined || !phone ? null : (
                <UI.Text
                  variant="hint"
                  data-testid="evaluation-start-set-name"
                >
                  {datasetLabel(chosenSet)}
                </UI.Text>
              )}
            </UI.Stack>
          )}
        <UI.Stack
          gap="tight"
          role="group"
          aria-label={translate("library.evaluations.start.scorers")}
        >
          <UI.Text variant="strong">
            {translate("library.evaluations.start.scorers")}
          </UI.Text>
          {everyDefinition.some(isCheck) ? null : (
            <UI.Text variant="hint">
              {translate("library.evaluations.start.scorers.none")}
            </UI.Text>
          )}
          {scorerList.map((definition) => (
            <UI.Stack gap="none" key={definition.id}>
              <UI.Checkbox
                checked={form.scorerIds.includes(definition.id)}
                disabled={pending || !isUsable(definition)}
                onChange={() =>
                  toggleScorer(definition.id)}
              >
                {definition.slug}
              </UI.Checkbox>
              <UI.Text variant="hint">{scorerHint(definition)}</UI.Text>
            </UI.Stack>
          ))}
          {scorerError === undefined
            ? null
            : <UI.Text variant="error" role="alert">{scorerError}</UI.Text>}
        </UI.Stack>
        <UI.Stack
          gap="tight"
          role="radiogroup"
          aria-label={translate("library.evaluations.start.gate")}
        >
          <UI.Text variant="strong">
            {translate("library.evaluations.start.gate")}
          </UI.Text>
          <UI.Radio
            checked={form.gate === "all"}
            disabled={pending}
            name="evaluation-start-gate"
            onChange={() => patch({ gate: "all" })}
            value="all"
          >
            {translate("library.evaluations.start.gate.all")}
          </UI.Radio>
          <UI.Radio
            checked={form.gate === "rate"}
            disabled={pending}
            name="evaluation-start-gate"
            onChange={() => patch({ gate: "rate" })}
            value="rate"
          >
            {translate("library.evaluations.start.gate.rate")}
          </UI.Radio>
          {form.gate === "rate"
            ? (
              <UI.Field
                label={translate("library.evaluations.start.rate")}
                htmlFor="evaluation-start-rate"
                error={textOf("rate")}
                width="short"
              >
                <UI.TextInput
                  id="evaluation-start-rate"
                  name="rate"
                  autoComplete="off"
                  type="text"
                  inputMode="numeric"
                  value={form.rate}
                  invalid={textOf("rate") !== undefined || undefined}
                  onChange={(value) => patch({ rate: value })}
                />
              </UI.Field>
            )
            : null}
        </UI.Stack>
        <UI.Disclosure
          summary={translate("library.evaluations.start.more")}
          defaultOpen={textOf("repeats") !== undefined ||
            textOf("stopAt") !== undefined ||
            form.repeats !== EMPTY_START_FORM.repeats ||
            entered.stopAt !== EMPTY_START_FORM.stopAt}
        >
          <UI.Stack gap="standard">
            <UI.Field
              label={translate("library.evaluations.start.repeats")}
              htmlFor="evaluation-start-repeats"
              hint={translate("library.evaluations.start.repeats.hint")}
              error={textOf("repeats")}
              width="short"
            >
              <UI.TextInput
                id="evaluation-start-repeats"
                name="repeats"
                autoComplete="off"
                type="text"
                inputMode="numeric"
                value={form.repeats}
                invalid={textOf("repeats") !== undefined || undefined}
                onChange={(value) => patch({ repeats: value })}
              />
            </UI.Field>
            {spendLimited
              ? (
                <UI.Field
                  label={translate("library.evaluations.start.stopAt")}
                  htmlFor="evaluation-start-stop-at"
                  hint={translate("library.evaluations.start.stopAt.hint")}
                  error={textOf("stopAt")}
                  width="short"
                >
                  <UI.TextInput
                    id="evaluation-start-stop-at"
                    name="stopAt"
                    autoComplete="off"
                    type="text"
                    inputMode="decimal"
                    value={form.stopAt}
                    invalid={textOf("stopAt") !== undefined || undefined}
                    onChange={(value) => patch({ stopAt: value })}
                  />
                </UI.Field>
              )
              : null}
          </UI.Stack>
        </UI.Disclosure>
        {summary === null
          ? null
          : (
            <UI.Stack gap="tight" data-testid="evaluation-start-summary">
              <UI.Text>
                {translate("library.evaluations.start.summary", {
                  total,
                  breakdown: summary,
                })}
              </UI.Text>
              {total > RUN_LIMIT
                ? (
                  <UI.Text variant="hint">
                    {translate("library.evaluations.start.summary.limit")}
                  </UI.Text>
                )
                : null}
            </UI.Stack>
          )}
        {refusal?.problem === "tooLarge"
          ? (
            <UI.InlineNotice tone="error" role="alert">
              {translate("library.evaluations.start.problem.tooLarge")}
            </UI.InlineNotice>
          )
          : null}
        {failed
          ? (
            <UI.InlineNotice tone="error" role="alert">
              {translate("library.evaluations.start.failed")}
            </UI.InlineNotice>
          )
          : null}
      </UI.Stack>
    );

  return (
    <UI.Dialog
      open
      onOpenChange={(next) => !next && !pending && onClose()}
      state={pending ? "submitting" : "open"}
      title={translate("library.evaluations.start.title")}
      variant="form"
    >
      <form
        noValidate
        data-testid="evaluation-start-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <UI.Stack gap="standard">
          {body}
          <UI.Inline gap="compact">
            <UI.Button
              variant="secondary"
              disabled={pending}
              onClick={onClose}
              type="button"
            >
              {translate("core.actions.cancel")}
            </UI.Button>
            <UI.Button
              type="submit"
              variant="primary"
              loading={pending}
              disabled={loading || loadFailed || spendPending}
            >
              {translate("library.evaluations.start.submit")}
            </UI.Button>
          </UI.Inline>
        </UI.Stack>
      </form>
    </UI.Dialog>
  );
}
