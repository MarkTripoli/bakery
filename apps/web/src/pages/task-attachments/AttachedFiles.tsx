import { useQueries } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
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
  const navigate = useNavigate();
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
    <UI.Link
      href={`/tasks/${taskId}/artifacts/${artifact.id}`}
      variant="quiet"
      data-name="true"
      onClick={(event) => {
        event.preventDefault();
        void navigate({
          to: "/tasks/$taskId/artifacts/$artifactId",
          params: { taskId, artifactId: artifact.id },
        });
      }}
    >
      {artifact.name}
    </UI.Link>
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
          <UI.Stack
            gap="tight"
            aria-busy="true"
            aria-label={t("tasks.fileDetails.loading")}
          >
            <UI.Skeleton shape="text" />
          </UI.Stack>
        </LoadingArea>
      )
      : (
        <UI.Stack gap="tight">
          <UI.Text variant="hint">{t("tasks.fileDetails.failed")}</UI.Text>
          <UI.Inline gap="compact">
            <UI.Button
              variant="secondary"
              aria-label={t("tasks.fileDetails.retryNamed", {
                name: artifact.name,
              })}
              onClick={retry}
            >
              {t("tasks.live.retry")}
            </UI.Button>
          </UI.Inline>
        </UI.Stack>
      );
  return (
    <UI.Stack gap="compact">
      <UI.Heading level="section">{t("tasks.attached.title")}</UI.Heading>
      {phone
        ? (
          <UI.Stack
            gap="none"
            role="list"
            aria-label={t("tasks.attached.title")}
          >
            {rows.map((row) => (
              <div key={row.artifact.id} role="listitem">
                <UI.StackedRow flush title={name(row)}>
                  {row.current.state === "ready"
                    ? (
                      <UI.Text variant="caption">
                        {[
                          size(row.current.version.sizeBytes),
                          t("tasks.run.artifact.revision", {
                            revision: row.current.version.revision,
                          }),
                        ].join(" · ")}
                      </UI.Text>
                    )
                    : unread(row)}
                </UI.StackedRow>
              </div>
            ))}
          </UI.Stack>
        )
        : (
          <UI.DataTable<Row>
            caption={t("tasks.attached.title")}
            captionHidden
            variant="ruled"
            rowSize="auto"
            rows={[...rows]}
            getRowKey={(row) => row.artifact.id}
            columns={[
              {
                id: "name",
                width: "46%",
                header: t("files.table.name"),
                cell: name,
              },
              {
                id: "size",
                header: t("files.table.size"),
                cell: (row) =>
                  row.current.state === "ready"
                    ? size(row.current.version.sizeBytes)
                    : unread(row),
              },
              {
                id: "version",
                width: "6rem",
                align: "end",
                header: t("tasks.attached.version"),
                cell: (row) =>
                  row.current.state === "ready"
                    ? String(row.current.version.revision)
                    : t("files.size.none"),
              },
            ]}
          />
        )}
      {hasMore
        ? (
          <UI.Inline gap="compact">
            <UI.Button
              variant="secondary"
              disabled={loadingMore}
              onClick={onLoadMore}
            >
              {t(loadingMore ? "files.loadingMore" : "files.loadMore")}
            </UI.Button>
          </UI.Inline>
        )
        : null}
    </UI.Stack>
  );
}
