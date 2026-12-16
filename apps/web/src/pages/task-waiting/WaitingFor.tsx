import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { HelpTip } from "@/components/help-tip";
import { Notice } from "../task-conversation/Notice.tsx";
import { formatDate } from "@bakery/i18n";
import { useBakeryApi } from "../../api/context.tsx";
import { runRequestsQueryOptions } from "../../api/query.ts";
import { failureStatus } from "../../app/async-state.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { stepTitleAmong } from "../task-timeline.ts";
import {
  expiryOutcome,
  fallbackLines,
  type StepProgress,
  type WaitingLine,
  waitingLines,
} from "./waiting-for-model.ts";

export function WaitingFor(
  { runId, steps, runFailed, namedStepKey = null }: Readonly<{
    namedStepKey?: string | null;
    runId: string;
    steps: readonly StepProgress[];
    runFailed: boolean;
  }>,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate, locale, timeZone } = useI18n();
  const read = useQuery(runRequestsQueryOptions(api, scope, runId));
  if (read.isError && read.data === undefined) {
    return [403, 404].includes(failureStatus(read.error) ?? 0) ? null : (
      <Notice
        tone="warning"
        action={
          <Button
            size="sm"
            variant="outline"
            className="pointer-coarse:h-11"
            onClick={() => void read.refetch()}
          >
            {translate("tasks.waitingFor.retry")}
          </Button>
        }
      >
        {translate("tasks.waitingFor.loadFailed")}
      </Notice>
    );
  }
  const requests = read.data?.requests ?? [];
  const lines = waitingLines(requests).filter((line) =>
    !runFailed || line.kind === "expired"
  );
  const fallbacks = runFailed ? [] : fallbackLines(requests);
  if (lines.length === 0 && fallbacks.length === 0) return null;
  const list = new Intl.ListFormat(locale);
  const date = (iso: string) =>
    formatDate(new Date(iso), locale, { timeZone, dateStyle: "medium" });
  const moment = (iso: string) =>
    formatDate(new Date(iso), locale, {
      timeZone,
      dateStyle: "medium",
      timeStyle: "short",
    });
  const words = (line: WaitingLine) => {
    switch (line.kind) {
      case "waiting":
        return translate("tasks.waitingFor.waiting", {
          who: list.format(line.who),
        });
      case "next":
        return line.next === null
          ? translate("tasks.waitingFor.nextUnknown", {
            who: list.format(line.who),
            time: moment(line.dueAt),
          })
          : translate("tasks.waitingFor.next", {
            who: list.format(line.who),
            time: moment(line.dueAt),
            next: line.next,
          });
      case "passedOn":
        return translate("tasks.waitingFor.passedOn", {
          first: list.format(line.first),
          next: list.format(line.next),
          time: moment(line.askedAt),
        });
      case "expired":
        return translate(
          `tasks.waitingFor.${expiryOutcome(steps, line.stepKey)}`,
          { date: date(line.expiresAt) },
        );
    }
  };
  return (
    <div data-ui-region="waiting-for" className="flex flex-col gap-1">
      {lines.map((line) => (
        <div
          data-step-key={line.stepKey}
          className="flex flex-col gap-1"
          key={line.stepKey}
        >
          {lines.length > 1
            ? (
              <p className="text-xs text-muted-foreground">
                {stepTitleAmong(translate, steps, line.stepKey)}
              </p>
            )
            : null}
          <div className="flex flex-wrap items-center gap-2 text-sm text-foreground">
            {line.kind === "waiting" && line.stepKey === namedStepKey
              ? null
              : <p>{words(line)}</p>}
            {line.kind === "expired"
              ? null
              : (
                <div className="flex flex-wrap items-center gap-1">
                  <p>
                    {translate("tasks.waitingFor.expires", {
                      date: date(line.expiresAt),
                    })}
                  </p>
                  <HelpTip
                    label={translate("tasks.waitingFor.expiryHelpLabel")}
                  >
                    {translate("tasks.waitingFor.expiryHelp")}
                  </HelpTip>
                </div>
              )}
          </div>
        </div>
      ))}
      {fallbacks.map((line) => (
        <p
          key={line.name + line.owner}
          className="text-xs text-muted-foreground"
        >
          {translate("tasks.waitingFor.fallback", line)}
        </p>
      ))}
    </div>
  );
}
