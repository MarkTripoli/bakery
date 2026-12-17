import { useQuery } from "@tanstack/react-query";
import { LoadFailedAction } from "@/components/load-failed";
import { LoadingButton } from "@/components/loading-button";
import { DataText, Notice, Panel } from "@/components/page-layout";
import { NothingHereState } from "@/components/states";
import { type Tone, ToneBadge } from "@/components/tone-badge";
import {
  PageHeader,
  type PageHeaderProps,
  SettingsContent,
} from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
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
  unavailable: "danger",
} as const satisfies Record<keyof typeof STATE_RANK, Tone>;

export function HealthPage() {
  const client = useBakeryApi();
  const { translate, locale, timeZone } = useI18n();
  const readiness = useQuery(readinessQueryOptions(client));
  const offline = useOffline();
  const header = (
    props: Pick<PageHeaderProps, "actions" | "subtitle">,
  ) => (
    <PageHeader
      {...props}
      description={translate("shell.health.description")}
      flush
      heroActions
      title={translate("shell.health.title")}
      variant="list"
    />
  );
  const checkAgain = (
    <LoadingButton
      loading={readiness.isFetching}
      onClick={() => void readiness.refetch()}
      variant="outline"
    >
      {translate("core.actions.checkAgain")}
    </LoadingButton>
  );

  if (readiness.isPending) {
    return (
      <SettingsContent data-testid="health-loading" variant="wide">
        {header({})}
        <LoadingArea page>
          <Panel>
            <div
              aria-busy="true"
              aria-label={offline
                ? undefined
                : translate("shell.health.checking")}
              className="flex flex-col gap-4"
            >
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          </Panel>
        </LoadingArea>
      </SettingsContent>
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
      <SettingsContent variant="wide">
        {header({})}
        <LoadFailed
          error={readiness.error}
          action={
            <LoadFailedAction
              busy={readiness.isFetching}
              onClick={() => void readiness.refetch()}
            >
              {translate("core.actions.checkAgain")}
            </LoadFailedAction>
          }
          data-testid="health-error"
          description={
            <span className="flex flex-col gap-2">
              <span>{description}</span>
              {failure.kind === "problem"
                ? (
                  <>
                    <DataText>
                      {translate("problems.UNKNOWN.requestId", {
                        requestId: failure.problem.requestId,
                      })}
                    </DataText>
                    <DataText>
                      {translate("problems.UNKNOWN.traceId", {
                        traceId: failure.problem.traceId,
                      })}
                    </DataText>
                  </>
                )
                : null}
            </span>
          }
          state={readiness.isFetching ? "retrying" : "default"}
          title={failure.kind === "network"
            ? translate("shell.states.offlineTitle")
            : translate("shell.states.errorTitle")}
        />
      </SettingsContent>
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
    <SettingsContent data-testid="health-ready" variant="wide">
      {header({
        subtitle: (
          <span>
            {translate("shell.health.version", { version })}
            {" · "}
            {translate("shell.health.checkedAt", { time: checkedAt })}
          </span>
        ),
        actions: checkAgain,
      })}
      {state === "unavailable"
        ? (
          <Notice tone="error">
            {translate("shell.health.unavailable")}
          </Notice>
        )
        : null}
      <Panel
        title={translate("shell.health.dependencies")}
        action={<ToneBadge tone={TONE[state]}>{stateLabel(state)}</ToneBadge>}
      >
        {dependencies.length === 0
          ? (
            <NothingHereState
              description={translate("shell.health.noDependencies")}
              size="panel"
              title={translate("shell.health.noDependenciesTitle")}
            />
          )
          : (
            <ul className="m-0 flex min-w-0 list-none flex-col divide-y p-0">
              {shownDependencies(dependencies).map((dependency) => (
                <li
                  className="flex min-w-0 flex-col gap-1 py-3 text-sm first:pt-0 last:pb-0"
                  data-dependency={dependency.name}
                  key={dependency.name}
                >
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 font-medium break-words">
                      {isKnownDependency(dependency.name)
                        ? translate(DEPENDENCY_KEYS[dependency.name])
                        : titleCased(dependency.name)}
                    </span>
                    <ToneBadge tone={TONE[dependency.state]}>
                      {stateLabel(dependency.state)}
                    </ToneBadge>
                  </div>
                  {dependency.state === "ok"
                    ? null
                    : (
                      <p className="m-0 text-muted-foreground">
                        {translate(
                          isKnownReason(dependency.reason)
                            ? REASON_KEYS[dependency.reason]
                            : "shell.health.reason.unknown",
                        )}
                      </p>
                    )}
                </li>
              ))}
            </ul>
          )}
      </Panel>
    </SettingsContent>
  );
}
