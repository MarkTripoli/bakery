import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { IconGlyph } from "@/components/icon-glyph";
import { useBakeryApi } from "../api/context.tsx";
import {
  repositoryEffectiveRulesQueryOptions,
  runChecksQueryOptions,
  taskQueryOptions,
} from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { RouterLink } from "../app/router-link.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { FingerprintRow } from "./FingerprintRow.tsx";
import {
  compareRules,
  type RulesComparison,
  type RunRulesFacts,
  runRulesFacts,
} from "./run-rules.ts";
import { LoadingArea } from "../shell/offline-read.tsx";

export type RunRulesModel =
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "forbidden" }>
  | Readonly<{ kind: "error"; retry: () => void }>
  | Readonly<{ kind: "noFixedPolicy"; repositoryId: string | null }>
  | Readonly<{ kind: "notRecorded"; repositoryId: string | null }>
  | Readonly<{
    kind: "recorded";
    facts: RunRulesFacts;
    comparison: RulesComparison;
    repositoryId: string | null;
  }>;

export function useRunRules(
  { taskId, runId, enabled }: Readonly<{
    taskId: string;
    runId: string;
    enabled: boolean;
  }>,
): RunRulesModel {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const checks = useQuery({
    ...runChecksQueryOptions(api, scope, runId),
    enabled: enabled && Boolean(scope.organizationId),
  });
  const task = useQuery({
    ...taskQueryOptions(api, scope, taskId),
    enabled: enabled && Boolean(scope.organizationId),
  });
  const repositoryId = task.data?.repositoryId ?? null;
  const rules = useQuery({
    ...repositoryEffectiveRulesQueryOptions(api, scope, repositoryId ?? ""),
    enabled: enabled && repositoryId !== null && Boolean(scope.organizationId),
  });
  if (checks.isError) {
    const failure = checks.error;
    return failure.kind === "problem" && failure.problem.status === 403
      ? { kind: "forbidden" }
      : { kind: "error", retry: () => void checks.refetch() };
  }
  if (!checks.data) return { kind: "loading" };
  const facts = runRulesFacts(checks.data.items);
  if (facts.rules.length === 0) {
    return rules.data?.hasFixedPolicy === false
      ? { kind: "noFixedPolicy", repositoryId }
      : { kind: "notRecorded", repositoryId };
  }
  return {
    kind: "recorded",
    facts,
    comparison: compareRules(facts, rules.data?.digest),
    repositoryId,
  };
}

function RulesLink(
  { repositoryId, children }: Readonly<{
    repositoryId: string;
    children: string;
  }>,
) {
  return (
    <RouterLink
      params={{ repositoryId }}
      to="/projects/repositories/$repositoryId/rules"
    >
      {children}
    </RouterLink>
  );
}

export function RunRulesChangedNotice(
  { model, onShowDetails }: Readonly<{
    model: RunRulesModel;
    onShowDetails: () => void;
  }>,
) {
  const { translate: t } = useI18n();
  if (model.kind !== "recorded" || model.comparison !== "changed") return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p
        className="text-sm text-muted-foreground"
        data-testid="run-rules-changed-notice"
      >
        {t("tasks.run.rules.changedNotice")}
      </p>
      <Button onClick={onShowDetails} type="button" variant="ghost" size="sm">
        {t("tasks.run.rules.showDetails")}
      </Button>
    </div>
  );
}

export function RunRulesDetails(
  { model, finished, settingsVersion, stepNames }: Readonly<{
    model: RunRulesModel;
    finished: boolean;
    settingsVersion: number | null;
    stepNames: ReadonlyMap<string, string>;
  }>,
) {
  const { translate: t } = useI18n();
  const copyFailed = t("tasks.fingerprint.copyFailed");
  const heading = (
    <h3
      className="rounded-sm text-sm font-medium text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      data-testid="run-rules-heading"
      tabIndex={-1}
    >
      {t("tasks.run.rules.heading")}
    </h3>
  );
  if (model.kind === "loading") {
    return (
      <div className="flex flex-col gap-2" data-testid="run-rules">
        {heading}
        <LoadingArea>
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </LoadingArea>
      </div>
    );
  }
  if (model.kind === "forbidden") {
    return (
      <div className="flex flex-col gap-2" data-testid="run-rules">
        {heading}
        <p className="text-sm text-muted-foreground">
          {t("tasks.run.rules.forbidden")}
        </p>
      </div>
    );
  }
  if (model.kind === "error") {
    return (
      <div className="flex flex-col gap-2" data-testid="run-rules">
        {heading}
        <p role="alert" className="text-sm text-destructive">
          {t("tasks.run.rules.loadFailed")}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            onClick={model.retry}
            type="button"
            variant="secondary"
            size="sm"
          >
            {t("core.actions.retry")}
          </Button>
        </div>
      </div>
    );
  }
  const version = settingsVersion === null
    ? null
    : (
      <p className="text-sm" data-testid="run-rules-settings-version">
        {t("tasks.run.rules.settingsVersion", {
          version: String(settingsVersion),
        })}
      </p>
    );
  const open = model.repositoryId === null
    ? null
    : (
      <RulesLink repositoryId={model.repositoryId}>
        {t("tasks.run.rules.open")}
      </RulesLink>
    );
  if (model.kind === "noFixedPolicy" || model.kind === "notRecorded") {
    return (
      <div className="flex flex-col gap-2" data-testid="run-rules">
        {heading}
        <p
          className="text-sm text-muted-foreground"
          data-testid="run-rules-state"
        >
          {t(
            model.kind === "noFixedPolicy"
              ? "tasks.run.rules.noFixedPolicy"
              : finished
              ? "tasks.run.rules.notRecorded.finished"
              : "tasks.run.rules.notRecorded.running",
          )}
        </p>
        {version}
        {open}
      </div>
    );
  }
  const { facts, comparison } = model;
  return (
    <div className="flex flex-col gap-2" data-testid="run-rules">
      {heading}
      <p className="text-sm text-muted-foreground">
        {t(
          finished ? "tasks.run.rules.fixed.finished" : "tasks.run.rules.fixed",
        )}
      </p>
      {facts.rules.map((rule) => {
        const step = rule.stepId === null
          ? undefined
          : stepNames.get(rule.stepId);
        return (
          <FingerprintRow
            copyFailedText={copyFailed}
            fingerprint={rule.digest}
            helpText={t("tasks.run.rules.fingerprint.help")}
            key={rule.digest}
            label={t("tasks.run.rules.fingerprint")}
            note={facts.rules.length > 1 && step !== undefined
              ? t("tasks.run.rules.fromStep", { step })
              : undefined}
            testId="run-rules-fingerprint"
          />
        );
      })}
      {facts.checks === null
        ? (
          <p
            className="text-sm text-muted-foreground"
            data-testid="run-rules-no-checks"
          >
            {t("tasks.run.rules.noChecks")}
          </p>
        )
        : (
          <FingerprintRow
            copyFailedText={copyFailed}
            fingerprint={facts.checks}
            helpText={t("tasks.run.rules.checks.help")}
            label={t("tasks.run.rules.checks")}
            testId="run-checks-fingerprint"
          />
        )}
      {version}
      {comparison === "same"
        ? (
          <div
            className="flex flex-col gap-2"
            data-testid="run-rules-comparison"
          >
            <p className="text-sm">
              <IconGlyph name="check" size="small" />{" "}
              {t("tasks.run.rules.same")}
            </p>
            {open}
          </div>
        )
        : comparison === "changed"
        ? (
          <div
            className="flex flex-col gap-2"
            data-testid="run-rules-comparison"
          >
            <p className="text-sm">
              <IconGlyph name="caution" size="small" /> {t(
                finished
                  ? "tasks.run.rules.changed.finished"
                  : "tasks.run.rules.changed.running",
              )}
            </p>
            {model.repositoryId === null
              ? null
              : (
                <RulesLink repositoryId={model.repositoryId}>
                  {t("tasks.run.rules.seeCurrent")}
                </RulesLink>
              )}
          </div>
        )
        : open}
    </div>
  );
}
