import { ChevronRightIcon, FileDiffIcon } from "lucide-react";
import { formatNumber } from "@bakery/i18n";
import { markInvisible } from "@bakery/ui";
import { Button } from "@/components/ui/button";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { TaskPatch } from "./useTaskPatch.ts";

const SHOWN_FILES = 5;

export function TaskChanges(
  { patch, onReview }: Readonly<{
    patch: TaskPatch;
    onReview: (file: number) => void;
  }>,
) {
  const { translate: t, locale } = useI18n();
  if (patch.state !== "ready") return null;
  const files = patch.files;
  if (files !== null && files.length === 0) return null;
  const count = (value: number) => formatNumber(value, locale);
  return (
    <section
      data-ui-region="task-changes"
      aria-label={t("tasks.changes.heading")}
      className="flex flex-col rounded-xl border border-border/60 bg-card/60 text-sm"
    >
      <div className="flex min-h-10 items-center gap-2 py-1 pr-1.5 pl-3">
        <FileDiffIcon
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
        <h3 className="shrink-0 text-sm font-medium">
          {t("tasks.changes.heading")}
        </h3>
        <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {files === null ? t("tasks.tools.changes.saved.title") : t(
            "tasks.changes.summary",
            {
              files: count(files.length),
              added: count(files.reduce((sum, file) => sum + file.added, 0)),
              removed: count(
                files.reduce((sum, file) => sum + file.removed, 0),
              ),
            },
          )}
        </p>
        <Button
          variant="ghost"
          size="sm"
          className="shrink-0 pointer-coarse:h-11"
          onClick={() => onReview(0)}
        >
          {t("tasks.changes.review")}
          <ChevronRightIcon aria-hidden="true" />
        </Button>
      </div>
      {files === null
        ? null
        : (
          <ul className="flex flex-col border-t border-border/60 py-1">
            {files.slice(0, SHOWN_FILES).map((file, position) => (
              <li key={file.path}>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 w-full justify-start gap-3 rounded-none px-3 text-xs font-normal pointer-coarse:h-11"
                  onClick={() =>
                    onReview(position)}
                >
                  <span className="min-w-0 flex-1 truncate text-left font-mono text-foreground/90">
                    {markInvisible(file.path)}
                  </span>
                  <span className="shrink-0 text-muted-foreground tabular-nums">
                    {file.binary
                      ? t("tasks.fileViewer.diff.binary")
                      : t("tasks.changes.fileCounts", {
                        added: count(file.added),
                        removed: count(file.removed),
                      })}
                  </span>
                </Button>
              </li>
            ))}
            {files.length > SHOWN_FILES && (
              <li className="px-3 py-1 text-xs text-muted-foreground">
                {t("tasks.changes.more", {
                  count: count(files.length - SHOWN_FILES),
                })}
              </li>
            )}
          </ul>
        )}
    </section>
  );
}
