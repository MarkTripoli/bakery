import { useCallback } from "react";
import { formatNumber } from "@bakery/i18n";
import { isolatePath } from "@/lib/code-diff";
import type { PatchFile } from "@/lib/code-patch";
import { useI18n } from "../../i18n/I18nProvider.tsx";

export function usePatchReview() {
  const { translate: t, locale } = useI18n();
  const formatCount = useCallback(
    (value: number) => formatNumber(value, locale),
    [locale],
  );
  const changeOf = (file: PatchFile) => {
    switch (file.status) {
      case "added":
        return t("tasks.fileViewer.diff.new");
      case "deleted":
        return t("tasks.fileViewer.diff.deleted");
      case "renamed":
        return t("tasks.fileViewer.diff.renamed", {
          path: isolatePath(file.previousPath ?? ""),
        });
      case "copied":
        return t("tasks.fileViewer.diff.copied", {
          path: isolatePath(file.previousPath ?? ""),
        });
      case "modified":
        return null;
    }
  };
  const modeOf = (file: PatchFile) => {
    if (file.oldMode !== undefined && file.newMode !== undefined) {
      return t("tasks.fileViewer.diff.modeChanged", {
        from: file.oldMode,
        to: file.newMode,
      });
    }
    if (file.status === "added" && file.lines.length === 0) {
      return t("tasks.fileViewer.diff.emptyNew");
    }
    const mode = file.newMode ?? file.oldMode;
    return mode !== undefined && file.lines.length === 0
      ? t("tasks.fileViewer.diff.mode", { mode })
      : undefined;
  };
  const noticeOf = (file: PatchFile) => {
    if (file.binary) return t("tasks.fileViewer.diff.binaryHint");
    return modeOf(file) ??
      (file.lines.length === 0
        ? t("tasks.fileViewer.diff.noLines")
        : undefined);
  };
  const reviewFiles = (files: readonly PatchFile[]) =>
    files.map((file) => ({
      path: file.path,
      announcement: t("tasks.fileViewer.diff.showing", {
        path: isolatePath(file.path),
      }),
      counts: file.binary || file.partial
        ? undefined
        : { added: file.added, removed: file.removed },
      countsNote: file.partial && !file.binary
        ? t("tasks.fileViewer.diff.tooLargeToCount")
        : undefined,
      lines: file.lines,
      status: [
        changeOf(file),
        file.binary && t("tasks.fileViewer.diff.binary"),
      ].filter(Boolean).join(" · "),
      notice: noticeOf(file),
    }));
  const labels = {
    files: t("tasks.fileViewer.diff.files"),
    oldLine: t("tasks.fileViewer.diff.oldLine"),
    newLine: t("tasks.fileViewer.diff.newLine"),
    change: t("tasks.fileViewer.diff.change"),
    moreLines: t("tasks.fileViewer.diff.moreLines"),
    moreFiles: t("tasks.fileViewer.diff.moreFiles"),
    filesShown: (shown: string, total: string) =>
      t("tasks.fileViewer.diff.filesShown", { shown, total }),
    added: t("tasks.fileViewer.diff.added"),
    removed: t("tasks.fileViewer.diff.removed"),
  };
  return { formatCount, reviewFiles, labels };
}
