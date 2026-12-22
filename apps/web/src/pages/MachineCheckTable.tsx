import {
  DataTable,
  ExpandableText,
  StackedRow,
} from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";
import type { MessageArguments, MessageKey, Translator } from "@bakery/i18n";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { useShellViewport } from "../app/responsive.ts";
import {
  type CheckResult,
  type CheckRow,
  groupCheckRows,
} from "./machine-checks.ts";
import { checkInfo, HARNESS_CHECK_NAME_KEY } from "./machine-page-state.ts";

function message(
  translate: Translator,
  key: string,
  arguments_?: MessageArguments,
): string {
  return translate(key as MessageKey, arguments_);
}

const RESULT_BADGE = {
  pass: { variant: "secondary", key: "machines.checks.passed" },
  fail: { variant: "destructive", key: "machines.checks.failed" },
  unknown: { variant: "outline", key: "machines.checks.unknown" },
  not_applicable: { variant: "outline", key: "machines.checks.notApplicable" },
} as const satisfies Record<CheckResult, unknown>;

const OUT_OF_DATE = {
  variant: "outline",
  key: "machines.checks.outOfDate",
} as const;

export function MachineCheckTable(
  { rows, reachable, formatDate, noCodingAgent }: {
    readonly noCodingAgent: boolean;
    readonly rows: readonly CheckRow[];
    readonly reachable: boolean;
    readonly formatDate: (value: string) => string;
  },
) {
  const { translate } = useI18n();
  const phone = useShellViewport() === "phone";
  const name = (row: CheckRow) => {
    const info = checkInfo(row.checkId);
    if (info.nameKey === null) return row.checkId;
    if (info.nameKey === HARNESS_CHECK_NAME_KEY && info.agent !== null) {
      return message(translate, info.nameKey, {
        agent: message(translate, `machines.agent.${info.agent}`),
      });
    }
    return row.agent && info.nameKey.endsWith(".model")
      ? message(translate, "machines.check.name.capability.modelAgent", {
        agent: message(translate, `machines.agent.${row.agent}`),
      })
      : message(translate, info.nameKey, { agent: "" });
  };
  const outOfDate = (row: CheckRow) => !reachable && row.result === "unknown";
  const result = (row: CheckRow) => {
    const badge = outOfDate(row) ? OUT_OF_DATE : RESULT_BADGE[row.result];
    return (
      <Badge variant={badge.variant}>{message(translate, badge.key)}</Badge>
    );
  };
  const checked = (row: CheckRow) =>
    row.observedAt === null ? "—" : formatDate(row.observedAt);
  const advice = (row: CheckRow) => {
    if (row.result === "pass" || row.result === "not_applicable") return "—";
    const fix = outOfDate(row)
      ? "machines.checks.outOfDateAdvice"
      : row.result === "unknown"
      ? "machines.checks.couldNotRun"
      : noCodingAgent && row.checkId === "capability:model"
      ? "machines.check.fix.capability.modelNoAgent"
      : checkInfo(row.checkId).fixKey;
    const reason = row.reason ??
      (row.result === "fail"
        ? message(translate, "machines.checks.noReason")
        : null);
    return (
      <div className="flex flex-col gap-2">
        {fix ? <p className="text-sm">{message(translate, fix)}</p> : null}
        {reason
          ? (
            <ExpandableText
              lines={6}
              showLabel={message(translate, "machines.checks.showMore")}
              hideLabel={message(translate, "machines.checks.showLess")}
            >
              {reason}
            </ExpandableText>
          )
          : null}
      </div>
    );
  };
  return (
    <div className="flex flex-col gap-4">
      {rows.some((row) => row.result === "fail" || outOfDate(row))
        ? null
        : (
          <p className="text-sm">
            {message(translate, "machines.checks.none")}
          </p>
        )}
      {groupCheckRows(rows).map((section) => {
        const title = message(
          translate,
          `machines.checks.group.${section.group}`,
        );
        return (
          <div key={section.group} className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold">
              {title}
            </h3>
            {phone
              ? (
                <div className="flex flex-col" role="list" aria-label={title}>
                  {section.rows.map((row) => (
                    <div key={row.key} role="listitem">
                      <StackedRow title={name(row)} status={result(row)}>
                        {row.observedAt === null
                          ? null
                          : (
                            <p className="text-xs text-foreground/70">
                              {message(translate, "machines.checks.checkedAt", {
                                time: checked(row),
                              })}
                            </p>
                          )}
                        {advice(row) === "—" ? null : advice(row)}
                      </StackedRow>
                    </div>
                  ))}
                </div>
              )
              : (
                <DataTable
                  caption={title}
                  captionHidden
                  columns={[
                    {
                      id: "check",
                      width: "22%",
                      header: message(translate, "machines.checks.col.check"),
                      cell: name,
                    },
                    {
                      id: "result",
                      width: "18%",
                      header: message(translate, "machines.checks.col.result"),
                      cell: result,
                    },
                    {
                      id: "checked",
                      width: "22%",
                      header: message(translate, "machines.checks.col.checked"),
                      cell: checked,
                    },
                    {
                      id: "fix",
                      width: "38%",
                      header: message(translate, "machines.checks.col.fix"),
                      cell: advice,
                    },
                  ]}
                  emptyMessage={message(translate, "machines.checks.none")}
                  getRowKey={(row) => row.key}
                  rows={section.rows}
                />
              )}
          </div>
        );
      })}
    </div>
  );
}
