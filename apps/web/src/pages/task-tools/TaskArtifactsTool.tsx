import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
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

const SHOWN_ROWS = 20;
import {
  currentVersionOf,
  currentVersionQueryOptions,
} from "../task-attachments/current-version.ts";

export function TaskArtifactsTool(
  { taskId, openId, openVersion = null, onOpen }: Readonly<{
    taskId: string;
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
  const artifacts = useMemo(
    () =>
      [...(query.data?.items ?? [])].sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt)
      ),
    [query.data],
  );
  if (query.isPending) {
    return (
      <UI.Stack
        gap="compact"
        aria-busy="true"
        role="status"
        aria-label={t("tasks.tools.artifacts.loading")}
        data-ui-region="tool-artifacts-loading"
      >
        <UI.Skeleton shape="row" />
        <UI.Skeleton shape="row" />
        <UI.Skeleton shape="row" />
      </UI.Stack>
    );
  }
  if (query.isError) {
    return (
      <UI.ErrorState
        data-ui-region="tool-artifacts-error"
        title={t("tasks.tools.artifacts.error.title")}
        description={t("tasks.tools.artifacts.error.body")}
        action={
          <UI.Button
            variant="outline"
            onClick={() => void query.refetch()}
          >
            {t("tasks.tools.retry")}
          </UI.Button>
        }
      />
    );
  }
  if (artifacts.length === 0) {
    return (
      <UI.EmptyState
        layout="centered"
        data-ui-region="tool-artifacts-empty"
        icon={<UI.IconGlyph name="file" size="large" />}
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
    <UI.Stack gap="compact" data-ui-region="tool-artifacts-ready">
      <UI.Stack
        gap="none"
        role="list"
        aria-label={t("tasks.tools.artifacts.list")}
      >
        {artifacts.slice(0, shown).map((artifact) => (
          <ArtifactRow
            key={artifact.id}
            artifact={artifact}
            taskId={taskId}
            onOpen={() => onOpen(artifact.id)}
          />
        ))}
      </UI.Stack>
      {artifacts.length > shown && (
        <UI.Button
          variant="quiet"
          onClick={() => setShown((count) => count + SHOWN_ROWS)}
        >
          {t("tasks.tools.artifacts.showMore", {
            count: String(Math.min(SHOWN_ROWS, artifacts.length - shown)),
          })}
        </UI.Button>
      )}
    </UI.Stack>
  );
}

function ArtifactRow(
  { artifact, taskId, onOpen }: Readonly<{
    artifact: ArtifactResponse;
    taskId: string;
    onOpen: () => void;
  }>,
) {
  const { translate: t, locale } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const [now] = useState(() => new Date());
  const current = currentVersionOf(
    artifact,
    useQuery(currentVersionQueryOptions(api, scope, taskId, artifact)),
  );
  const type = kindText(artifact.artifactType, t);
  const age = relativeTime(artifact.updatedAt, locale, now).label;
  return (
    <UI.ObjectRow
      role="listitem"
      variant="compact"
      identity={
        <UI.Button variant="quiet" onClick={onOpen}>
          <UI.IconGlyph name="file" />
          {artifact.name}
        </UI.Button>
      }
      metadata={
        <UI.Text variant="muted">
          {current.state === "ready"
            ? t("tasks.tools.artifacts.rowMetaVersion", {
              type,
              version: String(current.version.revision),
              age,
            })
            : t("tasks.tools.artifacts.rowMeta", { type, age })}
        </UI.Text>
      }
    />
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
      <UI.VersionPicker
        label={t("tasks.tools.artifacts.version")}
        labelHidden
        value={pinned?.id ?? latest?.id ?? ""}
        versions={items.map((item) => ({
          id: item.id,
          label: item.id === latest?.id
            ? t("tasks.tools.artifacts.latest", {
              revision: String(item.revision),
            })
            : t("tasks.tools.artifacts.versionOf", {
              revision: String(item.revision),
              count: String(items.length),
            }),
        }))}
        onChange={setPicked}
      />
      {old && (
        <UI.Button variant="quiet" onClick={() => setPicked(null)}>
          {t("tasks.tools.artifacts.showLatest")}
        </UI.Button>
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
