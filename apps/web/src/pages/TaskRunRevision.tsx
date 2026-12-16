import { type ReactNode, useEffect, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { shortReference } from "@/lib/short-reference";
import { summarizePatch } from "@/lib/patch";
import { RunSelect } from "./task-run-select.tsx";
import { ArtifactViewer } from "@/components/artifact-viewer";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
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
    <div
      data-slot="run-revision"
      className="flex flex-col gap-2 font-sans text-sm text-foreground"
    >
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
              <RunSelect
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
          : (
            <p className="text-muted-foreground">
              {t("tasks.run.revision.unavailable")}
            </p>
          ))}
      {cursor && (
        <Button
          variant="outline"
          size="sm"
          className="self-start pointer-coarse:h-11"
          onClick={() => setCursor(undefined)}
        >
          {t("tasks.run.revision.first")}
        </Button>
      )}
      {artifacts.data?.nextCursor && !artifacts.isError && (
        <Button
          variant="outline"
          size="sm"
          className="self-start pointer-coarse:h-11"
          onClick={() => setCursor(artifacts.data?.nextCursor ?? undefined)}
        >
          {t("projects.onboarding.pagination.next")}
        </Button>
      )}
    </div>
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
    <div
      data-slot="run-revision-patches"
      className="flex flex-col gap-2 font-sans text-sm text-foreground"
    >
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
        <p className="text-muted-foreground">
          {t("tasks.run.revision.unavailable")}
        </p>
      )}
      {cursor && (
        <Button
          variant="outline"
          size="sm"
          className="self-start pointer-coarse:h-11"
          onClick={() => setCursor(undefined)}
        >
          {t("tasks.run.revision.first")}
        </Button>
      )}
      {versions.data?.nextCursor && !versions.isError && (
        <Button
          variant="outline"
          size="sm"
          className="self-start pointer-coarse:h-11"
          onClick={() => setCursor(versions.data?.nextCursor ?? undefined)}
        >
          {t("projects.onboarding.pagination.next")}
        </Button>
      )}
    </div>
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

function RevisionRow(
  { title, candidateRevision, summary, action, children }: Readonly<{
    title: string;
    baseRevision: string | null;
    candidateRevision: string | null;
    summary: string | null;
    action: ReactNode;
    children?: ReactNode;
  }>,
) {
  return (
    <Card
      role="region"
      aria-label={title}
      className="gap-3 px-4 py-4 text-sm"
      data-ui-component="revisionSummary"
      data-variant="row"
      data-state={candidateRevision ? "candidate" : "unknown"}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <h2 className="text-sm font-medium">{title}</h2>
        {summary
          ? (
            <span className="text-xs text-muted-foreground before:content-['·_']">
              {summary}
            </span>
          )
          : null}
        <div className="ms-auto flex flex-wrap items-center gap-3">
          {action}
        </div>
      </div>
      {children}
    </Card>
  );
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
    sha === null ? t("tasks.run.unknown") : shortReference("commit", sha);
  const summary = content.isError || content.data === undefined
    ? null
    : summarizePatch(content.data);
  return (
    <RevisionRow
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
        <Button
          variant="ghost"
          size="sm"
          className="pointer-coarse:h-11"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {t(open ? "tasks.run.revision.hideDiff" : "tasks.run.revision.diff")}
        </Button>
      }
    >
      {open && (
        <div
          data-slot="run-revision-details"
          className="flex flex-col gap-2 font-sans text-sm text-foreground"
        >
          <p className="text-muted-foreground">
            {t("tasks.run.revision.disclaimer")}
          </p>
          <p>
            {t("tasks.run.revision.version", { revision: version.revision })}
          </p>
          <FingerprintRow fingerprint={version.sha256} />
          <p>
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
          </p>
          {version.sizeBytes > 1024 * 1024
            ? <p>{t("tasks.run.revision.tooLarge")}</p>
            : content.isError
            ? <p>{t("tasks.run.revision.unavailable")}</p>
            : content.isPending
            ? (
              <LoadingArea>
                <p className="text-muted-foreground">
                  {t("tasks.run.output.loading")}
                </p>
              </LoadingArea>
            )
            : (
              <ArtifactViewer
                content={textContent("patch", content.data, labels)}
                frame="bare"
                label={t("tasks.run.revision.patch")}
                size="full"
              />
            )}
        </div>
      )}
    </RevisionRow>
  );
}
