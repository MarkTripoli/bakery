import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { DataTable, StackedRow } from "@/components/ui/data-table";
import { LoadFailedState } from "@/components/load-failed";
import { ArtifactNotice } from "../ArtifactPublish.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LoadingRows } from "../../shell/loading-rows.tsx";
import { OfflineRead } from "../../shell/offline-read.tsx";

export type HistoryRow = {
  readonly id: string;
  readonly revision: number;
  readonly createdAt: string;
  readonly entries: readonly unknown[];
};

type HistoryPanelProps = {
  readonly rows: readonly HistoryRow[];
  readonly phone: boolean;
  readonly offline: boolean;
  readonly pending: boolean;
  readonly firstReadFailed: boolean;
  readonly moreFailed: boolean;
  readonly hasNext: boolean;
  readonly fetching: boolean;
  readonly fetchingNext: boolean;
  readonly onRetry: () => void;
  readonly onMore: () => void;
};

export function HistoryPanel(props: HistoryPanelProps) {
  const { translate, locale, timeZone } = useI18n();
  const { rows, phone } = props;
  const when = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  });
  const caption = translate("settings.repositoryRules.history.caption");

  const list = phone && rows.length === 0 && !props.pending
    ? (
      <div className="flex flex-col">
        <StackedRow
          title={translate("settings.repositoryRules.history.empty")}
        />
      </div>
    )
    : phone
    ? (
      <div
        aria-label={caption}
        className="flex flex-col"
        data-testid="org-rules-history-rows"
        role="list"
      >
        {rows.map((row) => (
          <div key={row.id} role="listitem">
            <StackedRow
              title={translate("settings.repositoryRules.history.revision", {
                revision: row.revision,
              })}
            >
              <p className="text-xs text-muted-foreground">
                {translate("settings.repositoryRules.history.detail", {
                  published: when.format(new Date(row.createdAt)),
                  count: row.entries.length,
                })}
              </p>
            </StackedRow>
          </div>
        ))}
      </div>
    )
    : (
      <div data-testid="org-rules-history-rows">
        <DataTable<HistoryRow>
          caption={caption}
          captionHidden
          columns={[
            {
              id: "revision",
              header: translate(
                "settings.repositoryRules.history.column.revision",
              ),
              cell: (row) => String(row.revision),
            },
            {
              id: "published",
              header: translate(
                "settings.repositoryRules.history.column.published",
              ),
              cell: (row) => when.format(new Date(row.createdAt)),
            },
            {
              id: "rules",
              header: translate(
                "settings.repositoryRules.history.column.rules",
              ),
              cell: (row) => String(row.entries.length),
            },
          ]}
          emptyMessage={translate("settings.repositoryRules.history.empty")}
          error={translate("settings.repositoryRules.history.loadError")}
          getRowKey={(row) => row.id}
          rows={[...rows]}
          state={props.pending
            ? "loading"
            : rows.length === 0
            ? "empty"
            : "ready"}
          variant="ruled"
        />
      </div>
    );

  const body = props.offline && props.pending
    ? <OfflineRead />
    : props.pending && phone
    ? (
      <LoadingRows
        data-testid="org-rules-history-loading"
        label={translate("settings.repositoryRules.history.loading")}
        rows={3}
      />
    )
    : props.firstReadFailed
    ? (
      <LoadFailedState
        action={
          <Button
            onClick={props.onRetry}
            aria-busy={props.fetching || undefined}
            disabled={props.fetching}
            type="button"
            variant="outline"
          >
            {props.fetching
              ? <Loader2Icon aria-hidden="true" className="animate-spin" />
              : null}
            {translate("core.actions.retry")}
          </Button>
        }
        title={translate("settings.repositoryRules.history.loadError")}
      />
    )
    : list;

  const padded = props.firstReadFailed || (props.pending && phone) ||
    (props.offline && props.pending);

  const more = props.moreFailed
    ? (
      <ArtifactNotice
        action={
          <Button
            data-testid="org-rules-history-retry"
            onClick={props.onMore}
            aria-busy={props.fetchingNext || undefined}
            disabled={props.fetchingNext}
            type="button"
            variant="outline"
          >
            {props.fetchingNext
              ? <Loader2Icon aria-hidden="true" className="animate-spin" />
              : null}
            {translate("core.actions.retry")}
          </Button>
        }
        tone="error"
      >
        {translate("settings.repositoryRules.history.loadMoreError")}
      </ArtifactNotice>
    )
    : props.hasNext
    ? (
      <div className="flex flex-wrap items-center gap-2">
        <Button
          data-testid="org-rules-history-more"
          onClick={props.onMore}
          aria-busy={props.fetchingNext || undefined}
          disabled={props.fetchingNext}
          type="button"
          variant="outline"
        >
          {props.fetchingNext
            ? <Loader2Icon aria-hidden="true" className="animate-spin" />
            : null}
          {translate("settings.repositoryRules.history.loadMore")}
        </Button>
      </div>
    )
    : null;

  return (
    <div className="flex flex-col gap-4">
      <Card className={padded ? "px-4" : "gap-0 pb-0"}>
        <CardHeader
          className="border-b"
          data-testid="org-rules-history-title"
        >
          <h2 className="text-base font-medium">
            {translate("settings.repositoryRules.history.title")}
          </h2>
        </CardHeader>
        {body}
      </Card>
      {more}
    </div>
  );
}
