import { useQuery } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import type { ApiFailure } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import { readinessQueryOptions } from "../api/query.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LoadFailed, LoadingArea, useOffline } from "../shell/offline-read.tsx";

const DATABASE_PARTS: readonly string[] = ["database", "postgres"];

const REASON_KEYS = {
  DEPENDENCY_UNAVAILABLE: "shell.health.reason.DEPENDENCY_UNAVAILABLE",
  CONFIGURATION_MISSING: "shell.health.reason.CONFIGURATION_MISSING",
  CONFIGURATION_INVALID: "shell.health.reason.CONFIGURATION_INVALID",
  DEPENDENCY_CHECKS_MISSING: "shell.health.reason.DEPENDENCY_CHECKS_MISSING",
} as const;

const DEPENDENCY_KEYS = {
  database: "shell.health.dependency.database",
  queue: "shell.health.dependency.queue",
  "object-storage": "shell.health.dependency.object-storage",
} as const;

function isKnownDependency(
  name: string,
): name is keyof typeof DEPENDENCY_KEYS {
  return Object.hasOwn(DEPENDENCY_KEYS, name);
}

function titleCased(name: string): string {
  const words = name.split(/[-_\s]+/).filter((word) => word.length > 0);
  const sentence = words.join(" ");
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

const STATE_RANK = { ok: 0, degraded: 1, unavailable: 2 } as const;

type Dependency = {
  readonly name: string;
  readonly state: keyof typeof STATE_RANK;
  readonly reason: string;
};

function shownDependencies(
  dependencies: readonly Dependency[],
): Dependency[] {
  const database = dependencies
    .filter((dependency) => DATABASE_PARTS.includes(dependency.name))
    .reduce<Dependency | null>(
      (worst, dependency) =>
        worst === null ||
          STATE_RANK[dependency.state] > STATE_RANK[worst.state]
          ? { ...dependency, name: "database" }
          : worst,
      null,
    );
  const others = dependencies.filter((dependency) =>
    !DATABASE_PARTS.includes(dependency.name)
  );
  return database === null ? others : [database, ...others];
}

function isKnownReason(reason: string): reason is keyof typeof REASON_KEYS {
  return Object.hasOwn(REASON_KEYS, reason);
}

const TONE = {
  ok: "success",
  degraded: "warning",
  unavailable: "destructive",
} as const;

export function HealthPage() {
  const client = useBakeryApi();
  const { translate, locale, timeZone } = useI18n();
  const readiness = useQuery(readinessQueryOptions(client));
  const offline = useOffline();
  const header = (
    props: Pick<UI.PageHeaderProps, "actions" | "subtitle">,
  ) => (
    <UI.PageHeader
      {...props}
      description={translate("shell.health.description")}
      flush
      heroActions
      title={translate("shell.health.title")}
      variant="list"
    />
  );

  if (readiness.isPending) {
    return (
      <UI.SettingsContent data-testid="health-loading" variant="wide">
        {header({})}
        <LoadingArea page>
          <UI.Panel>
            <UI.Stack
              aria-busy="true"
              aria-label={offline
                ? undefined
                : translate("shell.health.checking")}
              gap="standard"
            >
              <UI.Skeleton shape="row" />
              <UI.Skeleton shape="row" />
              <UI.Skeleton shape="row" />
            </UI.Stack>
          </UI.Panel>
        </LoadingArea>
      </UI.SettingsContent>
    );
  }

  if (readiness.isError) {
    const failure = readiness.error as ApiFailure;
    const description = failure.kind === "network"
      ? translate("shell.health.offline")
      : failure.kind === "invalid-response"
      ? translate("shell.health.invalidResponse")
      : translate("problems.UNKNOWN.description");
    return (
      <UI.SettingsContent variant="wide">
        {header({})}
        <LoadFailed
          error={readiness.error}
          action={
            <UI.Button
              busy={readiness.isFetching}
              onClick={() => void readiness.refetch()}
              variant="secondary"
            >
              {translate("core.actions.checkAgain")}
            </UI.Button>
          }
          data-testid="health-error"
          description={
            <UI.Stack gap="compact">
              <UI.Text>{description}</UI.Text>
              {failure.kind === "problem"
                ? (
                  <>
                    <UI.DataText>
                      {translate("problems.UNKNOWN.requestId", {
                        requestId: failure.problem.requestId,
                      })}
                    </UI.DataText>
                    <UI.DataText>
                      {translate("problems.UNKNOWN.traceId", {
                        traceId: failure.problem.traceId,
                      })}
                    </UI.DataText>
                  </>
                )
                : null}
            </UI.Stack>
          }
          state={readiness.isFetching ? "retrying" : "default"}
          title={failure.kind === "network"
            ? translate("shell.states.offlineTitle")
            : translate("shell.states.errorTitle")}
        />
      </UI.SettingsContent>
    );
  }

  const { state, version, dependencies } = readiness.data;
  const checkedAt = new Intl.DateTimeFormat(locale, {
    timeStyle: "short",
    timeZone,
  }).format(new Date(readiness.dataUpdatedAt));
  const stateLabel = (value: keyof typeof TONE) =>
    translate(
      value === "ok"
        ? "shell.health.ready"
        : value === "degraded"
        ? "shell.health.degraded"
        : "shell.health.unavailable",
    );
  return (
    <UI.SettingsContent data-testid="health-ready" variant="wide">
      {header({
        subtitle: (
          <UI.Text>
            {translate("shell.health.version", { version })}
            {" · "}
            {translate("shell.health.checkedAt", { time: checkedAt })}
          </UI.Text>
        ),
        actions: (
          <UI.Button
            busy={readiness.isFetching}
            onClick={() => void readiness.refetch()}
            variant="secondary"
          >
            {translate("core.actions.checkAgain")}
          </UI.Button>
        ),
      })}
      {state === "unavailable"
        ? (
          <UI.AlertBanner tone="error">
            {translate("shell.health.unavailable")}
          </UI.AlertBanner>
        )
        : null}
      <UI.Panel padding="flush">
        <UI.PanelHead
          action={
            <UI.StatusDot size="strong" tone={TONE[state]}>
              {stateLabel(state)}
            </UI.StatusDot>
          }
          divided
          title={translate("shell.health.dependencies")}
        />
        {dependencies.length === 0
          ? (
            <UI.EmptyState
              description={translate("shell.health.noDependencies")}
              span="column"
              title={translate("shell.health.noDependenciesTitle")}
            />
          )
          : shownDependencies(dependencies).map((dependency) => (
            <UI.StackedRow
              data-dependency={dependency.name}
              key={dependency.name}
              status={
                <UI.StatusDot size="small" tone={TONE[dependency.state]}>
                  {stateLabel(dependency.state)}
                </UI.StatusDot>
              }
              title={isKnownDependency(dependency.name)
                ? translate(DEPENDENCY_KEYS[dependency.name])
                : titleCased(dependency.name)}
              titleLines="wrap"
            >
              {dependency.state === "ok" ? null : (
                <UI.Text>
                  {translate(
                    isKnownReason(dependency.reason)
                      ? REASON_KEYS[dependency.reason]
                      : "shell.health.reason.unknown",
                  )}
                </UI.Text>
              )}
            </UI.StackedRow>
          ))}
      </UI.Panel>
    </UI.SettingsContent>
  );
}
