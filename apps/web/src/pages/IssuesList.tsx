import type { Translator } from "@bakery/i18n";
import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import {
  deliveryIsOvertaken,
  issueNumber,
  type IssueRow,
  issueSnapshot,
  issueStatus,
  listedStatus,
  type ListedStatus,
  reasonMessage,
} from "./issue-state.ts";
import { deliveryLine } from "./issues/delivery-line.ts";
import { LoadingArea } from "../shell/offline-read.tsx";

/** The sentence a reason code reads as, with the number or label its check read. */
export function reasonSentence(
  row: IssueRow,
  code: string,
  translate: Translator,
): string {
  const message = reasonMessage(row, code);
  return translate(message.key as never, message.values);
}

function issueNote(
  row: IssueRow,
  translate: Translator,
  repositoryOff: boolean,
): string | null {
  const { status, reason } = issueStatus(row, repositoryOff);
  const shown = listedStatus(row, repositoryOff);
  const saidByDelivery = shown !== "inProgress" ||
    deliveryWords(row, translate, repositoryOff) !== null;
  const note = shown === "needsAnswer"
    ? translate("issues.line.needsAnswer" as never)
    : status === "inProgress"
    ? saidByDelivery ? null : translate("issues.line.inProgress" as never)
    : reason !== null
    ? reasonSentence(row, reason, translate)
    : null;
  return note;
}

export function issueLine(
  row: IssueRow,
  translate: Translator,
  repositoryOff: boolean,
): string {
  return [
    issueSnapshot(row).repository,
    issueNote(row, translate, repositoryOff),
  ].filter(Boolean).join(" · ");
}

const STATUS_DOT = {
  canStart: "healthy",
  waiting: "needsInput",
  cannotStart: "disabled",
  inProgress: "active",
  waitingToStart: "queued",
  paused: "failed",
  closed: "disabled",
  repositoryOff: "disabled",
  unknown: "disabled",
  needsAnswer: "needsInput",
  stopped: "failed",
  deliveryPaused: "needsInput",
} as const satisfies Record<ListedStatus, string>;

function RowStatus(
  { row, repositoryOff, translate }: {
    row: IssueRow;
    repositoryOff: boolean;
    translate: Translator;
  },
) {
  const status = listedStatus(row, repositoryOff);
  return (
    <UI.StatusLabel status={STATUS_DOT[status]}>
      {translate(`issues.status.${status}`)}
    </UI.StatusLabel>
  );
}

function IssueLabels({ row }: { row: IssueRow }) {
  return issueSnapshot(row).labels.map((label) => (
    <UI.Badge key={label} tone="neutral">{label}</UI.Badge>
  ));
}

/** "In the batch": a live batch has started or merged this issue. */
function InBatchBadge({ translate }: { translate: Translator }) {
  return (
    <UI.Badge tone="neutral" data-in-batch="true">
      {translate("issues.batch.inBatch" as never)}
    </UI.Badge>
  );
}

function IssueStatusCell(
  { row, inBatch, repositoryOff, translate }: {
    row: IssueRow;
    inBatch: boolean;
    repositoryOff: boolean;
    translate: Translator;
  },
) {
  const status = (
    <RowStatus
      row={row}
      repositoryOff={repositoryOff}
      translate={translate}
    />
  );
  if (!inBatch) return status;
  return (
    <UI.Inline gap="compact">
      {status}
      <InBatchBadge translate={translate} />
    </UI.Inline>
  );
}

function issueTitle(row: IssueRow): string {
  const number = issueNumber(row);
  const { title } = issueSnapshot(row);
  return number === null ? title : `#${number} ${title}`;
}

function deliveryWords(
  row: IssueRow,
  translate: Translator,
  repositoryOff: boolean,
): string | null {
  return row.delivery && !deliveryIsOvertaken(row, repositoryOff)
    ? deliveryLine(row.delivery, translate)
    : null;
}

function DeliveryCaption(
  { row, repositoryOff, translate }: {
    row: IssueRow;
    repositoryOff: boolean;
    translate: Translator;
  },
) {
  const words = deliveryWords(row, translate, repositoryOff);
  return words === null
    ? null
    : (
      <UI.Text variant="caption" data-testid="issue-delivery-line">
        {words}
      </UI.Text>
    );
}

function rowName(
  row: IssueRow,
  inBatch: boolean,
  repositoryOff: boolean,
  translate: Translator,
): string {
  const status = listedStatus(row, repositoryOff);
  const batch = inBatch
    ? `, ${translate("issues.batch.inBatch" as never)}`
    : "";
  const delivery = deliveryWords(row, translate, repositoryOff);
  return [
    `${issueTitle(row)}, ${translate(`issues.status.${status}`)}${batch}`,
    ...(delivery === null ? [] : [delivery]),
    issueLine(row, translate, repositoryOff),
  ].join(", ");
}

/** The issue's title as a link to its page, named with its status and reason. */
function IssueTitle(
  { row, inBatch, repositoryOff, translate }: {
    row: IssueRow;
    inBatch: boolean;
    repositoryOff: boolean;
    translate: Translator;
  },
) {
  const navigate = useNavigate();
  return (
    <UI.Link
      href={`/issues/${row.id}`}
      variant="quiet"
      data-row-title="true"
      aria-label={rowName(row, inBatch, repositoryOff, translate)}
      onClick={(event) => {
        event.preventDefault();
        void navigate({ to: "/issues/$issueId", params: { issueId: row.id } });
      }}
    >
      {issueTitle(row)}
    </UI.Link>
  );
}

function StartAction(
  { onStart, row, translate }: {
    onStart: (row: IssueRow) => void;
    row: IssueRow;
    translate: Translator;
  },
) {
  return (
    <UI.Button
      variant="secondary"
      aria-label={translate("issues.row.startNamed" as never, {
        title: issueTitle(row),
      })}
      onClick={() => onStart(row)}
    >
      {translate("issues.start.button" as never)}
    </UI.Button>
  );
}

/**
 * One row per issue: its number and title, one line, ONE status and ONE
 * control. A table on a wide screen, stacked rows on a phone.
 */
export function IssuesList(
  { offered, inBatch, repositoryOff, onStart, rows, loading, phone, translate }:
    {
      repositoryOff: (row: IssueRow) => boolean;
      offered: (row: IssueRow) => boolean;
      inBatch: ReadonlySet<string>;
      onStart: (row: IssueRow) => void;
      rows: readonly IssueRow[];
      loading: boolean;
      phone: boolean;
      translate: Translator;
    },
) {
  if (loading && rows.length === 0) {
    return (
      <LoadingArea
        page
        offlineMessage={translate("shell.states.areaOfflineIssues" as never)}
      >
        <UI.Text variant="muted" role="status">
          {translate("issues.loading" as never)}
        </UI.Text>
        <UI.Stack
          gap="standard"
          role="list"
          aria-label={translate("issues.list" as never)}
          aria-busy="true"
        >
          {[0, 1, 2].map((index) => (
            <div key={index} role="listitem">
              <UI.Skeleton shape="row" />
            </div>
          ))}
        </UI.Stack>
      </LoadingArea>
    );
  }
  if (phone) {
    return (
      <UI.Stack
        gap="none"
        role="list"
        aria-label={translate("issues.list" as never)}
      >
        {rows.map((row) => (
          <div key={row.id} role="listitem" data-issue-id={row.id}>
            <UI.StackedRow
              linked
              titleLines="wrap"
              title={
                <IssueTitle
                  row={row}
                  inBatch={inBatch.has(row.id)}
                  repositoryOff={repositoryOff(row)}
                  translate={translate}
                />
              }
              status={
                <RowStatus
                  row={row}
                  repositoryOff={repositoryOff(row)}
                  translate={translate}
                />
              }
            >
              <UI.Inline gap="compact">
                <IssueLabels row={row} />
              </UI.Inline>
              <DeliveryCaption
                row={row}
                repositoryOff={repositoryOff(row)}
                translate={translate}
              />
              {inBatch.has(row.id)
                ? (
                  <UI.Inline gap="compact">
                    <InBatchBadge translate={translate} />
                  </UI.Inline>
                )
                : null}
              <UI.Text variant="caption">
                {issueLine(row, translate, repositoryOff(row))}
              </UI.Text>
              {offered(row)
                ? (
                  <UI.Inline data-row-action="true">
                    <StartAction
                      onStart={onStart}
                      row={row}
                      translate={translate}
                    />
                  </UI.Inline>
                )
                : null}
            </UI.StackedRow>
          </div>
        ))}
      </UI.Stack>
    );
  }
  return (
    <UI.DataTable<IssueRow>
      caption={translate("issues.list" as never)}
      captionHidden
      variant="ruled"
      inset="edge"
      rowSize="auto"
      rows={[...rows]}
      state="ready"
      emptyMessage={translate("issues.filter.empty" as never)}
      getRowKey={(row) => row.id}
      getRowAttributes={(row) => ({ "data-issue-id": row.id })}
      columns={[
        {
          id: "issue",
          width: "48%",
          header: translate("issues.column.issue" as never),
          cell: (row) => (
            <UI.Stack gap="none">
              <UI.Inline gap="compact">
                <IssueTitle
                  row={row}
                  inBatch={inBatch.has(row.id)}
                  repositoryOff={repositoryOff(row)}
                  translate={translate}
                />
                <IssueLabels row={row} />
              </UI.Inline>
              <UI.Text variant="caption">
                {issueNote(row, translate, repositoryOff(row))}
              </UI.Text>
            </UI.Stack>
          ),
        },
        {
          id: "repository",
          width: "18%",
          header: translate("issues.filter.repository" as never),
          cell: (row) => (
            <UI.DataText>{issueSnapshot(row).repository}</UI.DataText>
          ),
        },
        {
          id: "status",
          width: "20%",
          header: translate("issues.column.status" as never),
          cell: (row) => (
            <UI.Stack gap="none">
              <UI.Inline gap="compact">
                <IssueStatusCell
                  row={row}
                  inBatch={inBatch.has(row.id)}
                  repositoryOff={repositoryOff(row)}
                  translate={translate}
                />
              </UI.Inline>
              <DeliveryCaption
                row={row}
                repositoryOff={repositoryOff(row)}
                translate={translate}
              />
            </UI.Stack>
          ),
        },
        {
          id: "action",
          align: "end",
          header: translate("issues.column.action" as never),
          cell: (row) =>
            offered(row)
              ? (
                <StartAction
                  onStart={onStart}
                  row={row}
                  translate={translate}
                />
              )
              : null,
        },
      ]}
    />
  );
}
