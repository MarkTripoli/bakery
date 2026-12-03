import { useInfiniteQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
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
    <UI.Stack gap="none" role="list">
      {runs.map(named).map((run) => {
        const words = pinTitle(run.candidate, run.candidateDefinition);
        const title = translate(words.key, words.values);
        const badge = runBadge(run);
        const gate = gateLine(run);
        return (
          <div data-run={run.id} key={run.id} role="listitem">
            <UI.StackedRow title={title}>
              <UI.Stack gap="compact">
                <UI.Inline gap="compact">
                  <UI.Badge tone={badge.tone}>
                    {translate(badge.words.key, badge.words.values)}
                  </UI.Badge>
                </UI.Inline>
                <UI.Text variant="caption">
                  {translate("library.evaluations.rowLine", {
                    set: run.datasetName,
                    cases: run.caseCount,
                    started: when(run.createdAt),
                  })}
                </UI.Text>
                <UI.Text variant="caption">
                  {translate(gate.key, gate.values)}
                </UI.Text>
                <UI.Button
                  aria-label={translate("library.compare.picker.pickLabel", {
                    title,
                  })}
                  onClick={() => onPick(run)}
                  type="button"
                  variant="secondary"
                >
                  {translate("library.compare.picker.pick")}
                </UI.Button>
              </UI.Stack>
            </UI.StackedRow>
          </div>
        );
      })}
    </UI.Stack>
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
      <UI.InlineNotice tone="error">
        {translate("library.compare.picker.error")}
      </UI.InlineNotice>
    );
  }
  if (runs.isPending) {
    return (
      <LoadingArea>
        <UI.Stack aria-busy="true" gap="standard">
          <UI.Text variant="muted" role="status">
            {translate("library.loading")}
          </UI.Text>
          <UI.Skeleton shape="row" />
          <UI.Skeleton shape="row" />
        </UI.Stack>
      </LoadingArea>
    );
  }
  const sections = pickerSections(
    current,
    runs.data.pages.flatMap((page) => page.items),
  );
  if (sections.sameSet.length === 0 && sections.otherSet.length === 0) {
    return (
      <UI.Text variant="muted">
        {translate("library.compare.picker.empty")}
      </UI.Text>
    );
  }
  return (
    <UI.Stack gap="spacious" data-testid="evaluation-compare-picker">
      {sections.sameSet.length > 0
        ? (
          <UI.Stack gap="standard">
            <UI.Text>{translate("library.compare.picker.sameSet")}</UI.Text>
            <RunChoices
              onPick={onPick}
              runs={sections.sameSet}
            />
          </UI.Stack>
        )
        : null}
      {sections.otherSet.length > 0
        ? (
          <UI.Stack gap="standard">
            <UI.Text>{translate("library.compare.picker.otherSet")}</UI.Text>
            <UI.Text variant="caption">
              {translate("library.compare.picker.otherSetHelp")}
            </UI.Text>
            <RunChoices
              onPick={onPick}
              runs={sections.otherSet}
            />
          </UI.Stack>
        )
        : null}
      {runs.hasNextPage
        ? (
          <UI.Button
            loading={runs.isFetchingNextPage}
            onClick={() => void runs.fetchNextPage()}
            type="button"
            variant="secondary"
          >
            {translate("library.compare.picker.showMore")}
          </UI.Button>
        )
        : null}
    </UI.Stack>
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
    <UI.Dialog
      dismissLabel={translate("library.compare.picker.cancel")}
      onOpenChange={(next) => next ? onOpenChange(true) : dismiss()}
      open={open}
      title={translate("library.compare.picker.title")}
      variant="form"
    >
      <UI.Stack gap="spacious">
        <UI.Text variant="muted">
          {translate("library.compare.picker.description")}
        </UI.Text>
        {open ? <PickerBody current={current} onPick={pick} /> : null}
        <UI.Button
          onClick={dismiss}
          type="button"
          variant="secondary"
        >
          {translate("library.compare.picker.cancel")}
        </UI.Button>
      </UI.Stack>
    </UI.Dialog>
  );
}
