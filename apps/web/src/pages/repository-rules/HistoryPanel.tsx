import * as UI from "@bakery/ui";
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
      <UI.Stack gap="none">
        <UI.StackedRow
          title={translate("settings.repositoryRules.history.empty")}
        />
      </UI.Stack>
    )
    : phone
    ? (
      <UI.Stack
        aria-label={caption}
        data-testid="org-rules-history-rows"
        gap="none"
        role="list"
      >
        {rows.map((row) => (
          <div key={row.id} role="listitem">
            <UI.StackedRow
              title={translate("settings.repositoryRules.history.revision", {
                revision: row.revision,
              })}
            >
              <UI.Text variant="caption">
                {translate("settings.repositoryRules.history.detail", {
                  published: when.format(new Date(row.createdAt)),
                  count: row.entries.length,
                })}
              </UI.Text>
            </UI.StackedRow>
          </div>
        ))}
      </UI.Stack>
    )
    : (
      <div data-testid="org-rules-history-rows">
        <UI.DataTable<HistoryRow>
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
      <UI.ErrorState
        action={
          <UI.Button
            loading={props.fetching}
            onClick={props.onRetry}
            type="button"
            variant="secondary"
          >
            {translate("core.actions.retry")}
          </UI.Button>
        }
        layout="centered"
        title={translate("settings.repositoryRules.history.loadError")}
      />
    )
    : list;

  const padded = props.firstReadFailed || (props.pending && phone) ||
    (props.offline && props.pending);

  const more = props.moreFailed
    ? (
      <UI.InlineNotice
        action={
          <UI.Button
            data-testid="org-rules-history-retry"
            loading={props.fetchingNext}
            onClick={props.onMore}
            type="button"
            variant="secondary"
          >
            {translate("core.actions.retry")}
          </UI.Button>
        }
        tone="error"
      >
        {translate("settings.repositoryRules.history.loadMoreError")}
      </UI.InlineNotice>
    )
    : props.hasNext
    ? (
      <UI.Inline>
        <UI.Button
          data-testid="org-rules-history-more"
          loading={props.fetchingNext}
          onClick={props.onMore}
          type="button"
          variant="secondary"
        >
          {translate("settings.repositoryRules.history.loadMore")}
        </UI.Button>
      </UI.Inline>
    )
    : null;

  return (
    <UI.Stack gap="standard">
      <UI.Panel padding={padded ? "padded" : "flush"}>
        <UI.PanelHead
          divided
          data-testid="org-rules-history-title"
          title={translate("settings.repositoryRules.history.title")}
        />
        {body}
      </UI.Panel>
      {more}
    </UI.Stack>
  );
}
