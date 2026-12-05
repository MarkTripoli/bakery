import type { Ref } from "react";
import * as UI from "@bakery/ui";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { TargetFileState } from "./use-task-target.ts";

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
      <UI.Text id={reasonId} variant="muted" role="status">
        {t("tasks.composer.target.loading")}
      </UI.Text>
    );
  }
  if (target.state === "missing" || target.state === "failed") {
    return (
      <UI.Stack gap="compact" data-testid="task-target">
        <div id={reasonId}>
          <UI.InlineNotice
            tone="error"
            action={target.state === "failed"
              ? (
                <UI.Button
                  variant="secondary"
                  type="button"
                  onClick={target.retry}
                >
                  {t("core.actions.retry")}
                </UI.Button>
              )
              : undefined}
          >
            {target.state === "failed" ? t("tasks.fileDetails.failed") : (
              <>
                {t("files.version.notFound.title")}.{" "}
                {t("files.version.notFound.description")}
              </>
            )}
          </UI.InlineNotice>
        </div>
        {onRemove === null ? null : (
          <UI.Inline gap="compact">
            <UI.Button variant="secondary" type="button" onClick={onRemove}>
              {t("tasks.composer.target.remove")}
            </UI.Button>
          </UI.Inline>
        )}
      </UI.Stack>
    );
  }
  return (
    <UI.Stack
      gap="none"
      role="list"
      aria-label={t("tasks.composer.target.list")}
      data-testid="task-target"
    >
      <div role="listitem">
        <UI.StackedRow
          flush
          title={t("tasks.composer.target.row", {
            name: target.name,
            number: target.revision,
          })}
          titleLines="wrap"
        >
          {target.revision < target.currentRevision
            ? (
              <UI.Text variant="muted">
                {t("tasks.composer.target.older", {
                  number: target.revision,
                  current: target.currentRevision,
                })}
              </UI.Text>
            )
            : null}
          {typeRefused || (target.state === "ready" && !target.textual)
            ? (
              <div ref={errorRef} tabIndex={-1}>
                <UI.Text
                  variant={typeRefused ? "error" : "muted"}
                  role={typeRefused ? "alert" : undefined}
                >
                  {t("tasks.composer.target.typeUnsupported")}
                </UI.Text>
              </div>
            )
            : null}
          {onRemove === null ? null : (
            <UI.Inline gap="compact">
              <UI.Button
                variant="secondary"
                type="button"
                aria-label={t("tasks.composer.target.removeNamed", {
                  name: target.name,
                })}
                onClick={onRemove}
              >
                {t("tasks.composer.target.remove")}
              </UI.Button>
            </UI.Inline>
          )}
        </UI.StackedRow>
      </div>
    </UI.Stack>
  );
}
