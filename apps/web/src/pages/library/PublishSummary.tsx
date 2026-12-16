import { Button } from "@/components/ui/button";
import type { MessageKey } from "@bakery/i18n";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { PublishChanges } from "./publish-changes.ts";
import type { PublishCheckLine } from "./editor-validation.ts";

type PublishKey = MessageKey extends infer Key
  ? Key extends `library.editor.publish.${infer Suffix}` ? Suffix : never
  : never;

export function PublishSummary(
  {
    changes,
    inUseRevision,
    publishedBefore,
    startsChanged,
    checkLine,
    onCheckAgain,
  }: {
    readonly changes: PublishChanges;
    readonly inUseRevision: number | null;
    readonly publishedBefore: boolean;
    readonly startsChanged: boolean;
    readonly checkLine: PublishCheckLine;
    readonly onCheckAgain: () => void;
  },
) {
  const { translate } = useI18n();
  const copy = (key: PublishKey, values?: Record<string, string | number>) =>
    translate(`library.editor.publish.${key}`, values);
  const lists = [
    ["new", changes.added],
    ["changed", changes.changed],
    ["removed", changes.removed],
  ] as const;
  return (
    <div className="flex flex-col gap-1" data-testid="publish-changes">
      <p className="text-sm font-medium">
        {inUseRevision !== null
          ? copy("changesSince", { version: inUseRevision })
          : publishedBefore
          ? translate("library.editor.version.draft")
          : copy("firstVersion")}
      </p>
      {lists.map(([kind, names]) =>
        names.length === 0 ? null : (
          <p className="text-sm" key={kind}>
            {copy(kind, { names: names.join(", ") })}
          </p>
        )
      )}
      {changes.limits.map((limit, index) => (
        <p className="text-sm" key={index}>
          {copy(limit.unit === "tries" ? "limitTries" : "limitItems", {
            name: limit.name,
            max: limit.max,
            was: limit.was,
          })}
        </p>
      ))}
      {changes.teams.map(summaryLine)}
      {changes.reordered
        ? <p className="text-sm">{copy("reordered")}</p>
        : null}
      {changes.grouped ? <p className="text-sm">{copy("grouped")}</p> : null}
      {changes.other ? <p className="text-sm">{copy("other")}</p> : null}
      {changes.settings ? <p className="text-sm">{copy("settings")}</p> : null}
      {startsChanged && inUseRevision !== null
        ? <p className="text-sm">{copy("starts")}</p>
        : null}
      {checkLine === "clean"
        ? <p className="text-sm text-foreground/70">{copy("noProblems")}</p>
        : checkLine === "checking"
        ? <p className="text-sm text-foreground/70">{copy("checking")}</p>
        : checkLine === "failed"
        ? (
          <div
            className="flex flex-wrap items-center gap-2"
            data-testid="publish-check-failed"
          >
            <p className="text-sm">{copy("checkFailed")}</p>
            <Button variant="outline" onClick={onCheckAgain}>
              {translate("library.editor.check.again")}
            </Button>
          </div>
        )
        : null}
    </div>
  );
}

function summaryLine(text: string) {
  return <p className="text-sm" key={text}>{text}</p>;
}
