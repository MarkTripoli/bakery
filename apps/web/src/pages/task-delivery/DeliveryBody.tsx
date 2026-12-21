import {
  type AnchorHTMLAttributes,
  Fragment,
  type ReactNode,
  useEffect,
  useState,
} from "react";
import {
  BanIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleXIcon,
  ClockIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { shortCommit } from "@/lib/short-reference";
import { ExpandableFindingText } from "./ExpandableFindingText.tsx";
import { Button } from "@/components/ui/button";
import { HelpTip } from "@/components/help-tip";
import { cn } from "@/lib/utils";
import { PanelLink } from "../task-tools/PanelLink.tsx";
import { knownCommits, ReferenceText } from "../../app/ReferenceText.tsx";
import { ReferenceLink } from "../../app/ReferenceLink.tsx";
import { formatDate, formatList, type MessageKey } from "@bakery/i18n";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { type AttentionItem, attentionItems } from "./attention.ts";
import {
  limitMinutes,
  nameList,
  orderChecks,
  tookCell,
  tryKey,
} from "./check-copy.ts";
import { mergeStepCopy } from "./merge-copy.ts";
import type { CheckRow, DeliveryModel, FindingRow, Try } from "./model.ts";
import { environmentWord, releaseDetails } from "./release-copy.ts";
import type { DeliveryTrace, TracePart } from "./trace.ts";

const SHOWN = 5;

const CHECK_ICON = {
  passed: CircleCheckIcon,
  failed: CircleXIcon,
  pending: ClockIcon,
  unavailable: TriangleAlertIcon,
  canceled: BanIcon,
} as const;

const CHECK_ICON_COLOUR = {
  passed: "text-emerald-600 dark:text-emerald-400",
  failed: "text-destructive",
  pending: "text-muted-foreground",
  unavailable: "text-amber-600 dark:text-amber-400",
  canceled: "text-muted-foreground",
} as const;

const LABEL = "text-xs font-medium text-muted-foreground";

const CHECK_LABEL: Readonly<Record<CheckRow["result"], MessageKey>> = {
  passed: "tasks.delivery.check.passed",
  failed: "tasks.delivery.check.failed",
  pending: "tasks.delivery.check.running",
  unavailable: "tasks.delivery.check.unavailable",
  canceled: "tasks.delivery.check.canceled",
};

const SEVERITY_LABEL: Readonly<Record<FindingRow["severity"], MessageKey>> = {
  blocker: "tasks.delivery.severity.blocker",
  major: "tasks.delivery.severity.major",
  minor: "tasks.delivery.severity.minor",
  note: "tasks.delivery.severity.note",
};

type Column<Row> = Readonly<{
  id: string;
  header: ReactNode;
  cell: (row: Row) => ReactNode;
  width?: string;
  align?: "end";
}>;

const TEXT_LINK_CLASS =
  "rounded-sm text-foreground underline underline-offset-2 hover:no-underline";

function TextLink(
  props: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "className" | "style">,
) {
  return (
    <a
      {...props}
      className={TEXT_LINK_CLASS}
    />
  );
}

function Rows<Row>(
  {
    caption,
    columns,
    dense = false,
    headings = false,
    phone,
    rowKey,
    rows,
    testId,
  }: Readonly<
    {
      caption: string;
      dense?: boolean;
      headings?: boolean;
      columns: readonly Column<Row>[];
      phone: (row: Row) => Readonly<{
        title: ReactNode;
        status?: ReactNode;
        lines: readonly ReactNode[];
      }>;
      rowKey: (row: Row) => string;
      rows: readonly Row[];
      testId: string;
    }
  >,
) {
  const narrow = useShellViewport() === "phone";
  const size = dense ? "text-xs" : "text-sm";
  if (narrow) {
    return (
      <ul
        data-testid={testId}
        aria-label={caption}
        className={cn("flex flex-col divide-y divide-border/60", size)}
      >
        {rows.map((row) => {
          const shown = phone(row);
          return (
            <li className="flex flex-col gap-0.5 py-1.5" key={rowKey(row)}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1 wrap-break-word">
                  {shown.title}
                </div>
                {shown.status === undefined
                  ? null
                  : <div className="shrink-0">{shown.status}</div>}
              </div>
              {shown.lines.map((line, index) => (
                <div className="min-w-0 wrap-break-word" key={index}>
                  {line}
                </div>
              ))}
            </li>
          );
        })}
      </ul>
    );
  }
  return (
    <div data-testid={testId}>
      <table
        className={cn("w-full table-fixed border-collapse text-left", size)}
      >
        <caption className="sr-only">{caption}</caption>
        <colgroup>
          {columns.map((column) => (
            <col className={column.width} key={column.id} />
          ))}
        </colgroup>
        <thead
          className={headings ? "text-xs text-muted-foreground" : "sr-only"}
        >
          <tr className="h-7">
            {columns.map((column) => (
              <th
                className={cn(
                  "pr-3 font-normal last:pr-0",
                  column.width,
                  column.align === "end" && "text-right",
                )}
                key={column.id}
                scope="col"
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr className="h-7 border-t border-border/60" key={rowKey(row)}>
              {columns.map((column) => (
                <td
                  className={cn(
                    "py-1 pr-3 align-top wrap-break-word last:pr-0",
                    column.width,
                    column.align === "end" && "text-right",
                  )}
                  key={column.id}
                >
                  {column.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Attention(
  { items, onOpenRules }: Readonly<{
    items: readonly AttentionItem[];
    onOpenRules: () => void;
  }>,
) {
  const { translate: t } = useI18n();
  const [all, setAll] = useState(false);
  if (items.length === 0) return null;
  const shown = all ? items : items.slice(0, SHOWN);
  const what = (item: AttentionItem) =>
    item.kind === "evidence"
      ? <span>{t("tasks.delivery.attention.evidence")}</span>
      : item.kind === "finding"
      ? (
        <div className="flex flex-col">
          <span>{t("tasks.delivery.attention.finding")}</span>
          <code className="font-mono text-xs break-all">
            {item.line === null ? item.path : `${item.path}:${item.line}`}
          </code>
        </div>
      )
      : <span className="font-mono text-xs">{item.name}</span>;
  const why = (item: AttentionItem) =>
    item.kind === "evidence"
      ? null
      : item.kind === "finding"
      ? (
        <ExpandableFindingText
          hideLabel={t("tasks.delivery.showLess")}
          showLabel={t("tasks.delivery.showAll")}
        >
          {item.text}
        </ExpandableFindingText>
      )
      : <span>{t(item.why.key, item.why.values)}</span>;
  const link = (item: AttentionItem) =>
    item.kind === "finding" || item.kind === "evidence"
      ? null
      : item.rule
      ? (
        <TextLink
          href="#run-details"
          onClick={(event) => {
            event.preventDefault();
            onOpenRules();
          }}
        >
          {t("tasks.delivery.attention.openRules")}
        </TextLink>
      )
      : item.evidenceVersionId === null
      ? null
      : (
        <PanelLink
          item={{ kind: "file", id: item.evidenceVersionId }}
          href={`/files/versions/${item.evidenceVersionId}`}
          className={TEXT_LINK_CLASS}
          fallback="new-tab"
        >
          {t("tasks.delivery.check.openOutput")}
        </PanelLink>
      );
  return (
    <div
      data-testid="delivery-attention"
      className="flex flex-col gap-1 px-3 py-2"
    >
      <p className={LABEL}>{t("tasks.delivery.attention.label")}</p>
      <Rows
        caption={t("tasks.delivery.attention.label")}
        columns={[
          {
            id: "what",
            header: t("tasks.delivery.attention.colItem"),
            cell: what,
            width: "w-1/3",
          },
          {
            id: "why",
            header: t("tasks.delivery.attention.colWhy"),
            cell: why,
          },
          {
            id: "link",
            header: t("tasks.delivery.attention.colLink"),
            cell: link,
            width: "w-1/5",
            align: "end",
          },
        ]}
        phone={(item) => ({
          title: what(item),
          lines: [why(item), link(item)].filter((line) => line !== null),
        })}
        rowKey={(item) => `${item.kind}-${item.id}`}
        rows={shown}
        testId="delivery-attention-rows"
      />
      {!all && items.length > SHOWN && (
        <Button
          className="self-start pointer-coarse:h-11"
          onClick={() => setAll(true)}
          size="sm"
          type="button"
          variant="ghost"
        >
          {t("tasks.delivery.showAll")}
        </Button>
      )}
    </div>
  );
}

function Line(
  { children, done, notRun = false, testId }: Readonly<{
    children: ReactNode;
    done: boolean;
    notRun?: boolean;
    testId: string;
  }>,
) {
  const Icon = notRun ? CircleDashedIcon : done ? CheckIcon : ClockIcon;
  return (
    <div
      data-line="status"
      data-not-run={notRun ? "" : undefined}
      data-testid={testId}
      className="flex min-h-7 items-start gap-2 px-3 py-1"
    >
      <Icon
        aria-hidden="true"
        className={cn(
          "mt-0.5 size-4 shrink-0",
          done
            ? "text-emerald-600 dark:text-emerald-400"
            : "text-muted-foreground",
        )}
      />
      <div className="min-w-0 flex-1 wrap-break-word">{children}</div>
    </div>
  );
}

function PathPart(
  { part, known }: Readonly<{
    part: TracePart;
    known: ReturnType<typeof knownCommits>;
  }>,
) {
  const { translate: t } = useI18n();
  switch (part.kind) {
    case "issue":
      return (
        <>
          {t("core.reference.kind.issue")}{" "}
          <ReferenceLink
            external
            href={part.url}
            kind="issue"
            value={part.key}
          />
        </>
      );
    case "pullRequest":
      return (
        <>
          {t("core.reference.kind.pullRequest")}{" "}
          <ReferenceLink
            external
            href={part.url}
            kind="pullRequest"
            value={`#${part.number}`}
          />
        </>
      );
    case "merged":
      return (
        <>
          <ReferenceText
            known={known}
            text={t("tasks.delivery.path.merged", {
              commit: shortCommit(part.sha),
            })}
          />
        </>
      );
    case "running":
      return (
        <>
          {t("tasks.delivery.path.running", {
            environment: environmentWord(t, part.environment),
          })}
        </>
      );
  }
}

function PathLine({ parts }: Readonly<{ parts: readonly TracePart[] }>) {
  const known = knownCommits(
    parts.flatMap((part) => part.kind === "merged" ? [part.sha] : []),
  );
  return (
    <Line done key="path" testId="delivery-path-line">
      <p>
        {parts.map((part, index) => (
          <Fragment key={part.kind}>
            <PathPart known={known} part={part} />
            {index === parts.length - 1 ? null : (
              <>
                <span aria-hidden="true">&nbsp;·</span>
                {" "}
              </>
            )}
          </Fragment>
        ))}
      </p>
    </Line>
  );
}

function Settled(
  { model, trace }: Readonly<
    { model: DeliveryModel; trace: DeliveryTrace | null }
  >,
) {
  const { locale, timeZone, translate: t } = useI18n();
  const { checks, review, now } = model;
  const reviewAskedForChanges = now.kind === "stopped" &&
    now.reason === "verifier_requested_changes";
  const reviewDidNotFinish = now.kind === "stopped" &&
    (now.reason === "reviewer_unavailable" || now.reason === "review_failed");
  const lines: ReactNode[] = [];
  if (checks.rows.length === 0) {
    lines.push(
      <Line
        done={false}
        key="checks"
        notRun={model.runEnded}
        testId="delivery-settled-checks"
      >
        <p>
          {t(
            model.runEnded
              ? "tasks.delivery.settled.checksNoneRan"
              : "tasks.delivery.settled.checksNone",
          )}
        </p>
      </Line>,
    );
    if (reviewDidNotFinish) {
      lines.push(
        <Line done={false} key="review" notRun testId="delivery-settled-review">
          <p>{t("tasks.delivery.settled.reviewDidNotFinish")}</p>
        </Line>,
      );
    } else if (model.runEnded && review === null) {
      lines.push(
        <Line done={false} key="review" notRun testId="delivery-settled-review">
          <p>{t("tasks.delivery.settled.reviewNoneRan")}</p>
        </Line>,
      );
    }
  } else {
    if (checks.running > 0 && !model.runEnded) {
      lines.push(
        <Line done={false} key="checks" testId="delivery-settled-checks">
          <p>
            {t("tasks.delivery.settled.checksProgress", {
              done: checks.total - checks.running,
              total: checks.total,
            })}
          </p>
        </Line>,
      );
    } else if (checks.passed > 0) {
      lines.push(
        <Line done key="checks" testId="delivery-settled-checks">
          <p>
            {t("tasks.delivery.settled.checksPassed", { count: checks.passed })}
          </p>
        </Line>,
      );
    }
    if (reviewDidNotFinish) {
      lines.push(
        <Line done={false} key="review" notRun testId="delivery-settled-review">
          <p>{t("tasks.delivery.settled.reviewDidNotFinish")}</p>
        </Line>,
      );
    } else if (review === null) {
      lines.push(
        <Line
          done={false}
          key="review"
          notRun={model.runEnded}
          testId="delivery-settled-review"
        >
          <p>
            {t(
              model.runEnded
                ? "tasks.delivery.settled.reviewNoneRan"
                : "tasks.delivery.settled.reviewNotStarted",
            )}
          </p>
        </Line>,
      );
    } else if (review.status === "running" || review.olderSha !== null) {
      if (!model.runEnded) {
        lines.push(
          <Line done={false} key="review" testId="delivery-settled-review">
            <p>{t("tasks.delivery.settled.reviewInProgress")}</p>
          </Line>,
        );
      }
    } else if (review.status === "approved" && !reviewAskedForChanges) {
      lines.push(
        <Line done key="review" testId="delivery-settled-review">
          <p>{t("tasks.delivery.settled.reviewClean")}</p>
        </Line>,
      );
    }
  }
  if (review?.accepted != null) {
    const date = formatDate(new Date(review.accepted.at), locale, {
      dateStyle: "medium",
      timeZone,
    });
    lines.push(
      <Line done key="accepted" testId="delivery-review-accepted">
        <LedText lead={t("tasks.delivery.settled.acceptedLead")}>
          {review.accepted.by === null
            ? t("tasks.delivery.settled.acceptedNoName", {
              date,
              reason: review.accepted.reason,
            })
            : t("tasks.delivery.settled.acceptedBy", {
              name: review.accepted.by,
              date,
              reason: review.accepted.reason,
            })}
        </LedText>
      </Line>,
    );
  }
  const pullRequest = trace !== null || model.approval?.state !== "approved"
    ? null
    : model.afterApproval.pullRequest;
  if (trace !== null && trace.path.length > 0) {
    lines.push(<PathLine key="path" parts={trace.path} />);
  }
  if (pullRequest !== null) {
    lines.push(
      <Line done key="pull-request" testId="delivery-pull-request-line">
        <p>
          {t("core.reference.kind.pullRequest")}{" "}
          <ReferenceLink
            external
            href={pullRequest.url}
            kind="pullRequest"
            value={`#${pullRequest.providerNumber}`}
          />
        </p>
      </Line>,
    );
  }
  if (lines.length === 0) return null;
  return (
    <div data-testid="delivery-settled" className="flex flex-col py-1">
      {lines}
    </div>
  );
}

function Tried(
  { fixing, commits }: Readonly<{
    fixing: DeliveryModel["fixing"];
    commits: DeliveryModel["commits"];
  }>,
) {
  const { locale, translate: t } = useI18n();
  if (fixing === null || fixing.tries.length === 0) return null;
  const known = knownCommits(commits);
  const minutes = limitMinutes(fixing.limits.durationMs);
  const names = (all: readonly string[]) => {
    const { shown, more } = nameList(all);
    const list = formatList(shown, locale);
    return more === 0
      ? list
      : t("tasks.delivery.fixing.tried.andMore", { names: list, count: more });
  };
  const asked = (entry: Try) =>
    t(
      tryKey({
        checks: entry.checkNames.length,
        blocking: entry.blocking,
      }),
      {
        checks: entry.checkNames.length,
        names: names(entry.checkNames),
        blocking: entry.blocking,
      },
    );
  return (
    <Fold summary={t("tasks.delivery.links.tried")} testId="delivery-tried">
      <div className="flex flex-col gap-1">
        <Rows
          caption={t("tasks.delivery.links.tried")}
          columns={[
            {
              id: "try",
              header: t("tasks.delivery.details.colTry"),
              cell: (entry: Try) => (
                <span>
                  {t("tasks.delivery.fixing.tried.try", { n: entry.n })}
                </span>
              ),
              width: "w-[14%]",
            },
            {
              id: "asked",
              header: t("tasks.delivery.details.colAsked"),
              cell: (entry: Try) => <span>{asked(entry)}</span>,
            },
            {
              id: "commit",
              header: t("tasks.delivery.details.colCommit"),
              cell: (entry: Try) => (
                <ReferenceText known={known} text={entry.sha} />
              ),
              width: "w-[14%]",
            },
          ]}
          phone={(entry: Try) => ({
            title: t("tasks.delivery.fixing.tried.try", { n: entry.n }),
            status: <ReferenceText known={known} text={entry.sha} />,
            lines: [<span key="asked">{asked(entry)}</span>],
          })}
          rowKey={(entry: Try) =>
            String(entry.n)}
          rows={fixing.tries}
          testId="delivery-tried-rows"
        />
        <p className="text-xs text-muted-foreground">
          {minutes === null
            ? t("tasks.delivery.fixing.tried.limitTries", {
              max: fixing.limits.max,
            })
            : t("tasks.delivery.fixing.tried.limit", {
              max: fixing.limits.max,
              minutes,
            })}
        </p>
      </div>
    </Fold>
  );
}

function ChecksTable(
  { caption, rows }: Readonly<{ caption: string; rows: readonly CheckRow[] }>,
) {
  const { translate: t } = useI18n();
  const result = (row: CheckRow) => {
    const Icon = CHECK_ICON[row.result];
    return (
      <span className="inline-flex items-center gap-1.5">
        <Icon
          aria-hidden="true"
          className={cn("size-3.5 shrink-0", CHECK_ICON_COLOUR[row.result])}
        />
        {t(CHECK_LABEL[row.result])}
      </span>
    );
  };
  const took = (row: CheckRow) => {
    const cell = tookCell(row);
    return cell === null
      ? (row.rule ? t("tasks.delivery.details.rule") : "")
      : t(cell.key, "values" in cell ? cell.values : undefined);
  };
  const exit = (row: CheckRow) =>
    row.exitCode === null ? "" : String(row.exitCode);
  const link = (row: CheckRow) =>
    row.evidenceVersionId === null ? null : (
      <PanelLink
        item={{ kind: "file", id: row.evidenceVersionId }}
        href={`/files/versions/${row.evidenceVersionId}`}
        className={TEXT_LINK_CLASS}
        fallback="new-tab"
      >
        {t("tasks.delivery.check.openOutput")}
      </PanelLink>
    );
  return (
    <Rows
      caption={caption}
      columns={[
        {
          id: "name",
          header: t("tasks.delivery.details.colCheck"),
          cell: (row: CheckRow) => <span className="font-mono">{row.name}
          </span>,
        },
        {
          id: "result",
          header: t("tasks.delivery.details.colResult"),
          cell: result,
          width: "w-[18%]",
        },
        {
          id: "took",
          header: t("tasks.delivery.details.colTook"),
          cell: (row: CheckRow) => (
            <span className="text-muted-foreground tabular-nums">
              {took(row)}
            </span>
          ),
          width: "w-[16%]",
          align: "end",
        },
        {
          id: "exit",
          header: t("tasks.delivery.details.colExit"),
          cell: (row: CheckRow) => (
            <span className="text-muted-foreground tabular-nums">
              {exit(row)}
            </span>
          ),
          width: "w-[14%]",
          align: "end",
        },
        {
          id: "link",
          header: (
            <span className="sr-only">
              {t("tasks.delivery.attention.colLink")}
            </span>
          ),
          cell: link,
          width: "w-1/5",
          align: "end",
        },
      ]}
      dense
      phone={(row: CheckRow) => ({
        title: <span className="font-mono">{row.name}</span>,
        status: result(row),
        lines: [
          <span className="text-muted-foreground tabular-nums" key="took">
            {took(row)}
            {exit(row) === ""
              ? ""
              : ` · ${t("tasks.delivery.details.colExit")} ${exit(row)}`}
          </span>,
          link(row),
        ].filter((line) => line !== null),
      })}
      headings
      rowKey={(row: CheckRow) => row.id}
      rows={rows}
      testId="delivery-checks-rows"
    />
  );
}

function LedText(
  { children, lead }: Readonly<{ children: ReactNode; lead: string }>,
) {
  return (
    <div className="flex min-w-0 flex-col">
      <p className={LABEL}>{lead}</p>
      <p data-led="text">{children}</p>
    </div>
  );
}

function Fold(
  { children, summary, testId }: Readonly<{
    children: ReactNode;
    summary: string;
    testId: string;
  }>,
) {
  return (
    <details data-testid={testId} className="min-w-0 open:basis-full">
      <summary className="flex h-7 w-fit cursor-pointer list-none items-center gap-1 rounded-sm text-xs text-muted-foreground select-none hover:text-foreground pointer-coarse:h-11 [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon
          aria-hidden="true"
          className="size-3.5 shrink-0 transition-transform [[open]>summary>&]:rotate-90"
        />
        {summary}
      </summary>
      <div className="flex flex-col gap-3 pt-1 pb-2">{children}</div>
    </details>
  );
}

function ReleaseGroup(
  { goBackButton, known, release }: Readonly<{
    goBackButton: ReactNode;
    known: ReturnType<typeof knownCommits>;
    release: NonNullable<DeliveryModel["release"]>;
  }>,
) {
  const { translate: t } = useI18n();
  const details = releaseDetails(
    t,
    release,
    shortCommit,
  );
  return (
    <div
      data-testid="delivery-release-details"
      className="flex flex-col items-start gap-1"
    >
      <p className="font-medium">
        {t("tasks.delivery.release.details.title")}
      </p>
      <LedText lead={t("tasks.delivery.release.details.this")}>
        <ReferenceText known={known} text={details.thisRelease} />
      </LedText>
      {details.before === null
        ? null
        : (
          <LedText lead={t("tasks.delivery.release.details.before")}>
            <ReferenceText known={known} text={details.before} />
          </LedText>
        )}
      {goBackButton}
    </div>
  );
}

function Details(
  { goBackButton, model }: Readonly<{
    model: DeliveryModel;
    goBackButton: ReactNode;
  }>,
) {
  const { translate: t } = useI18n();
  const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (copied !== "copied") return;
    const timer = globalThis.setTimeout(() => setCopied("idle"), 2500);
    return () => globalThis.clearTimeout(timer);
  }, [copied]);
  const { checks, review } = model;
  const after = model.approval?.state === "approved"
    ? model.afterApproval
    : null;
  const pullRequest = after?.pullRequest ?? null;
  const mergeCommit = pullRequest?.mergedSha ?? null;
  const mergeStep = mergeStepCopy(t, {
    merge: model.merge,
    pullRequest,
    mergeCommit,
  });
  const copyMergeCommit = async () => {
    if (mergeCommit === null) return;
    try {
      await navigator.clipboard.writeText(mergeCommit);
      setCopied("copied");
    } catch {
      setCopied("failed");
    }
  };
  const helpTip = (key: "checks" | "review") => (
    <HelpTip
      label={t(`tasks.delivery.help.${key}.label` as MessageKey)}
    >
      {t(`tasks.delivery.help.${key}.text` as MessageKey)}
    </HelpTip>
  );
  const commit = model.headSha === null
    ? t("tasks.delivery.changes.preparing")
    : model.baseSha === null
    ? t("tasks.delivery.changes.summaryNoBase", {
      head: shortCommit(model.headSha),
    })
    : t("tasks.delivery.changes.summary", {
      head: shortCommit(model.headSha),
      base: shortCommit(model.baseSha),
    });
  const known = knownCommits(model.commits);
  const current = orderChecks(
    checks.rows.filter((row) => row.olderSha === null),
  );
  const older = checks.rows.filter((row) => row.olderSha !== null);
  const olderShas = [...new Set(older.map((row) => row.olderSha as string))];
  const attentionIds = new Set(
    attentionItems(model).flatMap((item) =>
      item.kind === "finding" ? [item.id] : []
    ),
  );
  const accepted = review?.accepted != null;
  const findings = review?.findings ?? [];
  const acceptedFindings = accepted
    ? findings.filter((finding) => finding.blocking)
    : [];
  const notes = findings.filter((finding) =>
    !attentionIds.has(finding.id) && !acceptedFindings.includes(finding)
  );
  const findingLine = (finding: FindingRow) => (
    <p key={finding.id}>
      <span className="font-medium">
        {t(SEVERITY_LABEL[finding.severity])}
      </span>{" "}
      {finding.body}{" "}
      <code className="font-mono text-xs break-all">
        {finding.line === null
          ? finding.path
          : `${finding.path}:${finding.line}`}
      </code>
    </p>
  );
  const reviewSummary = review === null
    ? t("tasks.delivery.review.none")
    : review.status === "approved"
    ? t("tasks.delivery.review.approved", { count: review.others })
    : review.status === "running"
    ? t("tasks.delivery.review.running")
    : review.status === "failed"
    ? t("tasks.delivery.review.failed")
    : review.others === 0
    ? t("tasks.delivery.review.changesBlockingOnly", {
      blocking: review.blocking,
    })
    : t("tasks.delivery.review.changes", {
      blocking: review.blocking,
      others: review.others,
    });
  return (
    <Fold summary={t("tasks.delivery.links.details")} testId="delivery-details">
      <LedText lead={t("tasks.delivery.details.commit")}>
        <ReferenceText known={known} text={commit} />
      </LedText>
      {model.release === null ? null : (
        <ReleaseGroup
          goBackButton={goBackButton}
          known={known}
          release={model.release}
        />
      )}
      {checks.rows.length === 0 ? null : (
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-1.5">
            <p className={LABEL}>{t("tasks.delivery.checks.title")}</p>
            {helpTip("checks")}
          </div>
          {current.length === 0 ? null : (
            <ChecksTable
              caption={t("tasks.delivery.checks.title")}
              rows={current}
            />
          )}
          {olderShas.map((sha) => (
            <div className="flex flex-col gap-1 pt-2" key={sha}>
              <p className={LABEL}>
                <ReferenceText
                  known={known}
                  text={t("tasks.delivery.details.earlier", { sha })}
                />
              </p>
              <ChecksTable
                caption={t("tasks.delivery.details.earlier", { sha })}
                rows={older.filter((row) =>
                  row.olderSha === sha
                )}
              />
            </div>
          ))}
        </div>
      )}
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-1.5">
          <p className={LABEL}>{t("tasks.delivery.review.title")}</p>
          {helpTip("review")}
        </div>
        <p>{reviewSummary}</p>
        {acceptedFindings.length === 0
          ? null
          : (
            <div className="flex flex-col gap-1">
              <p className="text-xs text-muted-foreground">
                {t("tasks.delivery.details.acceptedFindings")}
              </p>
              {acceptedFindings.map(findingLine)}
            </div>
          )}
        {notes.length === 0 ? null : (
          <Fold
            summary={t("tasks.delivery.details.notesShow", {
              count: notes.length,
            })}
            testId="delivery-review-notes"
          >
            <div className="flex flex-col gap-1">{notes.map(findingLine)}</div>
          </Fold>
        )}
      </div>
      {after === null ? null : (
        <div className="flex flex-col items-start gap-1">
          <p>
            <ReferenceText known={known} text={mergeStep.summary} />
          </p>
          {mergeCommit === null ? null : (
            <Button
              className="pointer-coarse:h-11"
              onClick={() => void copyMergeCommit()}
              size="sm"
              type="button"
              variant="outline"
            >
              {t(
                copied === "copied"
                  ? "tasks.delivery.afterApproval.merge.copied"
                  : copied === "failed"
                  ? "tasks.delivery.afterApproval.merge.copyFailed"
                  : "tasks.delivery.afterApproval.merge.copy",
              )}
            </Button>
          )}
          {after.others.length === 0 ? null : (
            <Fold
              summary={t("tasks.delivery.afterApproval.earlier", {
                count: after.others.length,
              })}
              testId="delivery-earlier-pull-requests"
            >
              <ul className="flex flex-col gap-1">
                {after.others.map((other) => (
                  <li
                    className="flex items-center gap-2"
                    key={other.providerNumber}
                  >
                    <ReferenceLink
                      external
                      href={other.url}
                      kind="pullRequest"
                      value={`#${other.providerNumber}`}
                    />
                    <span className="text-xs text-muted-foreground">
                      {t(
                        `tasks.delivery.afterApproval.status.${other.status}` as MessageKey,
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </Fold>
          )}
        </div>
      )}
    </Fold>
  );
}

export function DeliveryBody(
  { goBackButton, model, onOpenRules, trace }: Readonly<{
    goBackButton: ReactNode;
    model: DeliveryModel;
    onOpenRules: () => void;
    trace: DeliveryTrace | null;
  }>,
) {
  return (
    <>
      <Attention
        items={attentionItems(model, trace?.unknownEvidence === true)}
        onOpenRules={onOpenRules}
      />
      <Settled model={model} trace={trace} />
      {model.checks.rows.length === 0 && model.review === null &&
          model.release === null
        ? null
        : (
          <div className="flex flex-wrap items-start gap-x-4 px-3 py-0.5">
            <Tried commits={model.commits} fixing={model.fixing} />
            <Details goBackButton={goBackButton} model={model} />
          </div>
        )}
    </>
  );
}
