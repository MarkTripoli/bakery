import type { Ref } from "react";
import { Button } from "@/components/ui/button";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { Notice } from "../task-conversation/Notice.tsx";
import type { TargetFileState } from "./use-task-target.ts";

const TOUCH = "pointer-coarse:h-11";

export function TargetFile(
  { target, reasonId, typeRefused, errorRef, onRemove }: {
    readonly target: TargetFileState;
    readonly reasonId: string;
    readonly typeRefused: boolean;
    readonly errorRef: Ref<HTMLDivElement>;
    readonly onRemove: (() => void) | null;
  },
) {
  const { translate: t } = useI18n();
  if (target.state === "none") return null;
  if (target.state === "loading") {
    return (
      <p
        id={reasonId}
        role="status"
        data-slot="target-file-loading"
        className="font-sans text-sm text-muted-foreground"
      >
        {t("tasks.composer.target.loading")}
      </p>
    );
  }
  if (target.state === "missing" || target.state === "failed") {
    return (
      <div
        data-slot="target-file"
        data-testid="task-target"
        className="flex flex-col items-start gap-2 font-sans"
      >
        <div id={reasonId} className="w-full">
          <Notice
            tone="error"
            action={target.state === "failed"
              ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className={TOUCH}
                  onClick={target.retry}
                >
                  {t("core.actions.retry")}
                </Button>
              )
              : undefined}
          >
            {target.state === "failed" ? t("tasks.fileDetails.failed") : (
              <>
                {t("files.version.notFound.title")}.{" "}
                {t("files.version.notFound.description")}
              </>
            )}
          </Notice>
        </div>
        {onRemove === null ? null : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className={TOUCH}
            onClick={onRemove}
          >
            {t("tasks.composer.target.remove")}
          </Button>
        )}
      </div>
    );
  }
  return (
    <div
      role="list"
      aria-label={t("tasks.composer.target.list")}
      data-slot="target-file"
      data-testid="task-target"
      className="font-sans text-sm text-foreground"
    >
      <div
        role="listitem"
        className="flex flex-col items-start gap-1.5 rounded-lg border bg-card p-3 text-card-foreground"
      >
        <p className="font-medium break-words">
          {t("tasks.composer.target.row", {
            name: target.name,
            number: target.revision,
          })}
        </p>
        {target.revision < target.currentRevision
          ? (
            <p className="text-muted-foreground">
              {t("tasks.composer.target.older", {
                number: target.revision,
                current: target.currentRevision,
              })}
            </p>
          )
          : null}
        {typeRefused || (target.state === "ready" && !target.textual)
          ? (
            <div ref={errorRef} tabIndex={-1}>
              <p
                role={typeRefused ? "alert" : undefined}
                className={typeRefused
                  ? "text-destructive"
                  : "text-muted-foreground"}
              >
                {t("tasks.composer.target.typeUnsupported")}
              </p>
            </div>
          )
          : null}
        {onRemove === null ? null : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className={TOUCH}
            aria-label={t("tasks.composer.target.removeNamed", {
              name: target.name,
            })}
            onClick={onRemove}
          >
            {t("tasks.composer.target.remove")}
          </Button>
        )}
      </div>
    </div>
  );
}
