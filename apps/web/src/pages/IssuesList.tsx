import type { Translator } from "@bakery/i18n";
import { useNavigate } from "@tanstack/react-router";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Tag } from "@/components/ui/panel";
import { LoadingRows } from "@/components/ui/list-state";
import { InlineLink } from "@/components/ui/inline-link";
import { DataText } from "@/components/page-layout";
import {
  BADGE_TONE,
  deliveryIsOvertaken,
  issueNumber,
  type IssueRow,
  issueSnapshot,
  issueStatus,
  listedStatus,
  reasonMessage,
} from "./issue-state.ts";
import { deliveryLine } from "./issues/delivery-line.ts";
import { LoadingArea } from "../shell/offline-read.tsx";
import { StatusDot } from "./issues/status-dot.tsx";

export function reasonSentence(
  row: IssueRow,
  code: string,
  translate: Translator,
): string {
  const message = reasonMessage(row, code);
  return translate(message.key, message.values);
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
    ? translate("issues.line.needsAnswer")
    : status === "inProgress"
    ? saidByDelivery ? null : translate("issues.line.inProgress")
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

function StatusBadge(
  { row, repositoryOff, translate }: {
    row: IssueRow;
    repositoryOff: boolean;
    translate: Translator;
  },
) {
  const status = listedStatus(row, repositoryOff);
  return (
    <StatusDot tone={BADGE_TONE[status]}>
      {translate(`issues.status.${status}`)}
    </StatusDot>
  );
}

function InBatchBadge({ translate }: { translate: Translator }) {
  return (
    <span className="inline-flex" data-in-batch="true">
      <Tag>{translate("issues.batch.inBatch")}</Tag>
    </span>
  );
}

function IssueBadge(
  { row, inBatch, repositoryOff, translate }: {
    row: IssueRow;
    inBatch: boolean;
    repositoryOff: boolean;
    translate: Translator;
  },
) {
  const badge = (
    <StatusBadge
      row={row}
      repositoryOff={repositoryOff}
      translate={translate}
    />
  );
  if (!inBatch) return badge;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {badge}
      <InBatchBadge translate={translate} />
    </div>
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
  return words === null ? null : (
    <p
      className="text-xs text-subtle"
      data-testid="issue-delivery-line"
    >
      {words}
    </p>
  );
}

function IssueNote(
  { row, repositoryOff, translate }: {
    row: IssueRow;
    repositoryOff: boolean;
    translate: Translator;
  },
) {
  const note = issueNote(row, translate, repositoryOff);
  return note === null ? null : <p className="text-sm text-subtle">{note}</p>;
}

function rowName(
  row: IssueRow,
  inBatch: boolean,
  repositoryOff: boolean,
  translate: Translator,
): string {
  const status = listedStatus(row, repositoryOff);
  const batch = inBatch ? `, ${translate("issues.batch.inBatch")}` : "";
  const delivery = deliveryWords(row, translate, repositoryOff);
  return [
    `${issueTitle(row)}, ${translate(`issues.status.${status}`)}${batch}`,
    ...(delivery === null ? [] : [delivery]),
    issueLine(row, translate, repositoryOff),
  ].join(", ");
}

function IssueTitle(
  { row, inBatch, repositoryOff, translate, coversRow = false }: {
    row: IssueRow;
    inBatch: boolean;
    repositoryOff: boolean;
    translate: Translator;
    coversRow?: boolean;
  },
) {
  const navigate = useNavigate();
  return (
    <InlineLink
      className={cn(
        "text-foreground no-underline hover:underline",
        coversRow ? "after:absolute after:inset-0" : null,
      )}
      href={`/tasks/issues/${row.id}`}
      data-row-title="true"
      aria-label={rowName(row, inBatch, repositoryOff, translate)}
      onClick={(event) => {
        event.preventDefault();
        void navigate({
          to: "/tasks/issues/$issueId",
          params: { issueId: row.id },
        });
      }}
    >
      {issueTitle(row)}
    </InlineLink>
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
    <Button
      variant="outline"
      size="sm"
      className="pointer-coarse:h-11"
      aria-label={translate("issues.row.startNamed", {
        title: issueTitle(row),
      })}
      onClick={() => onStart(row)}
    >
      {translate("issues.start.button")}
    </Button>
  );
}

function PickBox(
  { row, picked, onPick, translate }: {
    row: IssueRow;
    picked: ReadonlySet<string>;
    onPick: (row: IssueRow, on: boolean) => void;
    translate: Translator;
  },
) {
  return (
    <Checkbox
      className="relative z-10"
      checked={picked.has(row.id)}
      onCheckedChange={(on) => onPick(row, on === true)}
      aria-label={translate("issues.batch.pick", { title: issueTitle(row) })}
    />
  );
}

export function IssuesList(
  {
    offered,
    inBatch,
    repositoryOff,
    onStart,
    pickable,
    picked,
    onPick,
    rows,
    loading,
    phone,
    translate,
  }: {
    repositoryOff: (row: IssueRow) => boolean;
    offered: (row: IssueRow) => boolean;
    inBatch: ReadonlySet<string>;
    onStart: (row: IssueRow) => void;
    pickable: (row: IssueRow) => boolean;
    picked: ReadonlySet<string>;
    onPick: (row: IssueRow, on: boolean) => void;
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
        offlineMessage={translate("shell.states.areaOfflineIssues")}
      >
        <p className="px-5 pt-4 text-sm text-subtle" role="status">
          {translate("issues.loading")}
        </p>
        <div role="list" aria-label={translate("issues.list")} aria-busy="true">
          <div role="listitem">
            <LoadingRows label={translate("issues.loading")} rows={3} />
          </div>
        </div>
      </LoadingArea>
    );
  }
  if (phone) {
    return (
      <div
        className="flex flex-col divide-y divide-line"
        role="list"
        aria-label={translate("issues.list")}
      >
        {rows.map((row) => (
          <div
            key={row.id}
            role="listitem"
            data-issue-id={row.id}
            className="relative flex min-w-0 flex-col gap-1.5 px-5 py-4"
          >
            <div className="flex min-w-0 items-start gap-3 text-sm font-medium break-words">
              {pickable(row)
                ? (
                  <PickBox
                    row={row}
                    picked={picked}
                    onPick={onPick}
                    translate={translate}
                  />
                )
                : null}
              <IssueTitle
                coversRow
                row={row}
                inBatch={inBatch.has(row.id)}
                repositoryOff={repositoryOff(row)}
                translate={translate}
              />
            </div>
            <div className="flex flex-wrap items-center gap-4">
              <DataText>{issueSnapshot(row).repository}</DataText>
              <IssueBadge
                row={row}
                inBatch={inBatch.has(row.id)}
                repositoryOff={repositoryOff(row)}
                translate={translate}
              />
            </div>
            <IssueNote
              row={row}
              repositoryOff={repositoryOff(row)}
              translate={translate}
            />
            <DeliveryCaption
              row={row}
              repositoryOff={repositoryOff(row)}
              translate={translate}
            />
            {offered(row)
              ? (
                <div
                  className="relative z-10 flex items-center gap-2"
                  data-row-action="true"
                >
                  <StartAction
                    onStart={onStart}
                    row={row}
                    translate={translate}
                  />
                </div>
              )
              : null}
          </div>
        ))}
      </div>
    );
  }
  return (
    <table className="w-full table-fixed border-collapse text-left text-sm">
      <caption className="sr-only">{translate("issues.list")}</caption>
      <colgroup>
        <col className="w-[38%]" />
        <col className="w-[21%]" />
        <col className="w-[23%]" />
        <col />
      </colgroup>
      <thead>
        <tr className="border-b border-line">
          <th
            scope="col"
            className="px-5 py-3 text-xs font-normal text-subtle"
          >
            {translate("issues.column.issue")}
          </th>
          <th
            scope="col"
            className="px-5 py-3 text-xs font-normal text-subtle"
          >
            {translate("issues.column.repository")}
          </th>
          <th
            scope="col"
            className="px-5 py-3 text-xs font-normal text-subtle"
          >
            {translate("issues.column.status")}
          </th>
          <th
            scope="col"
            className="px-5 py-3 text-end text-xs font-normal text-subtle"
          >
            {translate("issues.column.action")}
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.length === 0
          ? (
            <tr>
              <td colSpan={4} className="px-5 py-4 text-subtle">
                {translate("issues.filter.empty")}
              </td>
            </tr>
          )
          : rows.map((row) => (
            <tr
              key={row.id}
              data-issue-id={row.id}
              className="border-b border-line align-top last:border-b-0 hover:bg-raised/40"
            >
              <td className="px-5 py-3.5 font-medium break-words">
                <div className="flex min-w-0 items-start gap-3">
                  {pickable(row)
                    ? (
                      <PickBox
                        row={row}
                        picked={picked}
                        onPick={onPick}
                        translate={translate}
                      />
                    )
                    : null}
                  <IssueTitle
                    row={row}
                    inBatch={inBatch.has(row.id)}
                    repositoryOff={repositoryOff(row)}
                    translate={translate}
                  />
                </div>
              </td>
              <td className="px-5 py-3.5">
                <DataText>{issueSnapshot(row).repository}</DataText>
              </td>
              <td className="px-5 py-3.5">
                <div className="flex min-w-0 flex-col gap-1">
                  <IssueBadge
                    row={row}
                    inBatch={inBatch.has(row.id)}
                    repositoryOff={repositoryOff(row)}
                    translate={translate}
                  />
                  <IssueNote
                    row={row}
                    repositoryOff={repositoryOff(row)}
                    translate={translate}
                  />
                  <DeliveryCaption
                    row={row}
                    repositoryOff={repositoryOff(row)}
                    translate={translate}
                  />
                </div>
              </td>
              <td className="px-5 py-2.5 text-end">
                {offered(row)
                  ? (
                    <StartAction
                      onStart={onStart}
                      row={row}
                      translate={translate}
                    />
                  )
                  : null}
              </td>
            </tr>
          ))}
      </tbody>
    </table>
  );
}
