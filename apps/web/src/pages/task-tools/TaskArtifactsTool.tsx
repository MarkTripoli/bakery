import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileIcon } from "lucide-react";
import {
  LoadFailedState,
  LoadingRows,
  NothingHereState,
} from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import type { ArtifactResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  artifactVersionsQueryOptions,
  taskArtifactsAllQueryOptions,
} from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { kindText } from "../files/files-state.ts";
import { FileViewer } from "../file-viewer/FileViewer.tsx";
import { relativeTime } from "../session-thread-model.ts";
import { useArtifactDownload } from "../file-viewer/use-artifact-download.ts";
import {
  type NamedRunSteps,
  runArtifactCard,
  runArtifactsInStepOrder,
} from "../task-timeline.ts";
import { useTaskStepNames } from "../use-task-step-names.ts";
import { artifactLabel } from "./artifact-label.ts";

const SHOWN_ROWS = 20;

export type StepName = Readonly<{ stepKey: string; label: string }>;
import {
  currentVersionOf,
  currentVersionQueryOptions,
} from "../task-attachments/current-version.ts";

export function TaskArtifactsTool(
  { taskId, openId, openVersion = null, stepNames, onOpen }: Readonly<{
    taskId: string;
    stepNames?: readonly StepName[];
    openId: string | null;
    openVersion?: string | null;
    onOpen: (artifactId: string | null) => void;
  }>,
) {
  const { translate: t } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const query = useQuery(
    taskArtifactsAllQueryOptions(api, scope, taskId),
  );
  const [shown, setShown] = useState(SHOWN_ROWS);
  const runs = useTaskStepNames(taskId, scope.organizationId !== null);
  const artifacts = useMemo(
    () =>
      runArtifactsInStepOrder(query.data?.items ?? []).sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt)
      ),
    [query.data],
  );
  if (query.isPending) {
    return (
      <LoadingRows
        label={t("tasks.tools.artifacts.loading")}
        data-ui-region="tool-artifacts-loading"
      />
    );
  }
  if (query.isError) {
    return (
      <LoadFailedState
        size="panel"
        data-ui-region="tool-artifacts-error"
        title={t("tasks.tools.artifacts.error.title")}
        description={t("tasks.tools.artifacts.error.body")}
        action={{
          label: t("tasks.tools.retry"),
          onClick: () => void query.refetch(),
        }}
      />
    );
  }
  if (artifacts.length === 0) {
    return (
      <NothingHereState
        size="panel"
        data-ui-region="tool-artifacts-empty"
        icon={<FileIcon aria-hidden="true" />}
        title={t("tasks.tools.artifacts.empty.title")}
        description={t("tasks.tools.artifacts.empty.body")}
      />
    );
  }
  const open = artifacts.find((artifact) => artifact.id === openId);
  if (open) {
    return (
      <ArtifactInPanel
        key={`${open.id}:${openVersion ?? ""}`}
        artifact={open}
        openVersion={openVersion}
        artifacts={artifacts}
        taskId={taskId}
        onOpen={onOpen}
      />
    );
  }
  return (
    <div
      data-slot="artifact-list"
      data-ui-region="tool-artifacts-ready"
      className="flex flex-col items-start gap-2 font-sans text-sm text-foreground"
    >
      <div
        role="list"
        aria-label={t("tasks.tools.artifacts.list")}
        className="flex w-full flex-col divide-y"
      >
        {artifacts.slice(0, shown).map((artifact) => (
          <ArtifactRow
            key={artifact.id}
            artifact={artifact}
            taskId={taskId}
            runs={runs}
            stepNames={stepNames}
            onOpen={() => onOpen(artifact.id)}
          />
        ))}
      </div>
      {artifacts.length > shown && (
        <Button
          size="sm"
          variant="ghost"
          className="pointer-coarse:h-11"
          onClick={() => setShown((count) => count + SHOWN_ROWS)}
        >
          {t("tasks.tools.artifacts.showMore", {
            count: String(Math.min(SHOWN_ROWS, artifacts.length - shown)),
          })}
        </Button>
      )}
    </div>
  );
}

function ArtifactRow(
  { artifact, taskId, runs, stepNames, onOpen }: Readonly<{
    artifact: ArtifactResponse;
    taskId: string;
    runs: readonly NamedRunSteps[];
    stepNames: readonly StepName[] | undefined;
    onOpen: () => void;
  }>,
) {
  const { translate: t, locale } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const [now] = useState(() => new Date());
  const read = useQuery(
    currentVersionQueryOptions(api, scope, taskId, artifact),
  );
  const current = currentVersionOf(artifact, read);
  const type = kindText(artifact.artifactType, t);
  const age = relativeTime(artifact.updatedAt, locale, now).label;
  const version = current.state === "ready" ? current.version : undefined;
  const card = runArtifactCard(artifact, version, runs, stepNames);
  const label = artifactLabel(artifact.name, type, card.name);
  const { download, state: downloadState, tooLarge } = useArtifactDownload(
    artifact.name,
    version,
  );
  if (card.hidden) return null;
  return (
    <div
      role="listitem"
      data-artifact={artifact.id}
      className="flex min-w-0 flex-col items-start gap-0.5 py-1.5"
    >
      <Button
        size="sm"
        variant="ghost"
        className="-ml-2.5 h-auto min-h-8 max-w-full whitespace-normal text-left pointer-coarse:min-h-11"
        onClick={onOpen}
      >
        <FileIcon aria-hidden="true" />
        <span className="min-w-0 break-words">{label}</span>
      </Button>
      {card.published && (
        <Badge variant="secondary">{t("tasks.run.artifact.published")}</Badge>
      )}
      <p className="text-xs text-muted-foreground">
        {current.state === "ready"
          ? t("tasks.tools.artifacts.rowMetaVersion", {
            type,
            version: String(current.version.revision),
            age,
          })
          : t("tasks.tools.artifacts.rowMeta", { type, age })}
      </p>
      <div className="-ml-2.5 flex items-center gap-0.5">
        <Button
          size="xs"
          variant="ghost"
          className="pointer-coarse:h-11"
          onClick={onOpen}
        >
          {t("tasks.tools.artifacts.open")}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          className="pointer-coarse:h-11"
          disabled={current.state !== "ready" || downloadState === "loading" ||
            tooLarge}
          onClick={() => void download()}
        >
          {t(
            downloadState === "loading"
              ? "tasks.tools.artifacts.downloading"
              : "tasks.tools.artifacts.download",
          )}
        </Button>
      </div>
      {current.state === "failed" && (
        <p className="flex items-center gap-1 text-xs text-muted-foreground">
          {t("tasks.fileDetails.failed")}
          <Button
            size="xs"
            variant="ghost"
            className="pointer-coarse:h-11"
            onClick={() => void read.refetch()}
          >
            {t("tasks.tools.retry")}
          </Button>
        </p>
      )}
      {downloadState === "error" && (
        <p role="alert" className="text-xs text-destructive">
          {t("tasks.tools.artifacts.downloadError")}
        </p>
      )}
      {tooLarge && (
        <p className="text-xs text-muted-foreground">
          {t("tasks.tools.artifacts.downloadTooLarge")}
        </p>
      )}
    </div>
  );
}

function ArtifactInPanel(
  { artifact, artifacts, taskId, openVersion, onOpen }: Readonly<{
    artifact: ArtifactResponse;
    artifacts: readonly ArtifactResponse[];
    taskId: string;
    openVersion: string | null;
    onOpen: (artifactId: string | null) => void;
  }>,
) {
  const { translate: t } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const versions = useQuery(
    artifactVersionsQueryOptions(api, scope, artifact.id),
  );
  const [picked, setPicked] = useState<string | null>(openVersion);
  const items = versions.data?.items ?? [];
  const latest = items.find((item) => item.id === artifact.currentVersionId);
  const pinned = items.find((item) => item.id === picked);
  const old = pinned !== undefined && pinned.id !== latest?.id;
  const versionControl = items.length > 1 && (
    <>
      <NativeSelect
        size="sm"
        aria-label={t("tasks.tools.artifacts.version")}
        value={pinned?.id ?? latest?.id ?? ""}
        onChange={(event) => setPicked(event.currentTarget.value)}
      >
        {items.map((item) => (
          <NativeSelectOption key={item.id} value={item.id}>
            {item.id === latest?.id
              ? t("tasks.tools.artifacts.latest", {
                revision: String(item.revision),
              })
              : t("tasks.tools.artifacts.versionOf", {
                revision: String(item.revision),
                count: String(items.length),
              })}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {old && (
        <Button
          size="sm"
          variant="ghost"
          className="pointer-coarse:h-11"
          onClick={() => setPicked(null)}
        >
          {t("tasks.tools.artifacts.showLatest")}
        </Button>
      )}
    </>
  );
  return (
    <FileViewer
      artifacts={artifacts}
      viewing={artifact}
      pinned={old ? pinned : undefined}
      taskId={taskId}
      versionControl={versionControl}
      onClose={() => onOpen(null)}
    />
  );
}
