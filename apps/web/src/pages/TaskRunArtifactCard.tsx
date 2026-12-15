import { useQuery } from "@tanstack/react-query";
import { FileTextIcon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { ArtifactResponse } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LoadingArea } from "../shell/offline-read.tsx";
import {
  currentVersionOf,
  currentVersionQueryOptions,
} from "./task-attachments/current-version.ts";
import { formatFileSize } from "./file-size.ts";
import { type RunArtifactCard as CardWords } from "./task-timeline.ts";
import { openInViewer } from "./file-viewer/open-in-viewer.ts";
import { useArtifactDownload } from "./file-viewer/use-artifact-download.ts";

type TitleOf = (
  artifact: ArtifactResponse,
  version:
    | Readonly<{ runStepId: string | null; metadata?: unknown }>
    | undefined,
) => CardWords;

export function TaskRunFiles(
  { artifacts, artifactShownAbove, onView, taskId, titleOf }: Readonly<{
    artifacts: readonly ArtifactResponse[];
    artifactShownAbove: string | null;
    onView: (artifact: ArtifactResponse) => void;
    taskId: string;
    titleOf: TitleOf;
  }>,
) {
  const { translate: t } = useI18n();
  const heading = t("tasks.run.artifacts.heading");
  const listed =
    artifacts.filter((artifact) =>
      artifact.taskId === taskId && !titleOf(artifact, undefined).hidden
    ).length;
  return (
    <section
      data-ui-region="task-files"
      aria-label={heading}
      className="flex flex-col rounded-xl border border-border/60 bg-card/60 text-sm"
    >
      <div className="flex min-h-10 items-center gap-2 px-3 py-1">
        <FileTextIcon
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
        <h2 className="shrink-0 text-sm font-medium">{heading}</h2>
        <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {t("organizationStorage.unit.files", { value: listed })}
        </p>
      </div>
      <ul className="flex flex-col border-t border-border/60 py-1">
        {artifacts.map((artifact) => (
          <li key={artifact.id}>
            <TaskRunArtifactCard
              artifactShownAbove={artifactShownAbove}
              taskId={taskId}
              artifact={artifact}
              onView={() => onView(artifact)}
              titleOf={titleOf}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

export function TaskRunArtifactCard(
  { artifact, artifactShownAbove = null, taskId, titleOf, onView }: {
    artifact: ArtifactResponse;
    artifactShownAbove?: string | null;
    taskId: string;
    onView: () => void;
    titleOf?: TitleOf;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate: t, locale } = useI18n();
  const versions = useQuery(
    currentVersionQueryOptions(api, scope, taskId, artifact),
  );
  const current = currentVersionOf(artifact, versions);
  const version = current.state === "ready" ? current.version : undefined;
  const { download, state: downloadState, tooLarge } = useArtifactDownload(
    artifact.name,
    version,
  );
  if (artifact.taskId !== taskId) return null;
  const words = titleOf?.(artifact, version);
  if (words?.hidden) return null;
  const shownName = words?.name ?? artifact.name;
  const open = (
    <Button
      asChild
      variant="ghost"
      size="xs"
      className="pointer-coarse:h-11"
    >
      <a
        href={`/tasks/${taskId}/artifacts/${artifact.id}`}
        onClick={(event) => openInViewer(event, onView)}
      >
        {t("tasks.run.artifact.open")}
      </a>
    </Button>
  );
  if (current.state === "loading") {
    return (
      <div className="px-3 py-1">
        <LoadingArea>
          <div
            aria-busy="true"
            aria-label={t("tasks.fileDetails.loading")}
            className="flex flex-col gap-4"
          >
            <Skeleton className="motion-reduce:animate-none h-5 w-full" />
          </div>
        </LoadingArea>
      </div>
    );
  }
  const shownAbove = artifactShownAbove === artifact.id;
  const detail = version
    ? [
      t("tasks.run.artifact.revision", { revision: version.revision }),
      formatFileSize(
        version.sizeBytes,
        locale,
        t as (
          key: string,
          values?: Readonly<Record<string, string | number>>,
        ) => string,
      ),
    ].join(" · ")
    : t("tasks.run.unknown");
  const failed = current.state === "failed";
  return (
    <article
      data-artifact={artifact.id}
      className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-0.5"
    >
      <span className="min-w-32 flex-1 truncate" title={shownName}>
        {shownName}
      </span>
      {words?.published
        ? (
          <span className="shrink-0 text-xs text-muted-foreground">
            {t("tasks.run.artifact.published")}
          </span>
        )
        : null}
      {shownAbove
        ? (
          <span className="shrink-0 text-xs text-muted-foreground">
            {t("tasks.run.artifact.shownAbove")}
          </span>
        )
        : null}
      <span className="text-xs text-muted-foreground tabular-nums">
        {failed ? t("tasks.fileDetails.failed") : detail}
      </span>
      <div className="-mr-1.5 flex shrink-0 items-center gap-0.5">
        {open}
        {failed
          ? (
            <Button
              variant="ghost"
              size="xs"
              className="pointer-coarse:h-11"
              type="button"
              onClick={() => void versions.refetch()}
            >
              {t("tasks.live.retry")}
            </Button>
          )
          : (
            <Button
              variant="ghost"
              size="xs"
              className="pointer-coarse:h-11"
              type="button"
              disabled={!version || downloadState === "loading" || tooLarge}
              onClick={() => void download()}
            >
              {t(
                downloadState === "loading"
                  ? "tasks.run.artifact.downloading"
                  : "tasks.run.artifact.download",
              )}
            </Button>
          )}
      </div>
      {downloadState === "error" && (
        <div className="basis-full pb-1">
          <Alert variant="destructive">
            <AlertDescription>
              {t("tasks.run.artifact.downloadError")}
            </AlertDescription>
          </Alert>
        </div>
      )}
      {tooLarge && (
        <p className="basis-full pb-1 text-xs text-muted-foreground">
          {t("tasks.run.artifact.tooLarge")}
        </p>
      )}
    </article>
  );
}
