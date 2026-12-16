import { useQueries } from "@tanstack/react-query";
import { PaperclipIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { PanelArtifactLink } from "../task-tools/PanelArtifactLink.tsx";
import type { ArtifactResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LoadingArea } from "../../shell/offline-read.tsx";
import { useShellViewport } from "../../app/responsive.ts";
import { formatFileSize } from "../file-size.ts";
import {
  type CurrentVersion,
  currentVersionOf,
  currentVersionQueryOptions,
} from "./current-version.ts";

type Row = Readonly<{
  artifact: ArtifactResponse;
  current: CurrentVersion;
  retry: () => void;
}>;

export function AttachedFiles(
  { taskId, artifacts, hasMore, loadingMore, onLoadMore }: {
    readonly taskId: string;
    readonly artifacts: readonly ArtifactResponse[];
    readonly hasMore: boolean;
    readonly loadingMore: boolean;
    readonly onLoadMore: () => void;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate: t, locale } = useI18n();
  const phone = useShellViewport() === "phone";
  const reads = useQueries({
    queries: artifacts.map((artifact) =>
      currentVersionQueryOptions(api, scope, taskId, artifact)
    ),
  });
  const rows: readonly Row[] = artifacts.map((artifact, index) => ({
    artifact,
    current: currentVersionOf(artifact, reads[index]!),
    retry: () => void reads[index]!.refetch(),
  }));
  const name = ({ artifact }: Row) => (
    <PanelArtifactLink
      taskId={taskId}
      artifactId={artifact.id}
      variant="quiet"
      data-name="true"
    >
      {artifact.name}
    </PanelArtifactLink>
  );
  const size = (bytes: number) =>
    formatFileSize(
      bytes,
      locale,
      t as (
        key: string,
        values?: Readonly<Record<string, string | number>>,
      ) => string,
    );
  const unread = ({ artifact, current, retry }: Row) =>
    current.state === "loading"
      ? (
        <LoadingArea>
          <div
            className="flex flex-col gap-1"
            aria-busy="true"
            aria-label={t("tasks.fileDetails.loading")}
          >
            <Skeleton className="h-4 w-full" />
          </div>
        </LoadingArea>
      )
      : (
        <span className="inline-flex flex-wrap items-center gap-x-2">
          <span>{t("tasks.fileDetails.failed")}</span>
          <Button
            variant="ghost"
            size="xs"
            className="pointer-coarse:h-11"
            type="button"
            aria-label={t("tasks.fileDetails.retryNamed", {
              name: artifact.name,
            })}
            onClick={retry}
          >
            {t("tasks.live.retry")}
          </Button>
        </span>
      );
  const title = t("tasks.attached.title");
  return (
    <section
      data-ui-region="task-attached-files"
      className="flex flex-col rounded-xl border border-border/60 bg-card/60 text-sm"
    >
      <div className="flex min-h-10 items-center gap-2 px-3 py-1">
        <PaperclipIcon
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
        <h2 className="shrink-0 text-sm font-medium">{title}</h2>
        {hasMore
          ? null
          : (
            <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              {t("organizationStorage.unit.files", { value: rows.length })}
            </p>
          )}
      </div>
      {phone
        ? (
          <ul
            aria-label={title}
            className="flex flex-col border-t border-border/60 py-1"
          >
            {rows.map((row) => (
              <li
                className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-0.5"
                key={row.artifact.id}
              >
                <span className="min-w-32 flex-1 truncate">{name(row)}</span>
                <div className="min-w-24 text-xs text-muted-foreground tabular-nums">
                  {row.current.state === "ready"
                    ? [
                      size(row.current.version.sizeBytes),
                      t("tasks.run.artifact.revision", {
                        revision: row.current.version.revision,
                      }),
                    ].join(" · ")
                    : unread(row)}
                </div>
              </li>
            ))}
          </ul>
        )
        : (
          <div className="border-t border-border/60 px-3 pb-1">
            <table className="w-full table-fixed border-collapse text-left">
              <caption className="sr-only">{title}</caption>
              <thead className="text-xs text-muted-foreground">
                <tr className="h-7">
                  <th className="w-[46%] pr-3 font-normal" scope="col">
                    {t("files.table.name")}
                  </th>
                  <th className="pr-3 font-normal" scope="col">
                    {t("files.table.size")}
                  </th>
                  <th className="w-24 text-right font-normal" scope="col">
                    {t("tasks.attached.version")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr
                    className="h-7 border-t border-border/60"
                    key={row.artifact.id}
                  >
                    <td className="truncate pr-3">{name(row)}</td>
                    <td className="pr-3 text-xs text-muted-foreground tabular-nums">
                      {row.current.state === "ready"
                        ? size(row.current.version.sizeBytes)
                        : unread(row)}
                    </td>
                    <td className="text-right text-xs text-muted-foreground tabular-nums">
                      {row.current.state === "ready"
                        ? String(row.current.version.revision)
                        : t("files.size.none")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      {hasMore
        ? (
          <div className="border-t border-border/60 px-1.5 py-1">
            <Button
              variant="ghost"
              size="sm"
              className="pointer-coarse:h-11"
              type="button"
              disabled={loadingMore}
              onClick={onLoadMore}
            >
              {t(loadingMore ? "files.loadingMore" : "files.loadMore")}
            </Button>
          </div>
        )
        : null}
    </section>
  );
}
