import { summarizePatch } from "./patch-summary.ts";
import { useEffect, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import { useBakeryApi } from "../api/context.tsx";
import {
  artifactsListQueryOptions,
  artifactVersionsQueryOptions,
  runOutputStepIdsQueryOptions,
} from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { protectedQueryKey } from "../app/query-scope.ts";
import type { ApiFailure, ArtifactVersionResponse } from "../api/client.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { textContent, useMarkdownLabels } from "../app/text-content.ts";
import { knownCommits, ReferenceText } from "../app/ReferenceText.tsx";
import { FingerprintRow } from "./FingerprintRow.tsx";
import { OutputsNoAccess, useAccessRefusal } from "../app/no-access.tsx";
import { LoadingArea } from "../shell/offline-read.tsx";

export function TaskRunRevision(
  { taskId, runId, baseSha, onFiles, refusalShownBeside = false }: {
    readonly taskId: string;
    readonly runId: string;
    readonly baseSha: string | null;
    readonly onFiles?: (files: number | null) => void;
    readonly refusalShownBeside?: boolean;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate: t } = useI18n();
  const refuses = useAccessRefusal();
  const [cursor, setCursor] = useState<string | undefined>();
  const [artifactId, setArtifactId] = useState<string | undefined>();
  const steps = useQuery(runOutputStepIdsQueryOptions(api, scope, runId));
  const artifacts = useQuery(
    artifactsListQueryOptions(api, scope, {
      taskId,
      artifactType: "patch",
      cursor,
      limit: 25,
    }),
  );
  const items = artifacts.isError
    ? []
    : artifacts.data?.items.filter((artifact) =>
      artifact.taskId === taskId && artifact.artifactType === "patch"
    ) ?? [];
  const selected = items.find((artifact) => artifact.id === artifactId) ??
    items[0];
  const reads = useQueries({
    queries: items.map((artifact) =>
      artifactVersionsQueryOptions(api, scope, artifact.id, { limit: 25 })
    ),
  });
  const complete = !cursor && !artifacts.data?.nextCursor && !steps.isError &&
    reads.every((read) =>
      read.data !== undefined && !read.isError && !read.data.nextCursor
    );
  const patchesOfRun = items.map((artifact, index) =>
    versionsOfRun(
      reads[index]?.data?.items ?? [],
      artifact.id,
      steps.data ?? [],
    )
  ).filter((versions) => versions.length > 0);
  const counted = complete && patchesOfRun.length === 1
    ? patchesOfRun[0]!.reduce((latest, version) =>
      version.revision > latest.revision ? version : latest
    )
    : undefined;
  useEffect(() => {
    if (counted === undefined) onFiles?.(null);
  }, [counted === undefined, onFiles]);
  return (
    <UI.Stack>
      {counted && onFiles
        ? (
          <RunFileCount
            key={counted.id}
            onFiles={onFiles}
            taskId={taskId}
            version={counted}
          />
        )
        : null}
      {selected
        ? (
          <>
            {items.length > 1 && (
              <UI.Combobox
                label={t("tasks.run.revision.artifact")}
                options={items.map((artifact) => ({
                  label: artifact.name,
                  value: artifact.id,
                }))}
                value={selected.id}
                onChange={(event) => setArtifactId(event.target.value)}
              />
            )}
            <PatchRevisions
              key={selected.id}
              taskId={taskId}
              artifactId={selected.id}
              currentVersionId={selected.currentVersionId}
              runId={runId}
              stepIds={steps.isError ? [] : steps.data ?? []}
              baseSha={baseSha}
            />
          </>
        )
        : null}
      {(artifacts.isError || steps.isError) &&
        (refuses(artifacts.error ?? steps.error)
          ? refusalShownBeside ? null : <OutputsNoAccess />
          : <UI.Text>{t("tasks.run.revision.unavailable")}</UI.Text>)}
      {cursor && (
        <UI.Button onClick={() => setCursor(undefined)}>
          {t("tasks.run.revision.first")}
        </UI.Button>
      )}
      {artifacts.data?.nextCursor && !artifacts.isError && (
        <UI.Button
          onClick={() => setCursor(artifacts.data?.nextCursor ?? undefined)}
        >
          {t("projects.onboarding.pagination.next")}
        </UI.Button>
      )}
    </UI.Stack>
  );
}

function PatchRevisions(
  { taskId, runId, artifactId, currentVersionId, stepIds, baseSha }: {
    readonly taskId: string;
    readonly runId: string;
    readonly artifactId: string;
    readonly currentVersionId: string | null;
    readonly stepIds: readonly string[];
    readonly baseSha: string | null;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate: t } = useI18n();
  const [cursor, setCursor] = useState<string | undefined>();
  const versions = useQuery({
    ...artifactVersionsQueryOptions(api, scope, artifactId, {
      limit: 25,
      cursor,
    }),
    queryKey: protectedQueryKey(scope, "runArtifactVersions.list", {
      artifactId,
      taskId,
      runId,
      currentVersionId,
      cursor: cursor ?? null,
    }),
    refetchInterval: 5000,
  });
  const candidates = versions.isError
    ? []
    : versionsOfRun(versions.data?.items ?? [], artifactId, stepIds);
  return (
    <UI.Stack>
      {candidates.length === 0
        ? null
        : candidates.map((version) => (
          <PatchContent
            key={version.id}
            taskId={taskId}
            version={version}
            baseSha={baseSha}
          />
        ))}
      {versions.isError && (
        <UI.Text>{t("tasks.run.revision.unavailable")}</UI.Text>
      )}
      {cursor && (
        <UI.Button onClick={() => setCursor(undefined)}>
          {t("tasks.run.revision.first")}
        </UI.Button>
      )}
      {versions.data?.nextCursor && !versions.isError && (
        <UI.Button
          onClick={() => setCursor(versions.data?.nextCursor ?? undefined)}
        >
          {t("projects.onboarding.pagination.next")}
        </UI.Button>
      )}
    </UI.Stack>
  );
}

function versionsOfRun(
  versions: readonly ArtifactVersionResponse[],
  artifactId: string,
  stepIds: readonly string[],
): readonly ArtifactVersionResponse[] {
  return versions.filter((version) =>
    version.artifactId === artifactId && version.runStepId !== null &&
    stepIds.includes(version.runStepId) && version.subjectHeadSha !== null
  );
}

function usePatchText(taskId: string, version: ArtifactVersionResponse) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  return useQuery({
    queryKey: protectedQueryKey(scope, "runPatch.content", {
      taskId,
      versionId: version.id,
      digest: version.sha256,
    }),
    enabled: scope.organizationId !== null &&
      version.sizeBytes <= 1024 * 1024,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!scope.organizationId) {
        throw { kind: "invalid-response", status: 0 } satisfies ApiFailure;
      }
      const result = await api.getArtifactContent({
        organizationId: scope.organizationId,
        versionId: version.id,
        expectedSha256: version.sha256.toLowerCase(),
        signal,
      });
      if (!result.ok) throw result.error;
      if (
        result.data.status !== 200 ||
        result.data.content.byteLength !== version.sizeBytes
      ) throw { kind: "invalid-response", status: 0 } satisfies ApiFailure;
      return new TextDecoder("utf-8", { fatal: true }).decode(
        result.data.content,
      );
    },
  });
}

function RunFileCount(
  { taskId, version, onFiles }: {
    readonly taskId: string;
    readonly version: ArtifactVersionResponse;
    readonly onFiles: (files: number | null) => void;
  },
) {
  const content = usePatchText(taskId, version);
  const files = content.isError || content.data === undefined
    ? null
    : summarizePatch(content.data)?.files ?? null;
  useEffect(() => {
    onFiles(files);
  }, [files, onFiles]);
  return null;
}

function PatchContent(
  { taskId, version, baseSha }: {
    readonly taskId: string;
    readonly baseSha: string | null;
    readonly version: ArtifactVersionResponse;
  },
) {
  const { translate: t } = useI18n();
  const labels = useMarkdownLabels();
  const [open, setOpen] = useState(false);
  const content = usePatchText(taskId, version);
  const shortCommit = (sha: string | null) =>
    sha === null ? t("tasks.run.unknown") : UI.shortReference("commit", sha);
  const summary = content.isError || content.data === undefined
    ? null
    : summarizePatch(content.data);
  return (
    <UI.RevisionSummary
      variant="row"
      title={t("tasks.run.revision.title")}
      baseRevision={(version.subjectBaseSha ?? baseSha)?.slice(0, 7) ?? null}
      candidateRevision={version.subjectHeadSha?.slice(0, 7) ?? null}
      summary={summary
        ? t("tasks.run.revision.changeSummary", {
          files: summary.files,
          added: summary.added,
          removed: summary.removed,
        })
        : null}
      action={
        <UI.Button
          variant="text"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {t(open ? "tasks.run.revision.hideDiff" : "tasks.run.revision.diff")}
        </UI.Button>
      }
    >
      {open && (
        <>
          <UI.Text variant="muted">
            {t("tasks.run.revision.disclaimer")}
          </UI.Text>
          <UI.Text>
            {t("tasks.run.revision.version", { revision: version.revision })}
          </UI.Text>
          <FingerprintRow fingerprint={version.sha256} />
          <UI.Text>
            <ReferenceText
              known={knownCommits([
                version.subjectBaseSha ?? baseSha,
                version.subjectHeadSha,
              ])}
              text={t("tasks.run.revision.range", {
                from: shortCommit(version.subjectBaseSha ?? baseSha),
                to: shortCommit(version.subjectHeadSha),
              })}
            />
          </UI.Text>
          {version.sizeBytes > 1024 * 1024
            ? <UI.Text>{t("tasks.run.revision.tooLarge")}</UI.Text>
            : content.isError
            ? <UI.Text>{t("tasks.run.revision.unavailable")}</UI.Text>
            : content.isPending
            ? (
              <LoadingArea>
                <UI.Text>{t("tasks.run.output.loading")}</UI.Text>
              </LoadingArea>
            )
            : (
              <>
                <UI.ArtifactViewer
                  content={textContent("patch", content.data, labels)}
                  frame="bare"
                  label={t("tasks.run.revision.patch")}
                  size="full"
                />
              </>
            )}
        </>
      )}
    </UI.RevisionSummary>
  );
}
