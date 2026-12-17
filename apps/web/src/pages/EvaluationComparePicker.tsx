import { useInfiniteQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { AppDialog } from "@/components/app-dialog";
import { LoadingButton } from "@/components/loading-button";
import { Notice } from "@/components/page-layout";
import { ToneBadge } from "@/components/tone-badge";
import { Button } from "@/components/ui/button";
import { StackedRow } from "@/components/ui/data-table";
import { Skeleton } from "@/components/ui/skeleton";
import type { EvaluationBatch } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import { evaluationBatchesQueryOptions } from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { focusAfterPaint } from "../app/focus.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { olderFirst, pickerSections } from "./library/evaluations-compare.ts";
import { useBuiltInNames } from "./library/built-in-names.ts";
import { gateLine, pinTitle, runBadge } from "./library/evaluations-state.ts";
import { LoadingArea } from "../shell/offline-read.tsx";

export const COMPARE_OPENER = "evaluation-compare-opener";

function RunChoices(
  { runs, onPick }: {
    readonly runs: readonly EvaluationBatch[];
    readonly onPick: (run: EvaluationBatch) => void;
  },
) {
  const { translate, locale, timeZone } = useI18n();
  const named = useBuiltInNames();
  const when = (iso: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone }).format(
      new Date(iso),
    );
  return (
    <div className="flex flex-col" role="list">
      {runs.map(named).map((run) => {
        const words = pinTitle(run.candidate, run.candidateDefinition);
        const title = translate(words.key, words.values);
        const badge = runBadge(run);
        const gate = gateLine(run);
        return (
          <div data-run={run.id} key={run.id} role="listitem">
            <StackedRow title={title}>
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <ToneBadge tone={badge.tone}>
                    {translate(badge.words.key, badge.words.values)}
                  </ToneBadge>
                </div>
                <p className="text-xs text-muted-foreground">
                  {translate("library.evaluations.rowLine", {
                    set: run.datasetName,
                    cases: run.caseCount,
                    started: when(run.createdAt),
                  })}
                </p>
                <p className="text-xs text-muted-foreground">
                  {translate(gate.key, gate.values)}
                </p>
                <Button
                  className="self-start"
                  aria-label={translate("library.compare.picker.pickLabel", {
                    title,
                  })}
                  onClick={() => onPick(run)}
                  type="button"
                  variant="outline"
                >
                  {translate("library.compare.picker.pick")}
                </Button>
              </div>
            </StackedRow>
          </div>
        );
      })}
    </div>
  );
}

function PickerBody(
  { current, onPick }: {
    readonly current: EvaluationBatch;
    readonly onPick: (run: EvaluationBatch) => void;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate } = useI18n();
  const runs = useInfiniteQuery(evaluationBatchesQueryOptions(api, scope));
  if (runs.isError) {
    return (
      <Notice tone="error">
        {translate("library.compare.picker.error")}
      </Notice>
    );
  }
  if (runs.isPending) {
    return (
      <LoadingArea>
        <div aria-busy="true" className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground" role="status">
            {translate("library.loading")}
          </p>
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      </LoadingArea>
    );
  }
  const sections = pickerSections(
    current,
    runs.data.pages.flatMap((page) => page.items),
  );
  if (sections.sameSet.length === 0 && sections.otherSet.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {translate("library.compare.picker.empty")}
      </p>
    );
  }
  return (
    <div
      className="flex flex-col gap-6"
      data-testid="evaluation-compare-picker"
    >
      {sections.sameSet.length > 0
        ? (
          <div className="flex flex-col gap-3">
            <p className="text-sm">
              {translate("library.compare.picker.sameSet")}
            </p>
            <RunChoices
              onPick={onPick}
              runs={sections.sameSet}
            />
          </div>
        )
        : null}
      {sections.otherSet.length > 0
        ? (
          <div className="flex flex-col gap-3">
            <p className="text-sm">
              {translate("library.compare.picker.otherSet")}
            </p>
            <p className="text-xs text-muted-foreground">
              {translate("library.compare.picker.otherSetHelp")}
            </p>
            <RunChoices
              onPick={onPick}
              runs={sections.otherSet}
            />
          </div>
        )
        : null}
      {runs.hasNextPage
        ? (
          <LoadingButton
            className="self-start"
            loading={runs.isFetchingNextPage}
            onClick={() => void runs.fetchNextPage()}
            type="button"
            variant="outline"
          >
            {translate("library.compare.picker.showMore")}
          </LoadingButton>
        )
        : null}
    </div>
  );
}

export function EvaluationComparePicker(
  { current, open, onOpenChange }: {
    readonly current: EvaluationBatch;
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
  },
) {
  const { translate } = useI18n();
  const navigate = useNavigate();
  const dismiss = () => {
    onOpenChange(false);
    focusAfterPaint(() =>
      document.querySelector<HTMLElement>(`[data-testid="${COMPARE_OPENER}"]`)
    );
  };
  const pick = (chosen: EvaluationBatch) => {
    const order = olderFirst(current, chosen);
    onOpenChange(false);
    void navigate({
      to: "/library/evaluations/$batchId/compare",
      params: { batchId: order.id },
      search: { other: order.other },
    });
  };
  return (
    <AppDialog
      onOpenChange={(next) => next ? onOpenChange(true) : dismiss()}
      open={open}
      title={translate("library.compare.picker.title")}
    >
      <div className="flex flex-col gap-6">
        <p className="text-sm text-muted-foreground">
          {translate("library.compare.picker.description")}
        </p>
        {open ? <PickerBody current={current} onPick={pick} /> : null}
        <Button
          className="self-start"
          onClick={dismiss}
          type="button"
          variant="outline"
        >
          {translate("library.compare.picker.cancel")}
        </Button>
      </div>
    </AppDialog>
  );
}
