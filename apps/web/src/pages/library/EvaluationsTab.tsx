import { useInfiniteQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { LoaderCircleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { NothingHereState } from "@/components/states";
import type { EvaluationBatch } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { evaluationBatchesQueryOptions } from "../../api/query.ts";
import { asyncKindForError } from "../../app/async-state.ts";
import { NoAccess, useAccessRefusal } from "../../app/no-access.tsx";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LoadFailed, LoadingArea } from "../../shell/offline-read.tsx";
import { useBuiltInNames } from "./built-in-names.ts";
import { gateLine, pinTitle, runBadge } from "./evaluations-state.ts";
import { LibraryRows } from "./LibraryRows.tsx";

export function EvaluationsTab() {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const { translate, locale, timeZone } = useI18n();
  const phone = useShellViewport() === "phone";
  const runs = useInfiniteQuery(evaluationBatchesQueryOptions(api, scope));
  const refuses = useAccessRefusal();

  const when = (iso: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone }).format(
      new Date(iso),
    );
  const named = useBuiltInNames();
  const rows: EvaluationBatch[] =
    runs.data?.pages.flatMap((page) => page.items).map(named) ?? [];
  const title = (run: EvaluationBatch) => {
    const words = pinTitle(run.candidate, run.candidateDefinition);
    return translate(words.key, words.values);
  };
  const line = (run: EvaluationBatch) =>
    translate("library.evaluations.rowLine", {
      set: run.datasetName,
      cases: run.caseCount,
      started: when(run.createdAt),
    });

  if (runs.isError && refuses(runs.error)) {
    return <NoAccess page={translate("library.title")} />;
  }
  if (runs.isError) {
    const offline = asyncKindForError(runs.error) === "offline";
    return (
      <LoadFailed
        error={runs.error}
        title={translate(
          offline ? "library.offlineTitle" : "library.error.title",
        )}
        description={translate(
          offline ? "library.offlineDescription" : "library.error.description",
        )}
        action={
          <Button
            variant="outline"
            onClick={() => void runs.refetch()}
          >
            {translate("library.retry")}
          </Button>
        }
      />
    );
  }
  if (runs.isPending) {
    return (
      <LoadingArea page>
        <div className="flex flex-col gap-4" aria-busy="true">
          <p className="text-sm text-foreground/70" role="status">
            {translate("library.loading")}
          </p>
          <Skeleton className="h-9 w-full motion-reduce:animate-none" />
          <Skeleton className="h-9 w-full motion-reduce:animate-none" />
          <Skeleton className="h-9 w-full motion-reduce:animate-none" />
        </div>
      </LoadingArea>
    );
  }
  if (rows.length === 0) {
    return (
      <section
        className="flex flex-col gap-4"
        data-testid="library-evaluations"
        data-variant={phone ? "list" : "table"}
      >
        <h2 className="text-base font-medium text-foreground">
          {translate("library.evaluations.title")}
        </h2>
        <NothingHereState
          title={translate("library.evaluations.emptyTitle")}
          description={translate("library.evaluations.emptyDescription")}
          size="panel"
        />
      </section>
    );
  }

  return (
    <div className="flex flex-col gap-6" data-testid="library-evaluations">
      <p className="text-sm text-foreground/70">
        {translate("library.evaluations.intro")}
      </p>
      <LibraryRows
        idAttribute="data-run"
        label={translate("library.evaluations.listLabel")}
        onNavigate={(row) => void navigate({ to: row.href })}
        phone={phone}
        rows={rows.map((run) => {
          const badge = runBadge(run);
          const gate = gateLine(run);
          return {
            id: run.id,
            name: title(run),
            line: line(run),
            badge: translate(badge.words.key, badge.words.values),
            tone: badge.tone,
            note: translate(gate.key, gate.values),
            href: `/library/evaluations/${run.id}`,
            openLabel: translate("library.evaluations.openLabel", {
              title: title(run),
            }),
          };
        })}
      />
      {runs.hasNextPage
        ? (
          <Button
            aria-busy={runs.isFetchingNextPage || undefined}
            className="self-start"
            disabled={runs.isFetchingNextPage}
            onClick={() => void runs.fetchNextPage()}
            type="button"
            variant="outline"
          >
            {runs.isFetchingNextPage
              ? (
                <LoaderCircleIcon
                  aria-hidden="true"
                  className="animate-spin motion-reduce:animate-none"
                />
              )
              : null}
            {translate("library.evaluations.showMore")}
          </Button>
        )
        : null}
    </div>
  );
}
